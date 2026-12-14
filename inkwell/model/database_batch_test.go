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
	"github.com/icha-senpai/note/inkwell/util"
	"github.com/icha-senpai/note/third_party/forks/lute/ast"
)

func TestCalendarFieldReview(t *testing.T) {
	raw := []byte(`{"spec":5,"keyValues":[{"key":{"id":"title","type":"block"}},{"key":{"id":"entered","type":"created"}},{"key":{"id":"modified","type":"updated"}},{"key":{"id":"absent","type":"date"}}],
		"views":[{"id":"schedule","type":"calendar","table":{"columns":[{"id":"title"},{"id":"entered"},{"id":"modified"}]},"calendar":{"dateKeyID":"removed","future":9007199254740993}},{"id":"list","type":"table"}]}`)
	var db av.AttributeView
	if err := json.Unmarshal(raw, &db); err != nil {
		t.Fatal(err)
	}
	if got := db.Views[0].Calendar.EffectiveDateKey([]string{"entered", "modified"}); got != "entered" {
		t.Fatal("stale calendar did not fall back", got)
	}
	for _, id := range []string{"entered", "modified", ""} {
		edit := DatabaseFieldEdit{Action: "calendar", ViewID: "schedule", DateKey: &id}
		out, _, _, err := prepareDatabaseSchema(raw, &db, edit)
		if err != nil || !bytes.Contains(out, []byte(`"future":9007199254740993`)) {
			t.Fatalf("selection %q: %v %s", id, err, out)
		}
		var saved av.AttributeView
		if err = json.Unmarshal(out, &saved); err != nil || saved.Views[0].Calendar.DateKeyID != id || saved.Spec < av.PresentationSpec {
			t.Fatalf("wrong saved date for %q: %s", id, out)
		}
	}
	for _, tc := range []struct{ view, key string }{{"schedule", "title"}, {"schedule", "absent"}, {"schedule", "unknown"}, {"list", "entered"}} {
		if _, _, _, err := prepareDatabaseSchema(raw, &db, DatabaseFieldEdit{Action: "calendar", ViewID: tc.view, DateKey: &tc.key}); err == nil {
			t.Fatalf("accepted %+v", tc)
		}
	}
	if _, _, _, err := prepareDatabaseSchema(raw, &db, DatabaseFieldEdit{Action: "calendar", ViewID: "schedule"}); err == nil {
		t.Fatal("missing dateKey silently cleared selection")
	}
}

func TestViewColumnsPreserveNativeLayout(t *testing.T) {
	for _, layout := range []string{"table", "calendar", "gallery", "kanban"} {
		t.Run(layout, func(t *testing.T) {
			body, key := layout, "fields"
			if layout == "table" || layout == "calendar" {
				body, key = "table", "columns"
			}
			raw := []byte(`{"spec":5,"keyValues":[{"key":{"id":"title","type":"block"}},{"key":{"id":"hours","type":"number"}},{"key":{"id":"rate","type":"number"}}],
				"views":[{"id":"v","type":"` + layout + `","` + body + `":{"` + key + `":[{"id":"title"},{"id":"hours","width":"140px","future":9007199254740993,"wrap":true},{"id":"rate","hidden":true}]}}]}`)
			var db av.AttributeView
			if err := json.Unmarshal(raw, &db); err != nil {
				t.Fatal(err)
			}
			edit := DatabaseFieldEdit{Action: "view_columns", ViewID: "v", Columns: &[]string{"title", "rate", "hours"}}
			data, changes, _, err := prepareDatabaseSchema(raw, &db, edit)
			if err != nil || len(changes) != 1 {
				t.Fatal(err, changes)
			}
			var result av.AttributeView
			if err = json.Unmarshal(data, &result); err != nil {
				t.Fatal(err)
			}
			order, hidden := viewColumns(result.Views[0])
			if len(order) != 3 || order[1] != "rate" || len(hidden) != 1 || hidden[0] != "rate" || !bytes.Contains(data, []byte(`"future":9007199254740993,"id":"hours","width":"140px","wrap":true`)) {
				t.Fatalf("incorrect layout: %s", data)
			}
			for _, invalid := range []DatabaseFieldEdit{
				{Columns: &[]string{"title", "hours"}},
				{Columns: &[]string{"title", "hours", "hours"}},
				{Columns: &[]string{"title", "hours", "missing"}},
				{Hidden: &[]string{"title"}},
				{Hidden: &[]string{"unknown"}},
				{Hidden: &[]string{"hours", "hours"}},
				{Hidden: &[]string{"rate"}},
				{Hidden: &[]string{}, Sorts: &[]*av.ViewSort{}},
			} {
				invalid.Action, invalid.ViewID = "view_columns", "v"
				if _, _, _, err = prepareDatabaseSchema(raw, &db, invalid); err == nil {
					t.Fatalf("accepted invalid or unchanged layout: %+v", invalid)
				}
			}
		})
	}
}

func TestViewQueryPreservesSavedConditions(t *testing.T) {
	raw := []byte(`{"spec":5,"keyValues":[{"key":{"id":"title","type":"block"}},{"key":{"id":"hours","type":"number"}}],
		"views":[{"id":"planned","filters":[{"combination":"or","future":9007199254740993}],
		"sorts":[{"column":"hours","order":"ASC","custom":"keep"}]}]}`)
	var db av.AttributeView
	if err := json.Unmarshal(raw, &db); err != nil {
		t.Fatal(err)
	}
	if viewHasNoFilters(db.Views[0].Filters) {
		t.Fatal("empty OR lost its match-nothing semantics")
	}
	desc := &av.ViewSort{Column: "hours", Order: av.SortOrderDesc}
	asc := &av.ViewSort{Column: "title", Order: av.SortOrderAsc}
	edit := DatabaseFieldEdit{Action: "view_query", ViewID: "planned", Sorts: &[]*av.ViewSort{asc, desc}}
	out, changes, _, err := prepareDatabaseSchema(raw, &db, edit)
	if err != nil || len(changes) != 1 || !bytes.Contains(out, []byte(`"future":9007199254740993`)) ||
		!bytes.Contains(out, []byte(`"column":"hours","custom":"keep","order":"DESC"`)) {
		t.Fatalf("view extensions lost: %s, %v", out, err)
	}
	for _, sorts := range [][]*av.ViewSort{{desc, desc}, {nil}, {{Column: "missing", Order: "ASC"}}, {{Column: "title", Order: "descending"}}} {
		edit.Sorts = &sorts
		if _, _, _, err = prepareDatabaseSchema(raw, &db, edit); err == nil {
			t.Fatalf("accepted invalid sort: %+v", sorts)
		}
	}
	edit.Sorts = nil
	clear := []*av.ViewFilter{}
	edit.Filters = &clear
	out, _, _, err = prepareDatabaseSchema(raw, &db, edit)
	if err != nil || !bytes.Contains(out, []byte(`"combination":"and"`)) || !bytes.Contains(out, []byte(`"custom":"keep"`)) {
		t.Fatal("clear failed", string(out), err)
	}
	for _, filter := range []*av.ViewFilter{
		nil,
		{Combination: "or"},
		{Column: "hours", Operator: "Contains", Value: &av.Value{Type: "number", Number: &av.ValueNumber{IsNotEmpty: true}}},
		{Column: "hours", Operator: "=", Value: &av.Value{Type: "number", Number: &av.ValueNumber{}}},
		{Column: "title", Operator: "Starts with", Value: &av.Value{Type: "block"}},
	} {
		edit.Filters = &[]*av.ViewFilter{filter}
		if _, _, _, err = prepareDatabaseSchema(raw, &db, edit); err == nil {
			t.Fatalf("accepted invalid condition: %+v", filter)
		}
	}
}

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

func TestBatchRecordClocks(t *testing.T) {
	changed, cleared, same, source := ast.NewNodeID(), ast.NewNodeID(), ast.NewNodeID(), ast.NewNodeID()
	title := &av.KeyValues{Key: av.NewKey("title", "Title", "", av.KeyTypeBlock)}
	notes := &av.KeyValues{Key: av.NewKey("notes", "Notes", "", av.KeyTypeText)}
	for _, id := range []string{changed, cleared, same} {
		block := &av.ValueBlock{Content: "Title", Created: 100, Updated: 200}
		if id == cleared {
			block.ID = source
		}
		title.Values = append(title.Values, &av.Value{BlockID: id, Type: av.KeyTypeBlock, IsDetached: id != cleared, CreatedAt: 100, UpdatedAt: 200, Block: block})
		notes.Values = append(notes.Values, &av.Value{BlockID: id, Type: av.KeyTypeText, Text: &av.ValueText{Content: "before"}})
	}
	db := av.AttributeView{ID: ast.NewNodeID(), Spec: 5, KeyValues: []*av.KeyValues{title, notes}}
	raw, _ := json.Marshal(db)
	raw = bytes.Replace(raw, []byte(`"content":"Title"`), []byte(`"content":"Title","future":9007199254740993`), 1)
	changes := []DatabaseCellChange{{ItemID: changed, KeyID: "notes", Value: "after"}, {ItemID: cleared, KeyID: "notes", Clear: true}, {ItemID: same, KeyID: "notes", Value: "before"}}
	out, deltas, err := prepareDatabaseCells(raw, &db, changes)
	if err != nil || len(deltas) != 2 || !bytes.Contains(out, []byte(`"future":9007199254740993`)) {
		t.Fatal("batch lost metadata or changed a third row", err)
	}
	got, err := av.DecodeDatabaseForInspection(out, db.ID)
	if err != nil {
		t.Fatal(err)
	}
	stamp := got.KeyValues[1].GetValue(changed).UpdatedAt
	if stamp <= 200 {
		t.Fatal("cell clock did not advance")
	}
	for _, row := range got.KeyValues[0].Values {
		want := stamp
		if row.BlockID == same {
			want = 200
		}
		if row.Block.Updated != want || row.UpdatedAt != want || row.Block.Created != 100 || row.CreatedAt != 100 || row.BlockID == cleared && row.Block.ID != source {
			t.Fatalf("unexpected record clocks: %+v %+v", row, row.Block)
		}
	}
	repeat, deltas, err := prepareDatabaseCells(out, got, changes)
	if err != nil || len(deltas) != 0 || !bytes.Equal(repeat, out) {
		t.Fatal("unchanged batch advanced clocks", err)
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

func TestReceiptRecoveryRejectsCompetingEditsAndDamage(t *testing.T) {
	f := setupFileOperationTest(t)
	id, row := ast.NewNodeID(), ast.NewNodeID()
	db := av.AttributeView{ID: id, Spec: 5, KeyValues: []*av.KeyValues{
		{Key: av.NewKey(ast.NewNodeID(), "Title", "", av.KeyTypeBlock), Values: []*av.Value{{BlockID: row, Type: av.KeyTypeBlock, Block: &av.ValueBlock{Content: "Task"}}}},
		{Key: av.NewKey("notes", "Notes", "", av.KeyTypeText)},
	}}
	box := f.box.ID
	Conf.Sync = conf.NewSync()
	path := av.GetAttributeViewDataPath(id)
	data, _ := json.Marshal(db)
	if err := os.WriteFile(path, data, 0600); err != nil {
		t.Fatal(err)
	}
	edit := DatabaseBatch{Revision: resourceHash(data), Changes: []DatabaseCellChange{{ItemID: row, KeyID: "notes", Value: "Done"}}}
	p, err := editDatabaseCells(box, id, &edit, false)
	if err != nil {
		t.Fatal(err)
	}
	edit.Plan = p.Plan
	applied, err := editDatabaseCells(box, id, &edit, true)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC()
	a := DatabaseAction{ID: ast.NewNodeID(), Name: "Close", Trigger: "schedule", Field: "notes", Value: "Done", Start: now.Format(time.RFC3339), EveryMinutes: 1, source: "http"}
	if err = a.runScheduled(box, id, "reviewed", now); err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	undo := DatabaseBatch{Revision: resourceHash(raw), Undo: true}
	p, err = editDatabaseCells(box, id, &undo, false)
	if err != nil || len(p.Changes) != 1 || p.Changes[0].Before != "Done" {
		t.Fatal("missing prior edit", err)
	}
	undo.Plan = p.Plan
	pointer := filepath.Join(util.DataDir, box, "storage", "database-recovery", "receipts-"+id+".json")
	ref, err := os.ReadFile(pointer)
	if err != nil {
		t.Fatal(err)
	}
	damaged := bytes.Replace(ref, []byte(applied.Revision), []byte(resourceHash(data)), 1)
	if err = os.WriteFile(pointer, damaged, 0600); err != nil {
		t.Fatal(err)
	}
	if _, err = editDatabaseCells(box, id, &undo, true); err == nil {
		t.Fatal("accepted damaged recovery pointer")
	}
	if got, e := os.ReadFile(path); e != nil || !bytes.Equal(got, raw) {
		t.Fatal("damaged recovery modified live file", e)
	}
	if err = os.WriteFile(pointer, ref, 0600); err != nil {
		t.Fatal(err)
	}
	changed := bytes.Replace(raw, []byte(`"name":"Notes"`), []byte(`"name":"Renamed"`), 1)
	if bytes.Equal(changed, raw) {
		t.Fatal("fixture edit failed")
	}
	if err = os.WriteFile(path, changed, 0600); err != nil {
		t.Fatal(err)
	}
	if _, err = editDatabaseCells(box, id, &undo, true); !errors.Is(err, av.ErrDatabaseChanged) {
		t.Fatal("stale undo accepted", err)
	}
	if err = a.runScheduled(box, id, "reviewed", now.Add(time.Minute)); err != nil {
		t.Fatal(err)
	}
	live, err := os.ReadFile(path)
	if err != nil || !bytes.Contains(live, []byte("Renamed")) {
		t.Fatal("lost native edit", err)
	}
	undo.Revision = resourceHash(live)
	if _, err = editDatabaseCells(box, id, &undo, false); err == nil {
		t.Fatal("carried undo across unrelated save")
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
	testEncryptedSchedule(t, box, id, file, raw)
}

func testEncryptedSchedule(t *testing.T, box, id, file string, raw []byte) {
	t.Helper()
	start := time.Date(2026, 1, 1, 10, 0, 0, 0, time.UTC)
	a := DatabaseAction{ID: ast.NewNodeID(), Name: "Scheduled note", Trigger: "schedule", Field: "notes", Value: "Private scheduled text", Start: start.Format(time.RFC3339), EveryMinutes: 15, source: "mcp"}
	b := DatabaseBatch{Revision: resourceHash(raw), ActionID: a.ID, action: a, source: "mcp", manage: true}
	preview, err := editDatabaseCells(box, id, &b, false)
	if err != nil || len(preview.Changes) != 1 {
		t.Fatal("schedule preview", err)
	}
	b.Plan = preview.Plan
	if _, err = editDatabaseCells(box, id, &b, true); err == nil {
		t.Fatal("schedule ran manually")
	}
	run := func(now time.Time) {
		t.Helper()
		if e := a.runScheduled(box, id, "reviewed", now); e != nil {
			t.Fatal(e)
		}
	}
	read := func() []byte {
		t.Helper()
		data, e := av.ReadAttributeViewDataInBox(id, box)
		if e != nil {
			t.Fatal(e)
		}
		return data
	}
	run(start.Add(-time.Second))
	if !bytes.Equal(read(), raw) {
		t.Fatal("early execution")
	}
	now := start.Add(48 * time.Minute)
	run(now)
	first := read()
	log, err := databaseExecutions(first)
	if err != nil || len(log) != 1 || log[0].Slot != "2026-01-01T10:45:00.000000000Z" || log[0].Count != 1 || log[0].Source != "mcp" || !bytes.Contains(first, []byte("Private scheduled text")) {
		t.Fatal("missed intervals not coalesced", log, err)
	}
	if sealed, e := os.ReadFile(file); e != nil || !util.IsCiphertext(sealed) || bytes.Contains(sealed, []byte("Private scheduled text")) {
		t.Fatal("plaintext schedule", e)
	}
	run(now)
	if !bytes.Equal(first, read()) {
		t.Fatal("duplicate execution")
	}
	undo := DatabaseBatch{Revision: resourceHash(first), Undo: true, manage: true, source: "local-ui"}
	p, err := editDatabaseCells(box, id, &undo, false)
	if err != nil {
		t.Fatal(err)
	}
	undo.Plan = p.Plan
	if _, err = editDatabaseCells(box, id, &undo, true); err != nil {
		t.Fatal(err)
	}
	restored := read()
	run(now)
	if !bytes.Equal(restored, read()) || bytes.Contains(restored, []byte("Private scheduled text")) {
		t.Fatal("undo replayed the same slot")
	}
	run(start.Add(time.Hour))
	run(start.Add(75 * time.Minute))
	log, err = databaseExecutions(read())
	if err != nil || len(log) != 4 || log[2].Count != 1 || log[3].Count != 0 {
		t.Fatal("later interval or no-op receipt", log, err)
	}
	dir := filepath.Join(util.DataDir, box, "storage", "database-recovery")
	pointer := filepath.Join(dir, "receipts-"+id+".json")
	sealed, err := os.ReadFile(pointer)
	if err != nil || !util.IsCiphertext(sealed) || len(sealed) > 1024 {
		t.Fatal("expected compact sealed receipt recovery", err)
	}
	undo.Revision = resourceHash(read())
	p, err = editDatabaseCells(box, id, &undo, false)
	if err != nil || len(p.Changes) != 1 || p.Changes[0].Before != a.Value {
		t.Fatal("empty run hid previous scheduled edit", err)
	}
	undo.Plan = p.Plan
	undo.manage = false
	if _, err = editDatabaseCells(box, id, &undo, true); err == nil {
		t.Fatal("carried undo bypassed manage permission")
	}
	undo.manage = true
	run(start.Add(90 * time.Minute))
	if _, err = editDatabaseCells(box, id, &undo, true); !errors.Is(err, av.ErrDatabaseChanged) {
		t.Fatal("accepted stale undo preview", err)
	}
	undo.Revision = resourceHash(read())
	// Stop between staging a new pointer and publishing the database.
	if err = carryReceiptRecovery(dir, box, id, undo.Revision, resourceHash([]byte("not installed"))); err != nil {
		t.Fatal(err)
	}
	p, err = editDatabaseCells(box, id, &undo, false)
	if err != nil {
		t.Fatal("interruption stranded previous undo", err)
	}
	undo.Plan = p.Plan
	if _, err = editDatabaseCells(box, id, &undo, true); err != nil {
		t.Fatal(err)
	}
	restored = read()
	log, err = databaseExecutions(restored)
	if err != nil || len(log) != 6 || log[5].UndoOf != log[2].ID || bytes.Contains(restored, []byte("Private scheduled text")) {
		t.Fatal("wrong scheduled undo", log, err)
	}
	run(start.Add(90 * time.Minute))
	if !bytes.Equal(restored, read()) {
		t.Fatal("completed slot replayed after carried undo")
	}
	var db av.AttributeView
	if err = json.Unmarshal(restored, &db); err != nil {
		t.Fatal(err)
	}
	row := db.KeyValues[0].Values[0].BlockID
	edit := DatabaseBatch{Revision: resourceHash(restored), Changes: []DatabaseCellChange{{ItemID: row, KeyID: "notes", Value: a.Value}}}
	p, err = editDatabaseCells(box, id, &edit, false)
	if err != nil {
		t.Fatal(err)
	}
	edit.Plan = p.Plan
	if _, err = editDatabaseCells(box, id, &edit, true); err != nil {
		t.Fatal(err)
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	run(start.Add(105 * time.Minute))
	run(start.Add(120 * time.Minute))
	if got, e := os.ReadDir(dir); e != nil || len(got) != len(entries) {
		t.Fatal("receipt-only ticks grew recovery file count", e)
	}
	undo.Revision = resourceHash(read())
	undo.manage = false
	p, err = editDatabaseCells(box, id, &undo, false)
	if err != nil {
		t.Fatal(err)
	}
	undo.Plan = p.Plan
	if _, err = editDatabaseCells(box, id, &undo, true); err != nil {
		t.Fatal(err)
	}
	restored = read()
	log, err = databaseExecutions(restored)
	if err != nil || len(log) != 8 || bytes.Contains(restored, []byte("Private scheduled text")) || !bytes.Contains(restored, []byte("9007199254740993")) {
		t.Fatal("manual undo lost receipts or native metadata", err)
	}
	run(start.Add(120 * time.Minute))
	if !bytes.Equal(restored, read()) {
		t.Fatal("manual undo reopened completed slot")
	}
	undo.Revision = resourceHash(restored)
	if _, err = editDatabaseCells(box, id, &undo, false); err == nil {
		t.Fatal("carried undo applied twice")
	}
	ClearDEK(box)
	if err = a.runScheduled(box, id, "reviewed", start.Add(2*time.Hour)); err == nil {
		t.Fatal("locked schedule ran")
	}
}
