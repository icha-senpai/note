// Scribli - Refactor your thinking
// SPDX-License-Identifier: AGPL-3.0-or-later

package model

import (
	"encoding/json"
	"os"
	"testing"

	"github.com/icha-senpai/note/kernel/av"
	"github.com/icha-senpai/note/third_party/forks/lute/ast"
)

func TestIncrementalDatabaseFormulas(t *testing.T) {
	fixture := setupFileOperationTest(t)
	id, a, b := ast.NewNodeID(), ast.NewNodeID(), ast.NewNodeID()
	primary := &av.KeyValues{Key: &av.Key{ID: ast.NewNodeID(), Type: av.KeyTypeBlock}}
	hours := &av.KeyValues{Key: &av.Key{ID: ast.NewNodeID(), Type: av.KeyTypeNumber}}
	for i, row := range []string{a, b} {
		primary.Values = append(primary.Values, &av.Value{ID: ast.NewNodeID(), BlockID: row, KeyID: primary.Key.ID, Type: av.KeyTypeBlock, Block: &av.ValueBlock{Content: "Task"}, IsDetached: true})
		hours.Values = append(hours.Values, &av.Value{ID: ast.NewNodeID(), BlockID: row, KeyID: hours.Key.ID, Type: av.KeyTypeNumber, Number: av.NewFormattedValueNumber(float64(i+1), av.NumberFormatNone)})
	}
	formula := func(expression string) *av.KeyValues {
		return &av.KeyValues{Key: &av.Key{ID: ast.NewNodeID(), Type: av.KeyTypeNumber, Formula: expression}}
	}
	total := formula(`round(coalesce(field("` + hours.Key.ID + `"), 0))`)
	cost := formula(`field("` + total.Key.ID + `") * 5`)
	other := formula(`length(field("` + primary.Key.ID + `"))`)
	db := &av.AttributeView{ID: id, Spec: av.CurrentSpec, KeyValues: []*av.KeyValues{primary, hours, cost, other, total}}
	raw, err := json.Marshal(db)
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(av.GetAttributeViewDataPath(id), raw, 0600); err != nil {
		t.Fatal(err)
	}
	check := func(want int, first, second float64) {
		t.Helper()
		current, err := av.ParseAttributeView(id)
		if err != nil {
			t.Fatal(err)
		}
		if _, err = projectDatabaseFormulas(current, ""); err != nil {
			t.Fatal(err)
		}
		formulaCache.Lock()
		defer formulaCache.Unlock()
		if formulaCache.current == nil || formulaCache.current.evaluations != want {
			t.Fatalf("expected %d evaluations, got %+v", want, formulaCache.current)
		}
		for row, expected := range map[string]float64{a: first, b: second} {
			if v := current.GetValue(cost.Key.ID, row); v == nil || v.Number == nil || v.Number.Content != expected {
				t.Fatalf("expected %v in %s, got %+v", expected, row, v)
			}
		}
	}
	revision := resourceHash(raw)
	edit := func(value any, undo bool) {
		t.Helper()
		batch := &DatabaseBatch{Revision: revision, Undo: undo}
		if !undo {
			batch.Changes = []DatabaseCellChange{{ItemID: a, KeyID: hours.Key.ID, Value: value, Clear: value == nil}}
		}
		preview, err := editDatabaseCells(fixture.box.ID, id, batch, false)
		if err != nil {
			t.Fatal(err)
		}
		batch.Plan = preview.Plan
		applied, err := editDatabaseCells(fixture.box.ID, id, batch, true)
		if err != nil {
			t.Fatal(err)
		}
		revision = applied.Revision
	}
	check(6, 5, 10)
	check(0, 5, 10)
	edit(1.1, false)
	check(1, 5, 10)
	edit(3.0, false)
	check(2, 15, 10)
	edit(nil, false)
	check(2, 0, 10)
	edit(7.0, false)
	check(2, 35, 10)
	edit(nil, true)
	check(6, 0, 10)
}
