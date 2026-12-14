package model

import (
	"bytes"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"

	"github.com/icha-senpai/note/inkwell/util"
	"github.com/icha-senpai/note/third_party/forks/gulu"
)

var protectBranchData = func([]byte, []byte, bool) ([]byte, error) {
	return nil, errors.New("Windows account encryption is unavailable")
}

const accountBranchHeader = "ScribliBranch1:"

type branchStore map[string]*documentBranch

func (req BranchRequest) storePath() string {
	return filepath.Join(util.ConfDir, "branches", req.Notebook, req.Document+".json")
}

func (req BranchRequest) crypt(data []byte, seal bool) ([]byte, error) {
	context := []byte("scribli:branches:v1:" + req.Notebook + ":" + req.Document)
	if !seal && bytes.HasPrefix(data, []byte(accountBranchHeader)) {
		return protectBranchData(data[len(accountBranchHeader):], context, false)
	}
	if !IsEncryptedBox(req.Notebook) {
		if !seal {
			return nil, errors.New("notebook encryption context is missing")
		}
		cipher, err := protectBranchData(data, context, true)
		if err != nil {
			return nil, err
		}
		return append([]byte(accountBranchHeader), cipher...), nil
	}
	dek, err := GetDEKIfUnlocked(req.Notebook)
	if err != nil || len(dek) == 0 {
		return nil, errors.New("unlock notebook to access document branches")
	}
	defer clear(dek)
	key := util.DeriveSubKey(dek, "scribli/branches/v1")
	defer clear(key)
	if seal {
		return util.EncryptWithAAD(key, data, context)
	}
	return util.DecryptWithAAD(key, data, context)
}

func (req BranchRequest) readBranches() (branchStore, error) {
	store := branchStore{}
	data, err := os.ReadFile(req.storePath())
	if os.IsNotExist(err) {
		return store, nil
	}
	if err != nil {
		return nil, err
	}
	legacy := bytes.HasPrefix(bytes.TrimSpace(data), []byte("{"))
	if IsEncryptedBox(req.Notebook) && (legacy || !util.IsCiphertext(data)) {
		return nil, errors.New("notebook branch store does not use this notebook's encryption")
	}
	if !legacy {
		data, err = req.crypt(data, false)
		if err != nil {
			return nil, err
		}
	}
	defer clear(data)
	if json.Unmarshal(data, &store) != nil || store == nil {
		return nil, errors.New("invalid branch store")
	}
	for id, b := range store {
		if b == nil || b.ID != id {
			return nil, errors.New("invalid branch record")
		}
	}
	return store, nil
}

func (req BranchRequest) writeBranches(store branchStore) error {
	data, err := json.Marshal(store)
	if err != nil {
		return err
	}
	defer clear(data)
	sealed, err := req.crypt(data, true)
	if err != nil {
		return err
	}
	path := req.storePath()
	if err = os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return err
	}
	return gulu.File.WriteFileSafer(path, sealed, 0600)
}
