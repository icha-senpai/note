// Scribli - Refactor your thinking
// SPDX-License-Identifier: AGPL-3.0-or-later

package av

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"testing"

	"github.com/icha-senpai/note/inkwell/cache"
	"github.com/icha-senpai/note/inkwell/util"
	"github.com/icha-senpai/note/third_party/forks/lute/ast"
)

func databaseFixture(t testing.TB, rows int) *AttributeView {
	t.Helper()
	original := util.DataDir
	util.DataDir = t.TempDir()
	id := ast.NewNodeID()
	t.Cleanup(func() { util.DataDir = original; cache.RemoveAVData(id) })
	primary := &KeyValues{Key: &Key{ID: ast.NewNodeID(), Name: "Task", Type: KeyTypeBlock}}
	field := &KeyValues{Key: &Key{ID: ast.NewNodeID(), Name: "Owner", Type: KeyTypeText}}
	view := &View{ID: ast.NewNodeID(), LayoutType: LayoutTypeTable, PageSize: 50, Table: NewLayoutTable()}
	for _, column := range []*KeyValues{primary, field} {
		view.Table.Columns = append(view.Table.Columns, &ViewTableColumn{BaseField: &BaseField{ID: column.Key.ID}})
	}
	for i := 0; i < rows; i++ {
		item := ast.NewNodeID()
		view.ItemIDs = append(view.ItemIDs, item)
		primary.Values = append(primary.Values, &Value{ID: ast.NewNodeID(), KeyID: primary.Key.ID, BlockID: item, Type: KeyTypeBlock, Block: &ValueBlock{ID: ast.NewNodeID(), Content: fmt.Sprintf("Task %d", i), Icon: "1f4da"}})
		field.Values = append(field.Values, &Value{ID: ast.NewNodeID(), KeyID: field.Key.ID, BlockID: item, Type: KeyTypeText, Text: &ValueText{Content: "Scribli"}})
	}
	return &AttributeView{ID: id, Spec: 5, Name: "Project", ViewID: view.ID, Views: []*View{view}, KeyValues: []*KeyValues{primary, field}}
}

func TestDatabasePreservesExtensions(t *testing.T) {
	db := databaseFixture(t, 3)
	raw, err := json.Marshal(db)
	if err != nil {
		t.Fatal(err)
	}
	raw = bytes.Replace(raw, []byte(`"name":"Project"`), []byte(`"name":"Project","external":{"sequence":9007199254740993}`), 1)
	raw = bytes.Replace(raw, []byte(`"name":"Owner"`), []byte(`"name":"Owner","futureFormat":"custom"`), 1)
	raw = bytes.Replace(raw, []byte(`"content":"Task 0"`), []byte(`"content":"Task 0","rich":[{"strong":true}]`), 1)
	raw = bytes.Replace(raw, []byte(`"content":"Task 1"`), []byte(`"content":"Task 1","privateRow":"removed"`), 1)
	raw = bytes.Replace(raw, []byte(`"columns":`), []byte(`"futureLayout":"dense","columns":`), 1)
	file := GetAttributeViewDataPath(db.ID)
	if err = os.WriteFile(file, raw, 0600); err != nil {
		t.Fatal(err)
	}
	got, err := ParseAttributeView(db.ID)
	if err != nil {
		t.Fatal(err)
	}
	stale, err := ParseAttributeView(db.ID)
	if err != nil {
		t.Fatal(err)
	}
	primary := got.KeyValues[0]
	primary.Values = []*Value{primary.Values[2], primary.Values[0]}
	got.KeyValues[0], got.KeyValues[1] = got.KeyValues[1], primary
	got.KeyValues[0].Key.Name = "Team"
	got.Views[0].Table.Columns[0].Hidden = true
	if err = SaveAttributeView(got); err != nil {
		t.Fatal(err)
	}
	got.Name = "Renamed"
	if err = SaveAttributeView(got); err != nil {
		t.Fatal(err)
	}
	stale.Name = "Overwrite"
	if err = SaveAttributeView(stale); !errors.Is(err, ErrDatabaseChanged) {
		t.Fatalf("stale save: %v", err)
	}
	saved, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	var compact bytes.Buffer
	if err = json.Compact(&compact, saved); err != nil {
		t.Fatal(err)
	}
	for _, expected := range []string{`"sequence":9007199254740993`, `"futureFormat":"custom"`, `"futureLayout":"dense"`, `"name":"Team"`, `"name":"Renamed"`, `"hidden":true`} {
		if !bytes.Contains(compact.Bytes(), []byte(expected)) {
			t.Fatalf("missing %s", expected)
		}
	}
	var check struct {
		KeyValues []struct {
			Values []struct {
				Block struct {
					Content string
					Rich    []map[string]bool
				}
			}
		}
	}
	if err = json.Unmarshal(saved, &check); err != nil {
		t.Fatal(err)
	}
	values := check.KeyValues[1].Values
	if len(values) != 2 || values[1].Block.Content != "Task 0" || len(values[1].Block.Rich) != 1 || len(values[0].Block.Rich) != 0 || bytes.Contains(saved, []byte("privateRow")) {
		t.Fatal("row data followed position rather than identity")
	}
	var schema struct {
		KeyValues []struct{ Key struct{ FutureFormat string } }
	}
	if err = json.Unmarshal(saved, &schema); err != nil || schema.KeyValues[0].Key.FutureFormat != "custom" || schema.KeyValues[1].Key.FutureFormat != "" {
		t.Fatal("field metadata followed position rather than identity")
	}
}

func TestDatabasePreservationMatchesFiltersAndCells(t *testing.T) {
	before := []byte(`{"id":"a","views":[{"id":"view","filters":[{"column":"status","operator":"=","custom":"one"},{"column":"status","operator":"!=","custom":"two"}]}],"keyValues":[{"key":{"id":"cost"},"values":[{"id":"before","blockID":"row","formulaCache":"keep"}]}]}`)
	after := []byte(`{"id":"a","views":[{"id":"view","filters":[{"column":"status","operator":"!="},{"column":"status","operator":"="}]}],"keyValues":[{"key":{"id":"cost"},"values":[{"id":"after","blockID":"row"}]}]}`)
	result, err := preserveDatabaseFields(before, after, true)
	if err != nil || !bytes.Contains(result, []byte(`"custom":"two","operator":"!="`)) || !bytes.Contains(result, []byte(`"formulaCache":"keep","id":"after"`)) {
		t.Fatalf("lost extension: %s %v", result, err)
	}
	if _, err = preserveDatabaseFields(before, bytes.Replace(after, []byte(`"!="`), []byte(`"unknown"`), 1), true); err == nil {
		t.Fatal("silently guessed ambiguous extension owner")
	}
}

func TestDatabaseEncryptedSaveIsolation(t *testing.T) {
	db := databaseFixture(t, 2)
	box := ast.NewNodeID()
	provider := AVDEKProvider
	t.Cleanup(func() { AVDEKProvider = provider; SetAVBoxID(db.ID, "") })
	locked := false
	AVDEKProvider = func(id string) ([]byte, error) {
		if id != box || locked {
			return nil, errors.New("locked")
		}
		return bytes.Repeat([]byte{7}, 32), nil
	}
	raw, _ := json.Marshal(db)
	raw = bytes.Replace(raw, []byte(`"content":"Task 0"`), []byte(`"content":"Task 0","extra":"secret extension"`), 1)
	if err := writeAttributeViewData(db.ID, box, raw); err != nil {
		t.Fatal(err)
	}
	if err := writeAttributeViewData(db.ID, "", []byte("same-name public sentinel")); err != nil {
		t.Fatal(err)
	}
	loaded, err := ParseAttributeViewInBox(db.ID, box)
	if err != nil {
		t.Fatal(err)
	}
	SetAVBoxID(db.ID, "")
	loaded.Name = "Confidential"
	if err = SaveAttributeView(loaded); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(util.DataDir, box, "storage", "av", db.ID+".json")
	cipher, err := os.ReadFile(path)
	if err != nil || !util.IsCiphertext(cipher) || bytes.Contains(cipher, []byte("Confidential")) {
		t.Fatal("not encrypted", err)
	}
	data, err := ReadAttributeViewDataInBox(db.ID, box)
	if err != nil || !bytes.Contains(data, []byte("secret extension")) || !bytes.Contains(data, []byte("Confidential")) {
		t.Fatal("lost encrypted data", err)
	}
	locked = true
	cache.SetAVDataInBox(db.ID, box, data)
	if _, err = ParseAttributeViewInBox(db.ID, box); err == nil {
		t.Fatal("cached plaintext returned while locked")
	}
	if err = SaveAttributeView(loaded); err == nil {
		t.Fatal("locked save succeeded")
	}
	public, err := os.ReadFile(GetAttributeViewDataPath(db.ID))
	if err != nil || string(public) != "same-name public sentinel" {
		t.Fatal("public database overwritten")
	}
}

func BenchmarkDatabaseRoundTrip(b *testing.B) {
	for _, rows := range []int{100, 1000, 10000} {
		b.Run(fmt.Sprint(rows), func(b *testing.B) {
			db := databaseFixture(b, rows)
			if err := SaveAttributeView(db); err != nil {
				b.Fatal(err)
			}
			b.ReportAllocs()
			b.ResetTimer()
			for i := 0; i < b.N; i++ {
				got, err := ParseAttributeView(db.ID)
				if err != nil {
					b.Fatal(err)
				}
				got.KeyValues[1].Values[rows-1].Text.Content = fmt.Sprint(i)
				if err = SaveAttributeView(got); err != nil {
					b.Fatal(err)
				}
			}
		})
	}
}
