// Scribli - Refactor your thinking
// SPDX-License-Identifier: AGPL-3.0-or-later

package av

import (
	"strconv"
	"testing"
)

func TestDeepHierarchy(t *testing.T) {
	items := &KeyValues{Key: &Key{Type: KeyTypeBlock}}
	parents := &KeyValues{Key: &Key{Type: KeyTypeRelation, ID: "parent", Relation: &Relation{AvID: "projects"}, Validation: &FieldValidation{Hierarchy: true}}}
	db := &AttributeView{ID: "projects", KeyValues: []*KeyValues{items, parents}}
	for i := 9999; i >= 0; i-- {
		id := strconv.Itoa(i)
		items.Values = append(items.Values, &Value{BlockID: id})
		if i > 0 {
			parents.Values = append(parents.Values, &Value{Type: KeyTypeRelation, BlockID: id, Relation: &ValueRelation{BlockIDs: []string{strconv.Itoa(i - 1)}}})
		}
	}
	tree, err := db.RelationHierarchy(parents)
	if err != nil || len(tree) != 10000 || tree[9999].Depth != 9999 || tree[0].ItemID != "0" {
		t.Fatal("incorrect tree order or depth", err)
	}
	parents.Values[9998].Relation.BlockIDs = []string{"9999"}
	if err = db.ValidateFields(); err == nil {
		t.Fatal("disconnected cycle accepted")
	}
	parents.Values[9998].Relation.BlockIDs = []string{"missing"}
	if err = db.ValidateFields(); err == nil {
		t.Fatal("missing parent accepted")
	}
}

func TestFieldRulesPreserveEmptyValuesAndCountCharacters(t *testing.T) {
	key := &Key{ID: "code", Type: KeyTypeText, Validation: &FieldValidation{Unique: true, MaxLength: 3}}
	value := func(id, text string) *Value {
		return &Value{BlockID: id, KeyID: key.ID, Type: key.Type, Text: &ValueText{Content: text}}
	}
	col := &KeyValues{Key: key, Values: []*Value{value("one", ""), value("two", " "), value("three", "\u00e9\u00e9\u00e9")}}
	db := &AttributeView{Spec: 5, KeyValues: []*KeyValues{col}}
	if err := db.ValidateFields(); err != nil {
		t.Fatal(err)
	}
	UpgradeSpec(db)
	if db.Spec != 7 {
		t.Fatal("older writers could ignore stored validation")
	}
	col.Values[0].Text.Content = "abcd"
	if err := db.ValidateFields(); err == nil {
		t.Fatal("oversize text accepted")
	}
	col.Values[0].Text.Content = "X"
	col.Values[1].Text.Content = " X "
	if err := db.ValidateFields(); err == nil {
		t.Fatal("duplicate accepted")
	}
	if col.Values[1].Text.Content != " X " {
		t.Fatal("validation rewrote text")
	}
	col.Values[1].Text.Content = "x"
	if err := db.ValidateFields(); err != nil {
		t.Fatal("case-sensitive text should remain distinct", err)
	}
	key.Type = KeyTypeNumber
	if err := db.ValidateFields(); err == nil {
		t.Fatal("incompatible rule survived field type change")
	}
}
