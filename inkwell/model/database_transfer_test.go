// Scribli - Refactor your thinking
// SPDX-License-Identifier: AGPL-3.0-or-later

package model

import (
	"bytes"
	"encoding/json"
	"os"
	"strings"
	"testing"

	"github.com/icha-senpai/note/inkwell/av"
	"github.com/icha-senpai/note/third_party/forks/lute/ast"
)

func TestDatabaseTransferSnapshots(t *testing.T) {
	f := setupFileOperationTest(t)
	id, a, b, other := ast.NewNodeID(), ast.NewNodeID(), ast.NewNodeID(), ast.NewNodeID()
	primary := &av.KeyValues{Key: av.NewKey(ast.NewNodeID(), "Title", "", av.KeyTypeBlock)}
	input := &av.KeyValues{Key: av.NewKey(ast.NewNodeID(), "Units", "", av.KeyTypeNumber)}
	for i, row := range []string{a, b} {
		primary.Values = append(primary.Values, &av.Value{BlockID: row, Type: av.KeyTypeBlock, Block: &av.ValueBlock{Content: "Note"}})
		input.Values = append(input.Values, &av.Value{BlockID: row, Type: av.KeyTypeNumber, Number: av.NewFormattedValueNumber(float64(i), av.NumberFormatNone)})
	}
	cost := &av.KeyValues{Key: av.NewKey(ast.NewNodeID(), "Cost", "", av.KeyTypeNumber)}
	cost.Key.Formula = `12 / field("` + input.Key.ID + `")`
	links := &av.KeyValues{Key: av.NewKey(ast.NewNodeID(), "References", "", av.KeyTypeRelation)}
	links.Key.Relation = &av.Relation{AvID: other}
	links.Values = []*av.Value{{BlockID: b, Type: av.KeyTypeRelation, Relation: &av.ValueRelation{BlockIDs: []string{a, b}, Contents: []*av.Value{{Text: &av.ValueText{Content: "Private target"}}}}}}
	db := av.AttributeView{ID: id, Spec: av.CurrentSpec, KeyValues: []*av.KeyValues{primary, input, cost, links}}
	raw, _ := json.Marshal(db)
	path := av.GetAttributeViewDataPath(id)
	if err := os.WriteFile(path, raw, 0600); err != nil {
		t.Fatal(err)
	}
	for _, format := range []string{"csv", "tsv"} {
		q := DatabaseTransfer{Mode: "export", Format: format}
		batch := DatabaseBatch{Revision: resourceHash(raw), Transfer: &q}
		run := func() *TransferResult {
			t.Helper()
			res, err := editDatabaseCells(f.box.ID, id, &batch, false)
			if err != nil {
				t.Fatal(err)
			}
			return res.Transfer
		}
		if len(run().Headers) != 3 {
			t.Fatal("default included snapshots")
		}
		q.IncludeFormulas, q.IncludeRelations = true, true
		out := run()
		if strings.Contains(out.Data, "Private target") {
			t.Fatal("exported cached target text")
		}
		q = DatabaseTransfer{Mode: "inspect", Format: format, Data: out.Data}
		rows, err := q.parse()
		if err != nil || len(rows) != 3 || len(rows[0]) != 6 || rows[1][3] != "" || !strings.Contains(rows[1][4], "division by zero") || rows[1][5] != "[]" || rows[2][3] != "12" || rows[2][4] != "" || rows[2][5] != `["record:`+other+`:`+a+`","record:`+other+`:`+b+`"]` {
			t.Fatal(rows, err)
		}
		q.Fields = run().Fields
		if strings.Join(q.Fields[3:], "") != "" {
			t.Fatal("mapped snapshots")
		}
		q.Mode, q.Match = "update", "itemID"
		q.Fields[2], q.Fields[3] = "", input.Key.ID
		if _, err = editDatabaseCells(f.box.ID, id, &batch, false); err == nil || !strings.Contains(err.Error(), "read-only snapshot") {
			t.Fatal("remapped snapshot", err)
		}
	}
	if got, err := os.ReadFile(path); err != nil || !bytes.Equal(raw, got) {
		t.Fatal("database changed", err)
	}
}

func TestTransferInputPrecision(t *testing.T) {
	key := &av.Key{Type: av.KeyTypeNumber}
	for _, s := range []string{"0001", "0.123456789012345678901", "1e-999", "9007199254740993"} {
		if _, err := transferValue(key, s, false); err == nil {
			t.Fatalf("lossy number accepted: %s", s)
		}
	}
	for _, s := range []string{"1.00", "0", "1e-7", "-7.500"} {
		if _, err := transferValue(key, s, false); err != nil {
			t.Fatal(s, err)
		}
	}
	key.Type = av.KeyTypeText
	for _, s := range []string{"", " ", "'quoted", "=SUM(A1:A2)", "@test", "a\r\nb"} {
		if got, err := transferValue(key, transferText(s), true); err != nil || got != s {
			t.Fatal(s, got, err)
		}
	}
}

func TestDatabaseTransferRoundTrip(t *testing.T) {
	f := setupFileOperationTest(t)
	id := ast.NewNodeID()
	db := av.AttributeView{ID: id, Spec: 5, Views: []*av.View{{ID: ast.NewNodeID(), LayoutType: av.LayoutTypeTable, Table: av.NewLayoutTable()}}}
	for _, kind := range []av.KeyType{av.KeyTypeBlock, av.KeyTypeText, av.KeyTypeNumber, av.KeyTypeCheckbox, av.KeyTypeDate, av.KeyTypeMSelect} {
		key := &av.Key{ID: ast.NewNodeID(), Name: string(kind), Type: kind}
		if kind == av.KeyTypeMSelect {
			key.Options = []*av.SelectOption{{Name: "a,b"}, {Name: "second"}}
		}
		db.KeyValues = append(db.KeyValues, &av.KeyValues{Key: key})
	}
	data, _ := json.Marshal(db)
	data = append([]byte(`{"future":9007199254740993,`), data[1:]...)
	path := av.GetAttributeViewDataPath(id)
	if err := os.WriteFile(path, data, 0600); err != nil {
		t.Fatal(err)
	}
	read := func() []byte {
		t.Helper()
		b, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		return b
	}
	transfer := DatabaseTransfer{Mode: "inspect", Format: "tsv", Data: "\ufefftitle\ttext\tnumber\tcheckbox\tdate\tmSelect\r\nFirst\t\"line1\nline2\"\t0\tfalse\t2026-01-20\t\"[\"\"a,b\"\",\"\"second\"\"]\"\r\nSecond\t=1+2\t8\ttrue\t\t"}
	b := DatabaseBatch{Revision: resourceHash(data), Transfer: &transfer}
	run := func(apply bool) *DatabaseBatchResult {
		t.Helper()
		res, err := editDatabaseCells(f.box.ID, id, &b, apply)
		if err != nil {
			t.Fatal(err)
		}
		b.Plan = res.Plan
		return res
	}
	transfer.Fields = run(false).Transfer.Fields
	transfer.Mode = "append"
	preview := run(false)
	if len(preview.Changes) != 10 || !bytes.Equal(read(), data) {
		t.Fatal(preview.Changes)
	}
	original := transfer.Data
	transfer.Data = strings.Replace(original, "Second", "Third", 1)
	if _, err := editDatabaseCells(f.box.ID, id, &b, true); err == nil {
		t.Fatal("changed input accepted")
	}
	transfer.Data = original
	applied := run(true)
	if !applied.Applied || !bytes.Contains(read(), []byte("9007199254740993")) {
		t.Fatal("missing extension")
	}
	b.Revision = applied.Revision
	transfer = DatabaseTransfer{Mode: "export", Format: "csv"}
	out := run(false).Transfer
	if out.Rows != 2 || strings.Contains(out.Data, ",=1+2") || !strings.Contains(out.Data, "0,false") {
		t.Fatal(out.Data)
	}
	transfer = DatabaseTransfer{Mode: "update", Format: "csv", Match: "itemID", Data: out.Data, Fields: out.Fields, Encoded: true, ClearBlank: true}
	if deltas := run(false).Changes; len(deltas) != 0 {
		t.Fatal("lossy round trip", deltas)
	}
	prior := read()
	transfer = DatabaseTransfer{Mode: "update", Format: "csv", Match: db.KeyValues[2].Key.ID, Fields: []string{db.KeyValues[2].Key.ID, db.KeyValues[3].Key.ID}, Data: "hours,done\n0,true\n8,broken"}
	if _, err := editDatabaseCells(f.box.ID, id, &b, true); err == nil || !bytes.Equal(prior, read()) {
		t.Fatal("invalid final row changed the database")
	}
	transfer.Data = "hours,done\n8,false\n0,true"
	if len(run(false).Changes) != 2 {
		t.Fatal("numeric matching failed")
	}
	b = DatabaseBatch{Revision: b.Revision, Undo: true}
	run(false)
	run(true)
	if !bytes.Equal(read(), data) {
		t.Fatal("undo did not restore original bytes")
	}
}
