// Scribli - Refactor your thinking
// SPDX-License-Identifier: AGPL-3.0-or-later

package model

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"

	"github.com/icha-senpai/note/kernel/av"
	"github.com/icha-senpai/note/kernel/util"
	"github.com/icha-senpai/note/third_party/forks/gulu"
	"github.com/icha-senpai/note/third_party/forks/lute/ast"
)

type kitFile struct {
	ID, Before, After string
	Data              []byte
}

type kitIntent struct {
	Box, Revision string
	Files         []kitFile
	Events        []KnowledgeEvent
}

func kitPath(box string) string {
	return filepath.Join(filepath.Dir(filepath.Clean(util.DataDir)), ".scribli-kit-"+filepath.Base(filepath.Clean(util.DataDir))+"-"+box+".pending")
}

func (p *kitIntent) commit(path string, j *knowledgeJournal) error {
	file := kitPath(p.Box)
	if _, err := os.Lstat(file); !os.IsNotExist(err) || util.IsSymlinkPath(file) {
		return errors.New("pending kit installation; resume first")
	}
	raw, err := json.Marshal(p)
	if err != nil {
		return err
	}
	defer clear(raw)
	data, err := knowledgeCrypt(p.Box, raw, true)
	if err != nil {
		return err
	}
	if err = gulu.File.WriteFileSafer(file, data, 0600); err != nil {
		return err
	}
	if err = p.finish(path, j); err != nil {
		// A competing edit may win before the first replacement. In
		// that case there is nothing to recover or hold open.
		if errors.Is(err, av.ErrDatabaseChanged) {
			scope := ""
			if IsEncryptedBox(p.Box) {
				scope = p.Box
			}
			for _, f := range p.Files {
				raw, readErr := av.ReadAttributeViewDataInBoxLocked(f.ID, scope)
				if readErr != nil || resourceHash(raw) == f.After {
					return err
				}
			}
			if removeErr := os.Remove(file); removeErr != nil {
				return errors.Join(err, removeErr)
			}
		}
		return err
	}
	return nil
}

func resumeKit(path string, j *knowledgeJournal) (*KnowledgeResult, error) {
	file := kitPath(j.Notebook)
	if util.IsSymlinkPath(file) {
		return nil, errors.New("invalid pending kit path")
	}
	data, err := os.ReadFile(file)
	if err != nil {
		return nil, errors.New("no readable pending kit")
	}
	raw, err := knowledgeCrypt(j.Notebook, data, false)
	if err != nil {
		return nil, err
	}
	defer clear(raw)
	var p kitIntent
	if json.Unmarshal(raw, &p) != nil || p.Box != j.Notebook || len(p.Files) == 0 || len(p.Events) == 0 {
		return nil, errors.New("invalid pending kit")
	}
	if err = p.finish(path, j); err != nil {
		return nil, err
	}
	return &KnowledgeResult{Notebook: j.Notebook, Revision: p.Events[len(p.Events)-1].Revision, Kit: &KitResult{Applied: true}}, nil
}

// The existing journal is never replaced with an older copy. Native
// updates are conditional writes, and only the missing suffix is resumed.
func (p *kitIntent) finish(path string, j *knowledgeJournal) error {
	latest, err := readKnowledge(path, p.Box)
	if err != nil {
		return err
	}
	state, err := latest.replay("")
	if err != nil {
		return err
	}
	if state.revision == p.Events[len(p.Events)-1].Revision {
		return os.Remove(kitPath(p.Box))
	}
	if state.revision != p.Revision {
		// Access changes must remain possible during recovery. They do
		// not change kit targets, but must never be reverted.
		i := len(latest.Events)
		for i > 0 && latest.Events[i-1].Action == "access" && latest.Events[i-1].Revision != p.Revision {
			i--
		}
		if i == 0 && p.Revision != "initial" || i > 0 && latest.Events[i-1].Revision != p.Revision {
			return errors.New("notebook changed during kit installation")
		}
	}
	*j = *latest
	for _, e := range p.Events {
		switch e.Action {
		case "save_project", "save_workspace", "collection", "save_database_action", "save_record_layout":
		default:
			return errors.New("unexpected kit metadata")
		}
		if err = state.apply(e); err != nil {
			return err
		}
	}
	scope := ""
	if IsEncryptedBox(p.Box) {
		scope = p.Box
	}
	current := make([][]byte, len(p.Files))
	for i, f := range p.Files {
		if !ast.IsNodeIDPattern(f.ID) || resourceHash(f.Data) != f.After {
			return errors.New("invalid pending database")
		}
		db, err := av.DecodeDatabaseForInspection(f.Data, f.ID)
		if err != nil {
			return err
		}
		if err = db.ValidateFields(); err != nil {
			return err
		}
		data, err := av.ReadAttributeViewDataInBoxLocked(f.ID, scope)
		if err != nil {
			return err
		}
		switch resourceHash(data) {
		case f.Before:
			current[i] = data
		case f.After:
		default:
			return av.ErrDatabaseChanged
		}
	}
	for i, f := range p.Files {
		if current[i] == nil {
			continue
		}
		if err = av.ReplaceDatabaseLocked(f.ID, scope, current[i], f.Data); err != nil {
			return err
		}
	}
	check, err := readKnowledge(path, p.Box)
	if err != nil {
		return err
	}
	if len(check.Events) != len(j.Events) || len(j.Events) > 0 && check.Events[len(j.Events)-1].Revision != j.Events[len(j.Events)-1].Revision {
		return errors.New("notebook changed during kit installation")
	}
	j.Events = append(j.Events, p.Events...)
	if err = j.save(path); err != nil {
		return err
	}
	for _, f := range p.Files {
		ReloadAttrView(f.ID)
	}
	return os.Remove(kitPath(p.Box))
}
