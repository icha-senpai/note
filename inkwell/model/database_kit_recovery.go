// Scribli - Refactor your thinking
// SPDX-License-Identifier: AGPL-3.0-or-later

package model

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"

	"github.com/icha-senpai/note/inkwell/av"
	"github.com/icha-senpai/note/inkwell/filesys"
	"github.com/icha-senpai/note/inkwell/treenode"
	"github.com/icha-senpai/note/inkwell/util"
	"github.com/icha-senpai/note/third_party/forks/gulu"
	"github.com/icha-senpai/note/third_party/forks/lute/ast"
)

type kitFile struct {
	Recovery          *databaseRecovery `json:",omitempty"`
	Block             string
	ID, Before, After string
	Data              []byte
}

type kitParent struct {
	ID, Path, HPath string
}

type kitIntent struct {
	Parent          *kitParent `json:",omitempty"`
	Document, Title string
	Box, Revision   string
	Files           []kitFile
	Events          []KnowledgeEvent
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
	kit := &KitResult{Applied: true, Document: p.Document}
	if p.Parent != nil {
		kit.ParentID, kit.ParentPath = p.Parent.ID, p.Parent.HPath
	}
	return &KnowledgeResult{Notebook: j.Notebook, Revision: p.Events[len(p.Events)-1].Revision, Kit: kit}, nil
}

func (p *kitIntent) destination() (string, string, error) {
	dir, label := "", ""
	if p.Parent != nil {
		bt, err := reviewedDocumentParent(p.Box, p.Parent.ID)
		if err != nil || bt.Path != p.Parent.Path || bt.HPath != p.Parent.HPath {
			return "", "", errors.New("kit parent changed; restore its reviewed location and title before resuming")
		}
		dir, label = strings.TrimSuffix(bt.Path, ".sy"), bt.HPath
	}
	return dir + "/" + p.Document + ".sy", label + "/" + p.Title, nil
}

func (p *kitIntent) documentExists() (bool, error) {
	if !ast.IsNodeIDPattern(p.Document) || !validKitTitle(p.Title) {
		return false, errors.New("invalid kit document")
	}
	conflict := errors.New("kit document changed or awaiting indexing; inspect it before resuming")
	target, _, err := p.destination()
	if err != nil {
		return false, err
	}
	bt := treenode.GetBlockTreeInBox(p.Document, p.Box)
	if bt == nil {
		if _, err := os.Lstat(filepath.Join(util.DataDir, p.Box, target)); os.IsNotExist(err) && treenode.GetBlockTree(p.Document) == nil {
			return false, nil
		}
		return false, conflict
	}
	if bt.RootID != p.Document || bt.BoxID != p.Box || bt.Path != target {
		return false, conflict
	}
	data, err := readCurrentDocVersionDataLocked(bt)
	if err != nil {
		return false, err
	}
	tree, err := parseDocVersionTree(data, "")
	if err != nil || tree.Root.ID != p.Document || tree.Root.IALAttr("title") != p.Title || tree.Root.IALAttr("custom-scribli-kit") != p.Events[0].Revision {
		return false, conflict
	}
	i := 0
	for n := tree.Root.FirstChild; n != nil; n = n.Next {
		if n.Type == ast.NodeKramdownBlockIAL {
			continue
		}
		if i >= len(p.Files) || n.Type != ast.NodeAttributeView || n.AttributeViewID != p.Files[i].ID || n.ID != p.Files[i].Block {
			return false, conflict
		}
		i++
	}
	if i != len(p.Files) {
		return false, conflict
	}
	return true, nil
}

func (p *kitIntent) createDocument() error {
	target, label, err := p.destination()
	if err != nil {
		return err
	}
	tree := treenode.NewTree(p.Box, target, label, p.Title)
	tree.Root.SetIALAttr("custom-scribli-kit", p.Events[0].Revision)
	tree.Root.FirstChild.Unlink()
	for _, f := range p.Files {
		n := treenode.NewParagraph(f.Block)
		n.Type, n.AttributeViewID, n.AttributeViewType = ast.NodeAttributeView, f.ID, "table"
		tree.Root.AppendChild(n)
	}
	// The native transaction acquires its own lifecycle lock.
	ReleaseBoxReadLock(p.Box)
	defer HoldBoxReadLock(p.Box)
	return createReviewedDocument(tree)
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
		case "save_project", "save_workspace", "collection", "save_database_action", "save_record_layout", "rollback_import":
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
	fresh := p.Document != ""
	published := false
	if fresh {
		published, err = p.documentExists()
		if err != nil {
			return err
		}
	}
	dir := filepath.Join(util.DataDir, scope, "storage", "av")
	if util.IsSymlinkPath(filepath.Dir(dir)) || util.IsSymlinkPath(dir) {
		return errors.New("invalid kit storage directory")
	}
	current := make([][]byte, len(p.Files))
	seen := map[string]bool{}
	for i, f := range p.Files {
		if !ast.IsNodeIDPattern(f.ID) || resourceHash(f.Data) != f.After || seen[f.ID] || fresh != (f.Before == "") || fresh && (!ast.IsNodeIDPattern(f.Block) || seen[f.Block] || f.ID == f.Block) {
			return errors.New("invalid pending database")
		}
		seen[f.ID], seen[f.Block] = true, true
		file := filepath.Join(dir, f.ID+".json")
		if util.IsSymlinkPath(file) {
			return errors.New("invalid kit database path")
		}
		db, err := av.DecodeDatabaseForInspection(f.Data, f.ID)
		if err != nil {
			return err
		}
		if err = db.ValidateFields(); err != nil {
			return err
		}
		if fresh {
			if _, err = os.Lstat(file); os.IsNotExist(err) {
				if published {
					return av.ErrDatabaseChanged
				}
				current[i] = []byte{}
				continue
			} else if err != nil {
				return err
			}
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
		if r := f.Recovery; r != nil {
			if !fresh || r.Database != f.ID || r.Revision != f.After || resourceHash(r.Original) != r.OriginalRevision {
				return errors.New("invalid import rollback")
			}
			if err = saveDatabaseRecovery(p.Box, r); err != nil {
				return err
			}
		}
		if current[i] == nil {
			continue
		}
		if fresh {
			if err = os.MkdirAll(dir, 0700); err != nil {
				return err
			}
			data := f.Data
			if scope != "" {
				data, err = av.EncryptAVDataLocked(scope, f.ID, data)
				if err != nil {
					return err
				}
			}
			if err = filesys.CreateFile(filepath.Join(dir, f.ID+".json"), data); err != nil {
				return err
			}
			continue
		}
		if err = av.ReplaceDatabaseLocked(f.ID, scope, current[i], f.Data); err != nil {
			return err
		}
	}
	if fresh {
		if !published {
			if err = p.createDocument(); err != nil {
				return err
			}
			if _, err = knowledgePath(p.Box); err != nil {
				return err
			}
			if ok, e := p.documentExists(); e != nil || !ok {
				return errors.New("verify the new kit document and resume installation")
			}
		}
		for _, f := range p.Files {
			data, e := av.ReadAttributeViewDataInBoxLocked(f.ID, scope)
			if e != nil || resourceHash(data) != f.After {
				return av.ErrDatabaseChanged
			}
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
