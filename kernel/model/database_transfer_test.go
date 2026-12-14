// Scribli - Refactor your thinking
// SPDX-License-Identifier: AGPL-3.0-or-later

package model

import (
	"bytes"
	"encoding/json"
	"os"
	"strings"
	"testing"

	"github.com/icha-senpai/note/kernel/av"
	"github.com/icha-senpai/note/third_party/forks/lute/ast"
)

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
