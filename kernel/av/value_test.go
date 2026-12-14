// Scribli - Refactor your thinking
// Copyright (c) 2020-present, Scribli
//
// This program is free software: you can redistribute it and/or modify
// it under the terms of the GNU Affero General Public License as published by
// the Free Software Foundation, either version 3 of the License, or
// (at your option) any later version.
//
// This program is distributed in the hope that it will be useful,
// but WITHOUT ANY WARRANTY; without even the implied warranty of
// MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
// GNU Affero General Public License for more details.
//
// You should have received a copy of the GNU Affero General Public License
// along with this program.  If not, see <https://www.gnu.org/licenses/>.

package av

import "testing"

func TestRollupEmptyAndZero(t *testing.T) {
	key := &Key{ID: "cost", Type: KeyTypeNumber}
	values := []*KeyValues{{Key: key, Values: []*Value{
		{BlockID: "a", Type: KeyTypeNumber, Number: &ValueNumber{}},
		{BlockID: "b", Type: KeyTypeNumber, Number: NewFormattedValueNumber(8, NumberFormatNone)},
		{BlockID: "c", Type: KeyTypeNumber, Number: NewFormattedValueNumber(0, NumberFormatNone)},
	}}}
	for _, tc := range []struct {
		op   CalcOperator
		ids  []string
		want float64
	}{
		{CalcOperatorAverage, []string{"a", "b", "c"}, 4},
		{CalcOperatorMedian, []string{"a", "b", "c"}, 4},
		{CalcOperatorMin, []string{"a", "b"}, 8},
		{CalcOperatorRange, []string{"a", "b"}, 0},
	} {
		r := &ValueRollup{}
		r.BuildContents(values, key, &Value{Relation: &ValueRelation{BlockIDs: tc.ids}}, &RollupCalc{Operator: tc.op}, nil)
		if len(r.Contents) != 1 || r.Contents[0].Number.Content != tc.want {
			t.Fatalf("%s: got %+v", tc.op, r.Contents)
		}
	}
	r := &ValueRollup{Contents: []*Value{{Checkbox: &ValueCheckbox{Checked: true}}, {Checkbox: &ValueCheckbox{}}, {Checkbox: &ValueCheckbox{}}}}
	r.calcContents(&RollupCalc{Operator: CalcOperatorPercentChecked}, &Key{Type: KeyTypeCheckbox})
	if r.Contents[0].Number.Content != 100.0/3 {
		t.Fatal("truncated percentage")
	}
}

func TestValueRollupCalcUniqueValues(t *testing.T) {
	t.Run("Text", func(t *testing.T) {
		rollup := &ValueRollup{Contents: []*Value{
			{Type: KeyTypeText, Text: &ValueText{Content: "11"}},
			{Type: KeyTypeText, Text: &ValueText{Content: "Carry Bag"}},
			{Type: KeyTypeText, Text: &ValueText{Content: "Carry Bag"}},
		}}

		rollup.calcContents(&RollupCalc{Operator: CalcOperatorUniqueValues}, &Key{Type: KeyTypeText})

		if 2 != len(rollup.Contents) {
			t.Fatalf("expected 2 unique values, got %d", len(rollup.Contents))
		}
		if "11" != rollup.Contents[0].String(true) || "Carry Bag" != rollup.Contents[1].String(true) {
			t.Fatalf("unexpected unique values: %q, %q", rollup.Contents[0].String(true), rollup.Contents[1].String(true))
		}
	})

	t.Run("Multiple Select", func(t *testing.T) {
		rollup := &ValueRollup{Contents: []*Value{
			{Type: KeyTypeMSelect, MSelect: []*ValueSelect{{Content: "A"}, {Content: "B"}}},
			{Type: KeyTypeMSelect, MSelect: []*ValueSelect{{Content: "B"}, {Content: "C"}}},
			{Type: KeyTypeMSelect, MSelect: []*ValueSelect{{Content: "A"}}},
		}}

		rollup.calcContents(&RollupCalc{Operator: CalcOperatorUniqueValues}, &Key{Type: KeyTypeMSelect})

		if 2 != len(rollup.Contents) {
			t.Fatalf("expected 2 non-empty values, got %d", len(rollup.Contents))
		}
		if "A B" != rollup.Contents[0].String(true) || "C" != rollup.Contents[1].String(true) {
			t.Fatalf("unexpected unique values: %q, %q", rollup.Contents[0].String(true), rollup.Contents[1].String(true))
		}
	})
}

func TestValueRollupCalcCountAll(t *testing.T) {
	t.Run("Relation", func(t *testing.T) {
		rollup := &ValueRollup{Contents: []*Value{
			{Type: KeyTypeRelation, Relation: &ValueRelation{BlockIDs: []string{"order-1", "order-2"}}},
			{Type: KeyTypeRelation, Relation: &ValueRelation{BlockIDs: []string{"order-3"}}},
		}}

		rollup.calcContents(&RollupCalc{Operator: CalcOperatorCountAll}, &Key{Type: KeyTypeRelation})

		if 1 != len(rollup.Contents) || nil == rollup.Contents[0].Number {
			t.Fatalf("unexpected calculation result: %+v", rollup.Contents)
		}
		if 3 != rollup.Contents[0].Number.Content {
			t.Fatalf("expected 3 relation entries, got %v", rollup.Contents[0].Number.Content)
		}
	})

	t.Run("Scalar", func(t *testing.T) {
		rollup := &ValueRollup{Contents: []*Value{
			{Type: KeyTypeText, Text: &ValueText{Content: "A"}},
			{Type: KeyTypeText, Text: &ValueText{Content: "B"}},
		}}

		rollup.calcContents(&RollupCalc{Operator: CalcOperatorCountAll}, &Key{Type: KeyTypeText})

		if 1 != len(rollup.Contents) || nil == rollup.Contents[0].Number {
			t.Fatalf("unexpected calculation result: %+v", rollup.Contents)
		}
		if 2 != rollup.Contents[0].Number.Content {
			t.Fatalf("expected 2 scalar entries, got %v", rollup.Contents[0].Number.Content)
		}
	})
}
