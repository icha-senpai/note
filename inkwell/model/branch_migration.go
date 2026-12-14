package model

import (
	"bytes"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"

	"github.com/icha-senpai/note/inkwell/util"
	"github.com/icha-senpai/note/third_party/forks/gulu"
	"github.com/icha-senpai/note/third_party/forks/logging"
	"github.com/icha-senpai/note/third_party/forks/lute/ast"
)

// Scan the store rather than the block index: closed notebooks and deleted
// documents can still have drafts. Locked notebooks are retried on unlock.
func migrateBranchStores(notebook string) {
	if util.ReadOnly || util.ConfDir == "" {
		return
	}
	release, err := util.TryWorkspaceWrite()
	if err != nil {
		return
	}
	defer release()
	branchLock.Lock()
	defer branchLock.Unlock()
	root := filepath.Join(util.ConfDir, "branches")
	if util.IsSymlinkPath(root) {
		return
	}
	boxes, err := os.ReadDir(root)
	if os.IsNotExist(err) {
		return
	}
	if err != nil {
		logging.LogErrorf("read branch directory: %s", err)
		return
	}
	for _, box := range boxes {
		id := box.Name()
		if (notebook != "" && id != notebook) || !ast.IsNodeIDPattern(id) || !box.IsDir() || util.IsSymlink(box) {
			continue
		}
		encrypted := IsEncryptedBox(id)
		if encrypted && !IsBoxUnlocked(id) {
			continue
		}
		files, err := os.ReadDir(filepath.Join(root, id))
		if err != nil {
			logging.LogErrorf("read branch directory [%s]: %s", id, err)
			continue
		}
		for _, file := range files {
			doc, ok := strings.CutSuffix(file.Name(), ".json")
			if !ok || !ast.IsNodeIDPattern(doc) || !file.Type().IsRegular() || util.IsSymlink(file) {
				continue
			}
			req := BranchRequest{Notebook: id, Document: doc}
			if err = req.migrateBranchStore(encrypted); err != nil {
				logging.LogErrorf("branch protection failed [%s/%s]: %s", id, doc, err)
			}
		}
	}
}

func (req BranchRequest) migrateBranchStore(encrypted bool) error {
	path := req.storePath()
	original, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	defer clear(original)
	plain := original
	if bytes.HasPrefix(original, []byte(accountBranchHeader)) {
		if !encrypted {
			return nil
		}
		plain, err = req.crypt(original, false)
		if err != nil {
			return err
		}
		defer clear(plain)
	} else if !bytes.HasPrefix(bytes.TrimSpace(original), []byte("{")) {
		return nil
	}
	// Seal the original bytes, not a re-serialized model. Older clients must
	// never drop fields introduced by a newer client during this migration.
	var store branchStore
	if json.Unmarshal(plain, &store) != nil || store == nil {
		return errors.New("invalid legacy branch data")
	}
	for key, b := range store {
		if !ast.IsNodeIDPattern(key) || b == nil || b.ID != key || b.Revision == "" {
			return errors.New("invalid legacy branch record")
		}
	}
	sealed, err := req.crypt(plain, true)
	if err != nil {
		return err
	}
	check, err := req.crypt(sealed, false)
	if err != nil {
		return err
	}
	defer clear(check)
	if !bytes.Equal(check, plain) {
		return errors.New("branch encryption verification failed")
	}
	latest, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	defer clear(latest)
	if !bytes.Equal(latest, original) {
		return errors.New("branch changed during migration")
	}
	return gulu.File.WriteFileSafer(path, sealed, 0600)
}
