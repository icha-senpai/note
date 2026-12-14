package model

import (
	"bytes"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/icha-senpai/note/inkwell/util"
	"github.com/icha-senpai/note/third_party/forks/gulu"
	"github.com/icha-senpai/note/third_party/forks/lute/ast"
)

// Checkpoints are immutable, independently named files. Two devices can
// publish the same branch without a last-writer-wins branch manifest.
type BranchCheckpoint struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Branch      string `json:"branch"`
	Revision    string `json:"revision"`
	Unavailable bool   `json:"unavailable,omitempty"`
}

func (req BranchRequest) checkpointDir() string {
	return filepath.Join("storage", "branches", req.Notebook, req.Document)
}

func (req BranchRequest) checkpointPath(id string) (string, error) {
	if !ast.IsNodeIDPattern(id) {
		return "", ErrInvalidID
	}
	path := util.DataDir
	for _, part := range []string{"storage", "branches", req.Notebook, req.Document, id + ".sbranch"} {
		path = filepath.Join(path, part)
		if util.IsSymlinkPath(path) {
			return "", errors.New("branch checkpoints cannot follow links")
		}
	}
	return path, nil
}

func (req BranchRequest) checkpointCrypt(id string, data []byte, seal bool) ([]byte, error) {
	var material []byte
	if IsEncryptedBox(req.Notebook) {
		var err error
		material, err = GetDEKIfUnlocked(req.Notebook)
		if err != nil {
			return nil, err
		}
		defer clear(material)
	} else if Conf.Repo != nil {
		material = Conf.Repo.Key
	}
	if len(material) != 32 {
		return nil, errors.New("initialize the local repository key before using branch checkpoints")
	}
	key := util.DeriveSubKey(material, "scribli/branch-checkpoint/v1")
	defer clear(key)
	aad := []byte("scribli:checkpoint:v1:" + req.Notebook + ":" + req.Document + ":" + id)
	if seal {
		return util.EncryptWithAAD(key, data, aad)
	}
	return util.DecryptWithAAD(key, data, aad)
}

func (req BranchRequest) publishCheckpoint(b *documentBranch) (string, error) {
	id := ast.NewNodeID()
	path, err := req.checkpointPath(id)
	if err != nil {
		return "", err
	}
	raw, err := json.Marshal(b)
	if err != nil {
		return "", err
	}
	defer clear(raw)
	data, err := req.checkpointCrypt(id, raw, true)
	if err != nil {
		return "", err
	}
	check, err := req.checkpointCrypt(id, data, false)
	if err != nil {
		return "", err
	}
	defer clear(check)
	if !bytes.Equal(raw, check) {
		return "", errors.New("checkpoint verification failed")
	}
	if err = os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return "", err
	}
	if _, err = os.Lstat(path); !os.IsNotExist(err) {
		return "", errors.New("checkpoint path unavailable")
	}
	if err = gulu.File.WriteFileSafer(path, data, 0600); err != nil {
		return "", err
	}
	IncSync()
	return id, nil
}

// Read either the synced data tree or a specific local snapshot. Snapshot
// membership and the exact document path are both checked before decryption.
func (req BranchRequest) visitCheckpoints(visit func(string, *documentBranch, error)) error {
	read := func(name string, load func() ([]byte, error)) {
		id, ok := strings.CutSuffix(name, ".sbranch")
		if !ok || !ast.IsNodeIDPattern(id) || req.Checkpoint != "" && id != req.Checkpoint {
			return
		}
		data, err := load()
		if err != nil {
			visit(id, nil, err)
			return
		}
		raw, err := req.checkpointCrypt(id, data, false)
		if err != nil {
			visit(id, nil, err)
			return
		}
		defer clear(raw)
		var b documentBranch
		if json.Unmarshal(raw, &b) != nil || !ast.IsNodeIDPattern(b.ID) || b.Revision == "" {
			visit(id, nil, errors.New("invalid branch checkpoint"))
			return
		}
		visit(id, &b, nil)
	}
	if req.Snapshot != "" {
		if _, err := hex.DecodeString(req.Snapshot); len(req.Snapshot) != 40 || err != nil {
			return ErrInvalidID
		}
		if Conf.Repo == nil || len(Conf.Repo.Key) != 32 {
			return errors.New("repository key unavailable")
		}
		repo, err := newLocalRepository()
		if err != nil {
			return err
		}
		index, err := repo.GetIndex(req.Snapshot)
		if err != nil {
			return err
		}
		files, err := repo.GetFiles(index)
		if err != nil {
			return err
		}
		prefix := "/" + filepath.ToSlash(req.checkpointDir()) + "/"
		for _, file := range files {
			if name, ok := strings.CutPrefix(file.Path, prefix); ok {
				read(name, func() ([]byte, error) { return repo.OpenFile(file) })
			}
		}
		return nil
	}
	path, err := req.checkpointPath(req.Document)
	if err != nil {
		return err
	}
	files, err := os.ReadDir(filepath.Dir(path))
	if os.IsNotExist(err) {
		return nil
	}
	if err != nil {
		return err
	}
	for _, file := range files {
		if !file.Type().IsRegular() || util.IsSymlink(file) {
			continue
		}
		read(file.Name(), func() ([]byte, error) { return os.ReadFile(filepath.Join(filepath.Dir(path), file.Name())) })
	}
	return nil
}

func (req BranchRequest) listCheckpoints() ([]BranchCheckpoint, error) {
	items := []BranchCheckpoint{}
	err := req.visitCheckpoints(func(id string, b *documentBranch, err error) {
		item := BranchCheckpoint{ID: id, Unavailable: err != nil}
		if err == nil {
			item.Name, item.Branch, item.Revision = b.Name, b.ID, b.Revision
		}
		items = append(items, item)
	})
	slices.SortFunc(items, func(a, b BranchCheckpoint) int { return strings.Compare(b.ID, a.ID) })
	return items, err
}

func (req BranchRequest) recoverCheckpoint() (*documentBranch, error) {
	if !ast.IsNodeIDPattern(req.Checkpoint) {
		return nil, ErrInvalidID
	}
	var result *documentBranch
	loadErr := errors.New("branch checkpoint not found")
	if err := req.visitCheckpoints(func(_ string, b *documentBranch, err error) { result, loadErr = b, err }); err != nil {
		return nil, err
	}
	if loadErr != nil {
		return nil, loadErr
	}
	result.ID, result.Archived, result.Requested = ast.NewNodeID(), false, nil
	result.Resources = result.copyResources()
	return result, nil
}
