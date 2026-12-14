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

	"github.com/icha-senpai/note/kernel/av"
	"github.com/icha-senpai/note/kernel/conf"
	"github.com/icha-senpai/note/kernel/util"
	"github.com/icha-senpai/note/third_party/forks/lute/ast"
)

func TestDatabaseSchemaReview(t *testing.T) {
	f := setupFileOperationTest(t)
	id, keyID, templateID := ast.NewNodeID(), ast.NewNodeID(), ast.NewNodeID()
	db := av.AttributeView{ID: id, Spec: 5, KeyValues: []*av.KeyValues{
		{Key: &av.Key{ID: ast.NewNodeID(), Type: av.KeyTypeBlock, Name: "Task"}},
		{Key: &av.Key{ID: keyID, Type: av.KeyTypeNumber, Name: "Hours"}},
		{Key: &av.Key{ID: templateID, Type: av.KeyTypeTemplate, Name: "Display", Template: "Time: .action{.Hours}"}},
	}, Views: []*av.View{{ID: ast.NewNodeID(), LayoutType: av.LayoutTypeTable, Table: av.NewLayoutTable()}}}
	raw, _ := json.Marshal(db)
	raw = append([]byte(`{"extension":9007199254740993,`), raw[1:]...)
	path := av.GetAttributeViewDataPath(id)
	if err := os.WriteFile(path, raw, 0600); err != nil {
		t.Fatal(err)
	}
	b := DatabaseBatch{Revision: resourceHash(raw), Schema: &DatabaseFieldEdit{Action: "rename", KeyID: keyID, Name: "Duration"}}
	run := func(apply bool) (*DatabaseBatchResult, error) { return editDatabaseCells(f.box.ID, id, &b, apply) }
	preview, err := run(false)
	if err != nil || len(preview.Changes) != 2 || preview.Changes[1].KeyID != templateID {
		t.Fatal("missing template migration", err)
	}
	b.Plan = preview.Plan
	if _, err = run(true); err == nil {
		t.Fatal("editor changed schema")
	}
	b.manage = true
	b.Schema.Name = "Other"
	if _, err = run(true); err == nil {
		t.Fatal("modified preview accepted")
	}
	b.Schema.Name = "Duration"
	result, err := run(true)
	if err != nil {
		t.Fatal(err)
	}
	data, _ := os.ReadFile(path)
	got, err := av.DecodeDatabaseForInspection(data, id)
	if err != nil || !bytes.Contains(data, []byte("9007199254740993")) || got.KeyValues[2].Key.Template != `Time: .action{index .id_mod "`+keyID+`"}` {
		t.Fatalf("unexpected saved data: %s", data)
	}
	b = DatabaseBatch{Revision: result.Revision, Undo: true}
	preview, err = run(false)
	if err != nil {
		t.Fatal(err)
	}
	b.Plan = preview.Plan
	if _, err = run(true); err == nil {
		t.Fatal("editor undid schema change")
	}
	b.manage = true
	if _, err = run(true); err != nil {
		t.Fatal(err)
	}
	if data, _ = os.ReadFile(path); !bytes.Equal(data, raw) {
		t.Fatal("schema undo lost original data")
	}
	db.KeyValues[2].Key.Template = `.action{index . "Hours"}`
	raw, _ = json.Marshal(db)
	if _, _, _, err = prepareDatabaseSchema(raw, &db, DatabaseFieldEdit{Action: "rename", KeyID: keyID, Name: "Time"}); err == nil {
		t.Fatal("ambiguous template silently rewritten")
	}
}

func TestDatabaseBatchNativeFields(t *testing.T) {
	row := ast.NewNodeID()
	db := av.AttributeView{ID: ast.NewNodeID(), Spec: 5, KeyValues: []*av.KeyValues{
		{Key: &av.Key{ID: "title", Type: av.KeyTypeBlock}, Values: []*av.Value{{Type: av.KeyTypeBlock, BlockID: row}}},
		{Key: &av.Key{ID: "tags", Type: av.KeyTypeMSelect, Options: []*av.SelectOption{{Name: "First", Color: "3"}, {Name: "Other", Color: "5"}}}, Values: []*av.Value{{Type: av.KeyTypeMSelect, BlockID: row, MSelect: []*av.ValueSelect{{Content: "First", Color: "3"}}}}},
		{Key: &av.Key{ID: "date", Type: av.KeyTypeDate}},
		{Key: &av.Key{ID: "web", Type: av.KeyTypeURL}},
		{Key: &av.Key{ID: "email", Type: av.KeyTypeEmail}},
		{Key: &av.Key{ID: "phone", Type: av.KeyTypePhone}},
	}}
	raw, _ := json.Marshal(db)
	raw = bytes.Replace(raw, []byte(`"content":"First"`), []byte(`"content":"First","future":9007199254740993`), 1)
	changes := []DatabaseCellChange{
		{ItemID: row, KeyID: "tags", Value: []any{"Other", "First"}},
		{ItemID: row, KeyID: "date", Value: map[string]any{"start": float64(1700000000000), "end": float64(1700100000000)}},
		{ItemID: row, KeyID: "web", Value: "https://example.org/a"},
		{ItemID: row, KeyID: "email", Value: "reader@example.org"},
		{ItemID: row, KeyID: "phone", Value: "+1 555 0100"},
	}
	next, deltas, err := prepareDatabaseCells(raw, &db, changes)
	if err != nil || len(deltas) != 5 || !bytes.Contains(next, []byte(`"future":9007199254740993`)) {
		t.Fatalf("native edit: %v %s", err, next)
	}
	got, err := av.DecodeDatabaseForInspection(next, db.ID)
	if err != nil {
		t.Fatal(err)
	}
	if opts := got.KeyValues[1].Values[0].MSelect; len(opts) != 2 || opts[0].Content != "Other" || opts[0].Color != "5" {
		t.Fatal("incorrect option order or color")
	}
	if _, noop, err := prepareDatabaseCells(next, got, changes); err != nil || len(noop) != 0 {
		t.Fatalf("repeated values changed: %+v %v", noop, err)
	}
	for i, bad := range []any{[]any{"missing"}, map[string]any{"start": float64(12), "end": float64(10)}, "javascript:void(0)", "no-domain", "not a phone"} {
		copyChanges := append([]DatabaseCellChange{}, changes...)
		copyChanges[i].Value = bad
		if output, _, err := prepareDatabaseCells(raw, &db, copyChanges); err == nil || output != nil {
			t.Fatalf("invalid batch accepted: %v", bad)
		}
	}
}

func TestEncryptedDatabaseBatchRecovery(t *testing.T) {
	f := setupFileOperationTest(t)
	Conf.Editor = conf.NewEditor()
	Conf.Editor.VirtualBlockRef = false
	box := f.box.ID
	cfg := f.box.GetConf()
	cfg.Encrypted = true
	if err := f.box.SaveConf(cfg); err != nil {
		t.Fatal(err)
	}
	unlock := func() { setDEKForTest(box, bytes.Repeat([]byte{9}, 32)) }
	unlock()
	defer ClearDEK(box)
	id, row := ast.NewNodeID(), ast.NewNodeID()
	db := av.AttributeView{ID: id, Spec: 5, KeyValues: []*av.KeyValues{
		{Key: &av.Key{ID: "title", Type: av.KeyTypeBlock}, Values: []*av.Value{{Type: av.KeyTypeBlock, BlockID: row, Block: &av.ValueBlock{Content: "Private fixture"}}}},
		{Key: &av.Key{ID: "notes", Type: av.KeyTypeText}},
		{Key: &av.Key{ID: "done", Type: av.KeyTypeCheckbox}},
		{Key: &av.Key{ID: "hours", Type: av.KeyTypeNumber}},
	}}
	raw, _ := json.Marshal(db)
	raw = append([]byte(`{"future":9007199254740993,`), raw[1:]...)
	cipher, err := av.EncryptAVData(box, id, raw)
	if err != nil {
		t.Fatal(err)
	}
	dir := filepath.Join(util.DataDir, box, "storage", "av")
	if err = os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(dir, id+".json")
	if err = os.WriteFile(file, cipher, 0600); err != nil {
		t.Fatal(err)
	}
	Conf.Sync = conf.NewSync()
	cp, err := saveDatabaseCheckpoint(box, id, "Private baseline", resourceHash(raw))
	if err != nil {
		t.Fatal(err)
	}
	storage, err := checkpointDirectory(box, id)
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{cp.ID + ".json", cp.Revision + ".data"} {
		sealed, e := os.ReadFile(filepath.Join(storage, name))
		if e != nil || !util.IsCiphertext(sealed) || bytes.Contains(sealed, []byte("Private")) {
			t.Fatal("plaintext checkpoint", e)
		}
	}
	b := DatabaseBatch{Revision: resourceHash(raw), Changes: []DatabaseCellChange{
		{ItemID: row, KeyID: "notes", Value: "  private note  "},
		{ItemID: row, KeyID: "done", Value: false},
		{ItemID: row, KeyID: "hours", Value: "invalid"},
	}}
	if _, err = editDatabaseCells(box, id, &b, false); err == nil {
		t.Fatal("mixed invalid batch accepted")
	}
	b.Changes[2].Value = float64(0)
	preview, err := editDatabaseCells(box, id, &b, false)
	if err != nil || len(preview.Changes) != 3 {
		t.Fatal("preview", err)
	}
	if data, _ := os.ReadFile(file); !bytes.Equal(data, cipher) {
		t.Fatal("preview wrote database")
	}
	b.Plan = preview.Plan
	result, err := editDatabaseCells(box, id, &b, true)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = editDatabaseCells(box, id, &b, true); !errors.Is(err, av.ErrDatabaseChanged) {
		t.Fatal("retry replayed", err)
	}
	recovery := filepath.Join(util.DataDir, box, "storage", "database-recovery", result.Revision+".json")
	for _, path := range []string{file, recovery} {
		data, err := os.ReadFile(path)
		if err != nil || !util.IsCiphertext(data) || bytes.Contains(data, []byte("private note")) {
			t.Fatal("unencrypted", path, err)
		}
	}
	data, err := av.ReadAttributeViewDataInBox(id, box)
	if err != nil || !bytes.Contains(data, []byte("9007199254740993")) || !bytes.Contains(data, []byte("  private note  ")) {
		t.Fatal("lost metadata or whitespace", err)
	}
	clearBatch := DatabaseBatch{Revision: result.Revision, Changes: []DatabaseCellChange{{ItemID: row, KeyID: "done", Clear: true}}}
	p, err := editDatabaseCells(box, id, &clearBatch, false)
	if err != nil || len(p.Changes) != 1 || p.Changes[0].Before != false || p.Changes[0].After != nil {
		t.Fatal("false and unset conflated", err)
	}
	undo := DatabaseBatch{Revision: result.Revision, Undo: true}
	historical, err := reportData(box, id, &DatabaseReport{Capture: cp.ID})
	if err != nil || !bytes.Equal(historical, raw) {
		t.Fatal("historical bytes changed", err)
	}
	ClearDEK(box)
	if _, err = reportData(box, id, &DatabaseReport{Capture: cp.ID}); err == nil {
		t.Fatal("locked checkpoint readable")
	}
	if _, err = editDatabaseCells(box, id, &undo, false); err == nil {
		t.Fatal("locked undo exposed data")
	}
	unlock()
	p, err = editDatabaseCells(box, id, &undo, false)
	if err != nil {
		t.Fatal(err)
	}
	undo.Plan = p.Plan
	if _, err = editDatabaseCells(box, id, &undo, true); err != nil {
		t.Fatal(err)
	}
	if data, err = av.ReadAttributeViewDataInBox(id, box); err != nil || !bytes.Equal(data, raw) {
		t.Fatal("undo failed to restore original bytes", err)
	}
	path := filepath.Join(storage, cp.Revision+".data")
	payload, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	payload[len(payload)-1] ^= 1
	if err = os.WriteFile(path, payload, 0600); err != nil {
		t.Fatal(err)
	}
	if _, err = reportData(box, id, &DatabaseReport{Capture: cp.ID}); err == nil {
		t.Fatal("corrupt checkpoint substituted live data")
	}
	if _, err = saveDatabaseCheckpoint(box, id, cp.Name, cp.Revision); err == nil {
		t.Fatal("corrupt checkpoint overwritten on retry")
	}
}
