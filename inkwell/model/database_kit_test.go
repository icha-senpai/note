// Scribli - Refactor your thinking
// SPDX-License-Identifier: AGPL-3.0-or-later

package model

import (
	"bytes"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/icha-senpai/note/inkwell/av"
	"github.com/icha-senpai/note/inkwell/conf"
	"github.com/icha-senpai/note/inkwell/filesys"
	"github.com/icha-senpai/note/inkwell/treenode"
	"github.com/icha-senpai/note/inkwell/util"
	"github.com/icha-senpai/note/third_party/forks/lute/ast"
)

func TestNewKitInterruptedAfterDocument(t *testing.T) {
	t.Run("root", func(t *testing.T) { interruptedKitDocument(t, false) })
	t.Run("child", func(t *testing.T) { interruptedKitDocument(t, true) })
}

func interruptedKitDocument(t *testing.T, nested bool) {
	f := setupFileOperationTest(t)
	Conf.Sync, Conf.Editor = conf.NewSync(), conf.NewEditor()
	box, id, doc, block := f.box.ID, ast.NewNodeID(), ast.NewNodeID(), ast.NewNodeID()
	dir := filepath.Join(util.DataDir, "storage", "av")
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	db := av.AttributeView{ID: id, Name: "Kit data", Spec: 5, KeyValues: []*av.KeyValues{{Key: &av.Key{ID: ast.NewNodeID(), Type: av.KeyTypeBlock}}}}
	data, _ := json.Marshal(db)
	file := filepath.Join(dir, id+".json")
	if err := filesys.CreateFile(file, data); err != nil {
		t.Fatal(err)
	}
	p := kitIntent{Box: box, Revision: "initial", Document: doc, Title: "Review & planning",
		Files:  []kitFile{{ID: id, Block: block, Data: data, After: resourceHash(data)}},
		Events: []KnowledgeEvent{{Time: time.Now(), Revision: "kit-created", Action: "collection", Object: box, Source: "local-ui", Collection: &KnowledgeCollection{ID: ast.NewNodeID(), Name: "Kit data", Query: KnowledgeQuery{Kind: "record", DatabaseID: id}}}}}
	docPath, label := "/"+doc+".sy", "/"+p.Title
	if nested {
		p.Parent = &kitParent{ID: f.sourceID, Path: f.sourcePath, HPath: "/Source"}
		docPath, label = "/"+f.sourceID+docPath, "/Source"+label
	}
	pending, _ := json.Marshal(p)
	if err := os.WriteFile(kitPath(box), pending, 0600); err != nil {
		t.Fatal(err)
	}
	tree := treenode.NewTree(box, docPath, label, p.Title)
	tree.Root.SetIALAttr("custom-scribli-kit", p.Events[0].Revision)
	tree.Root.FirstChild.Unlink()
	n := treenode.NewParagraph(block)
	n.Type, n.AttributeViewID, n.AttributeViewType = ast.NodeAttributeView, id, "table"
	tree.Root.AppendChild(n)
	if _, err := filesys.WriteTree(tree); err != nil {
		t.Fatal(err)
	}
	treenode.UpsertBlockTree(tree)
	path := filepath.Join(util.DataDir, box, docPath)
	before, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	resume := func() (*KnowledgeResult, error) {
		return Knowledge(KnowledgeRequest{Notebook: box, Action: "resume_kit"}, "local-ui")
	}
	changed := append(bytes.Clone(data), ' ')
	if err = os.WriteFile(file, changed, 0600); err != nil {
		t.Fatal(err)
	}
	if _, err = resume(); !errors.Is(err, av.ErrDatabaseChanged) {
		t.Fatal("accepted changed destination", err)
	}
	if got, e := os.ReadFile(file); e != nil || !bytes.Equal(got, changed) {
		t.Fatal("replaced competing edit", e)
	}
	if err = os.WriteFile(file, data, 0600); err != nil {
		t.Fatal(err)
	}
	result, err := resume()
	if err != nil || result.Kit.Document != doc || result.Revision != "kit-created" {
		t.Fatal("failed to resume kit", err)
	}
	if got, e := os.ReadFile(path); e != nil || !bytes.Equal(got, before) {
		t.Fatal("replaced published kit document", e)
	}
	if nested {
		if result.Kit.ParentID != f.sourceID || result.Kit.ParentPath != "/Source" {
			t.Fatal("lost kit destination")
		}
		if _, err := os.Stat(filepath.Join(util.DataDir, box, doc+".sy")); !os.IsNotExist(err) {
			t.Fatal("unexpected root copy")
		}
	}
	if _, err = resume(); err == nil {
		t.Fatal("repeated completed installation")
	}
}

func TestKitFormulaReferences(t *testing.T) {
	result, err := kitFormula(`choose(field("flag"), "flag", field("title"))`, map[string]string{"flag": "new", "title": "other"})
	if err != nil || result != `choose(field("new"), "flag", field("other"))` {
		t.Fatal(result, err)
	}
	if _, err = kitFormula(`field("unmapped")`, nil); err == nil {
		t.Fatal("accepted stale reference")
	}
}

func TestScopedDatabaseCreation(t *testing.T) {
	f := setupFileOperationTest(t)
	Conf.Sync = conf.NewSync()
	old := util.AttrViewLangs
	util.AttrViewLangs = map[string]map[string]any{util.Lang: {"table": "Table", "key": "Title", "select": "Select"}}
	t.Cleanup(func() { util.AttrViewLangs = old })
	id := ast.NewNodeID()
	req := KnowledgeRequest{Action: "create_database", Notebook: f.box.ID, Object: "database:" + id, DatabaseName: "Ledger", DatabaseBlock: f.childID}
	if _, err := Knowledge(req, "mcp"); err == nil {
		t.Fatal("claimed an existing paragraph")
	}
	req.DatabaseBlock = ast.NewNodeID()
	if _, err := Knowledge(KnowledgeRequest{Notebook: f.box.ID, Action: "access", Revision: "initial", Access: &KnowledgeAccess{HTTP: "edit", MCP: "read"}}, "local-ui"); err != nil {
		t.Fatal(err)
	}
	for _, source := range []string{"http", "mcp", "agent"} {
		if _, err := Knowledge(req, source); err == nil {
			t.Fatal("non-manager created database", source)
		}
	}
	res, err := Knowledge(req, "local-ui")
	if err != nil || res.Database.ID != id || res.Database.CurrentView == "" {
		t.Fatal(res, err)
	}
	req.DatabaseName = "Replacement"
	if _, err = Knowledge(req, "local-ui"); err == nil {
		t.Fatal("overwrote existing database")
	}
	if name, err := av.GetAttributeViewNameInBox(id, ""); err != nil || name != "Ledger" {
		t.Fatal(name, err)
	}
}

func TestEncryptedKitResume(t *testing.T) {
	f := setupFileOperationTest(t)
	Conf.Sync, Conf.Editor = conf.NewSync(), conf.NewEditor()
	box := f.box.ID
	cfg := f.box.GetConf()
	cfg.Encrypted = true
	if err := f.box.SaveConf(cfg); err != nil {
		t.Fatal(err)
	}
	unlock := func() { setDEKForTest(box, bytes.Repeat([]byte{7}, 32)) }
	unlock()
	defer ClearDEK(box)
	dir := filepath.Join(util.DataDir, box, "storage", "av")
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	write := func(id string, plain []byte) {
		t.Helper()
		data, err := av.EncryptAVData(box, id, plain)
		if err != nil {
			t.Fatal(err)
		}
		if err = os.WriteFile(filepath.Join(dir, id+".json"), data, 0600); err != nil {
			t.Fatal(err)
		}
	}
	p := kitIntent{Box: box, Revision: "initial"}
	var originals [][]byte
	for i := 0; i < 2; i++ {
		id := ast.NewNodeID()
		db := av.AttributeView{ID: id, Name: "Private kit", Spec: 5, KeyValues: []*av.KeyValues{{Key: &av.Key{ID: ast.NewNodeID(), Type: av.KeyTypeBlock}}}}
		before, _ := json.Marshal(db)
		db.KeyValues = append(db.KeyValues, &av.KeyValues{Key: &av.Key{ID: ast.NewNodeID(), Type: av.KeyTypeText, Name: "Private label"}})
		after, _ := json.Marshal(db)
		p.Files = append(p.Files, kitFile{ID: id, Before: resourceHash(before), After: resourceHash(after), Data: after})
		originals = append(originals, before)
		write(id, before)
	}
	p.Events = []KnowledgeEvent{{Time: time.Now(), Revision: "kit-test", Action: "collection", Object: box, Source: "local-ui", Collection: &KnowledgeCollection{ID: ast.NewNodeID(), Name: "Private collection", Query: KnowledgeQuery{Kind: "record", DatabaseID: p.Files[0].ID}}}}
	raw, _ := json.Marshal(p)
	data, err := knowledgeCrypt(box, raw, true)
	if err != nil || !util.IsCiphertext(data) || bytes.Contains(data, []byte("Private")) {
		t.Fatal("unsealed pending kit", err)
	}
	if err = os.WriteFile(kitPath(box), data, 0600); err != nil {
		t.Fatal(err)
	}
	write(p.Files[0].ID, p.Files[0].Data)
	first := filepath.Join(dir, p.Files[0].ID+".json")
	cipher, err := os.ReadFile(first)
	if err != nil {
		t.Fatal(err)
	}
	resume := func() error {
		_, err := Knowledge(KnowledgeRequest{Action: "resume_kit", Notebook: box}, "local-ui")
		return err
	}
	ClearDEK(box)
	if resume() == nil {
		t.Fatal("resumed locked notebook")
	}
	unlock()
	changed := append(bytes.Clone(originals[1]), ' ')
	write(p.Files[1].ID, changed)
	if err = resume(); !errors.Is(err, av.ErrDatabaseChanged) {
		t.Fatal("competing edit not detected", err)
	}
	if current, err := av.ReadAttributeViewDataInBoxLocked(p.Files[1].ID, box); err != nil || !bytes.Equal(current, changed) {
		t.Fatal("overwrote competing change", err)
	}
	write(p.Files[1].ID, originals[1])
	if err = resume(); err != nil {
		t.Fatal(err)
	}
	if current, err := os.ReadFile(first); err != nil || !bytes.Equal(current, cipher) {
		t.Fatal("already installed database was rewritten", err)
	}
	if current, err := av.ReadAttributeViewDataInBoxLocked(p.Files[1].ID, box); err != nil || !bytes.Equal(current, p.Files[1].Data) {
		t.Fatal("second database not installed", err)
	}
	if resume() == nil {
		t.Fatal("repeated installation")
	}
	path, err := knowledgePath(box)
	if err != nil {
		t.Fatal(err)
	}
	j, err := readKnowledge(path, box)
	if err != nil || len(j.Events) != 1 {
		t.Fatal("expected one collection", err)
	}
}
