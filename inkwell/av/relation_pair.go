// Scribli - Refactor your thinking
// SPDX-License-Identifier: AGPL-3.0-or-later

package av

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"sync"

	"github.com/icha-senpai/note/inkwell/cache"
	"github.com/icha-senpai/note/inkwell/util"
	"github.com/icha-senpai/note/third_party/forks/filelock"
	"github.com/icha-senpai/note/third_party/forks/gulu"
	"github.com/icha-senpai/note/third_party/forks/lute/ast"
)

// One durable roll-forward intent per storage scope. Keep it outside synced
// data: recovery is local to the workspace that began the write.
type relationWrite struct {
	ID            string
	Before, After [32]byte
	Data          []byte
}

func (db *AttributeView) MatchesOrigin(box string, raw []byte) bool {
	return db.origin != nil && db.origin.id == db.ID && db.origin.box == box && sha256.Sum256(raw) == db.origin.hash
}

func RemoveReviewedUnused(id, revision string) error {
	lock := &saveStripes[sha256.Sum256([]byte(id))[0]%64]
	lock.Lock()
	defer lock.Unlock()
	path, err := relationPath(id, "")
	if err != nil {
		return err
	}
	if err = checkPendingPair("", id); err != nil {
		return err
	}
	filelock.Lock(path)
	defer filelock.Unlock(path)
	raw, err := os.ReadFile(path)
	if err != nil || fmt.Sprintf("%x", sha256.Sum256(raw)) != revision || util.ReadOnly {
		return ErrDatabaseChanged
	}
	if err = os.Remove(path); err != nil {
		return err
	}
	cache.RemoveAVDataInBox(id, "")
	return nil
}

type relationPair struct {
	Box    string
	Writes []relationWrite
}

func (p *relationPair) affects(id string) bool {
	return slices.ContainsFunc(p.Writes, func(w relationWrite) bool { return w.ID == id })
}

var pairMu sync.Mutex
var errPairPending = errors.New("pending reciprocal database update; reopen the affected databases")

func pairPath(box string) string {
	if box != "" && !ast.IsNodeIDPattern(box) {
		return ""
	}
	return filepath.Join(filepath.Dir(filepath.Clean(util.DataDir)), ".scribli-relations-"+filepath.Base(filepath.Clean(util.DataDir))+"-"+box+".pending")
}

func readPair(box string) (*relationPair, error) {
	path := pairPath(box)
	if path == "" || util.IsSymlinkPath(path) {
		return nil, errPairPending
	}
	data, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var p relationPair
	if json.Unmarshal(data, &p) != nil || p.Box != box || len(p.Writes) < 2 {
		return nil, errPairPending
	}
	seen := map[string]bool{}
	for _, w := range p.Writes {
		if !ast.IsNodeIDPattern(w.ID) || seen[w.ID] || sha256.Sum256(w.Data) != w.After {
			return nil, errPairPending
		}
		seen[w.ID] = true
	}
	return &p, nil
}

func checkPendingPair(box, id string) error {
	p, err := readPair(box)
	if err != nil {
		return err
	}
	if p != nil && p.affects(id) {
		return errPairPending
	}
	return nil
}

func relationPath(id, box string) (string, error) {
	path := attributeViewDataPathByBox(id, box)
	if path == "" || util.IsSymlinkPath(path) || util.IsSymlinkPath(filepath.Dir(path)) || util.IsSymlinkPath(filepath.Dir(filepath.Dir(path))) {
		return "", ErrInvalidAttributeViewID
	}
	return path, nil
}

func pairPlain(box, id string, data []byte) ([]byte, error) {
	if box == "" {
		return data, nil
	}
	if AVDEKProvider == nil || !util.IsCiphertext(data) {
		return nil, errors.New("missing encrypted database context")
	}
	return decryptAVDataLocked(box, id, data)
}

// Check all revisions before replacing any file. An unrelated edit
// after interruption is a conflict, not permission to overwrite that file.
func (p *relationPair) finish() error {
	pending := make([]string, len(p.Writes))
	for i, w := range p.Writes {
		path, err := relationPath(w.ID, p.Box)
		if err != nil {
			return err
		}
		data, err := pairPlain(p.Box, w.ID, w.Data)
		if err != nil {
			return err
		}
		db, err := DecodeDatabaseForInspection(data, w.ID)
		if err != nil {
			return err
		}
		if err = db.ValidateFields(); err != nil {
			return err
		}
		current, err := filelock.ReadFile(path)
		if err != nil {
			return err
		}
		switch sha256.Sum256(current) {
		case w.After:
		case w.Before:
			pending[i] = path
		default:
			return ErrDatabaseChanged
		}
	}
	for i, w := range p.Writes {
		if pending[i] != "" {
			if err := filelock.WriteFile(pending[i], w.Data); err != nil {
				return err
			}
		}
		cache.RemoveAVDataInBox(w.ID, p.Box)
	}
	return os.Remove(pairPath(p.Box))
}

func recoverRelationPair(box, id string, locked bool) error {
	if !ast.IsNodeIDPattern(id) || box != "" && !ast.IsNodeIDPattern(box) {
		return ErrInvalidAttributeViewID
	}
	if _, err := os.Lstat(pairPath(box)); errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if box != "" && !locked && AVLockAcquire != nil {
		AVLockAcquire(box)
		defer AVLockRelease(box)
	}
	pairMu.Lock()
	defer pairMu.Unlock()
	p, err := readPair(box)
	if err != nil || p == nil {
		return err
	}
	if !p.affects(id) {
		return nil
	}
	if util.ReadOnly {
		return errPairPending
	}
	return p.finish()
}

func SaveRelationGroup(dbs ...*AttributeView) error {
	if util.ReadOnly || len(dbs) == 0 {
		return ErrDatabaseChanged
	}
	if len(dbs) == 1 {
		return SaveAttributeView(dbs[0])
	}
	seen := map[string]bool{}
	for _, db := range dbs {
		if db == nil || db.projection || db.origin == nil || seen[db.ID] || db.origin.box != dbs[0].origin.box {
			return ErrDatabaseChanged
		}
		seen[db.ID] = true
	}
	box := dbs[0].origin.box
	if box != "" && AVLockAcquire != nil {
		AVLockAcquire(box)
		defer AVLockRelease(box)
	}
	held := map[*sync.Mutex]bool{}
	for _, db := range dbs {
		lock := &saveStripes[sha256.Sum256([]byte(db.ID))[0]%64]
		if held[lock] {
			continue
		}
		if !lock.TryLock() {
			return ErrDatabaseChanged
		}
		held[lock] = true
		defer lock.Unlock()
	}
	pairMu.Lock()
	defer pairMu.Unlock()
	if existing, err := readPair(box); err != nil {
		return err
	} else if existing != nil {
		return errPairPending
	}
	p := relationPair{Box: box, Writes: make([]relationWrite, len(dbs))}
	hashes := make([][32]byte, len(dbs))
	for i, db := range dbs {
		if db.ID != db.origin.id {
			return ErrDatabaseChanged
		}
		path, err := relationPath(db.ID, box)
		if err != nil {
			return err
		}
		current, err := filelock.ReadFile(path)
		if err != nil {
			return err
		}
		plain, err := pairPlain(box, db.ID, current)
		if err != nil {
			return err
		}
		if sha256.Sum256(plain) != db.origin.hash {
			cache.RemoveAVDataInBox(db.ID, box)
			return ErrDatabaseChanged
		}
		next, err := encodeAttributeView(db)
		if err != nil {
			return err
		}
		if db.origin.extensions {
			next, err = preserveDatabaseFields(plain, next, util.UseSingleLineSave)
			if err != nil {
				return err
			}
		}
		hashes[i] = sha256.Sum256(next)
		if box != "" {
			next, err = encryptAVDataLocked(box, db.ID, next)
			if err != nil {
				return err
			}
			if !util.IsCiphertext(next) {
				return errors.New("missing encrypted database context")
			}
		}
		p.Writes[i] = relationWrite{db.ID, sha256.Sum256(current), sha256.Sum256(next), next}
	}
	data, err := json.Marshal(p)
	if err != nil {
		return err
	}
	if err = gulu.File.WriteFileSafer(pairPath(box), data, 0600); err != nil {
		return err
	}
	if err = p.finish(); err != nil {
		return err
	}
	for i, db := range dbs {
		db.origin.hash = hashes[i]
	}
	return nil
}
