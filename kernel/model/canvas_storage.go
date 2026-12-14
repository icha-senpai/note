package model

import (
	"errors"
	"os"
	"path/filepath"

	"github.com/icha-senpai/note/kernel/util"
	"github.com/icha-senpai/note/third_party/forks/gulu"
	"github.com/icha-senpai/note/third_party/forks/lute/ast"
)

// Empty scope is the existing workspace library. A private scope must never
// fall back to a same-named file in that library after a lock or read error.
type CanvasStorage string

func (s CanvasStorage) Directory() (string, error) {
	dir := util.DataDir
	if dir == "" {
		return "", errors.New("workspace data directory is not available")
	}
	if s != "" {
		box := string(s)
		if !ast.IsNodeIDPattern(box) || !IsEncryptedBox(box) || !IsBoxUnlocked(box) {
			return "", errors.New("unlock encrypted notebook to access Canvas")
		}
		dir = filepath.Join(dir, box)
	}
	if util.IsSymlinkPath(dir) || util.IsSymlinkPath(filepath.Join(dir, "storage")) || util.IsSymlinkPath(filepath.Join(dir, "storage", "canvas")) {
		return "", errors.New("invalid Canvas directory")
	}
	return filepath.Join(dir, "storage", "canvas"), nil
}

func (s CanvasStorage) Path(id string) (string, error) {
	if !ast.IsNodeIDPattern(id) {
		return "", ErrInvalidID
	}
	dir, err := s.Directory()
	if err != nil {
		return "", err
	}
	path := filepath.Join(dir, id+".canvas")
	if util.IsSymlinkPath(path) {
		return "", errors.New("invalid Canvas path")
	}
	return path, nil
}

func (s CanvasStorage) crypt(id string, data []byte, seal bool) ([]byte, error) {
	if s == "" {
		return data, nil
	}
	dek, err := GetDEKIfUnlocked(string(s))
	if err != nil || len(dek) != 32 {
		return nil, errors.New("Canvas key unavailable")
	}
	defer clear(dek)
	key := util.DeriveSubKey(dek, "scribli/canvas/v1")
	defer clear(key)
	aad := []byte("scribli:canvas:v1:" + string(s) + ":" + id)
	if seal {
		return util.EncryptWithAAD(key, data, aad)
	}
	return util.DecryptWithAAD(key, data, aad)
}

func (s CanvasStorage) Read(id string) ([]byte, error) {
	if s != "" {
		HoldBoxReadLock(string(s))
		defer ReleaseBoxReadLock(string(s))
	}
	return s.readLocked(id)
}

func (s CanvasStorage) readLocked(id string) ([]byte, error) {
	path, err := s.Path(id)
	if err != nil {
		return nil, err
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	return s.crypt(id, data, false)
}

func (s CanvasStorage) Write(id string, data []byte, create bool) error {
	if s != "" {
		HoldBoxReadLock(string(s))
		defer ReleaseBoxReadLock(string(s))
	}
	return s.writeLocked(id, data, create)
}

func (s CanvasStorage) writeLocked(id string, data []byte, create bool) error {
	path, err := s.Path(id)
	if err != nil {
		return err
	}
	data, err = s.crypt(id, data, true)
	if err != nil {
		return err
	}
	if err = os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return err
	}
	if create {
		file, e := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
		if e != nil {
			return e
		}
		if _, e = file.Write(data); e == nil {
			e = file.Sync()
		}
		closeErr := file.Close()
		if e != nil {
			return e
		}
		return closeErr
	}
	if _, err = os.Stat(path); err != nil {
		return err
	}
	return gulu.File.WriteFileSafer(path, data, 0600)
}
