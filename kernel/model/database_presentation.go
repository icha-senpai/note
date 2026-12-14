// Scribli - Refactor your thinking
// SPDX-License-Identifier: AGPL-3.0-or-later

package model

import (
	"bytes"
	"encoding/json"
	"errors"
	"slices"

	"github.com/icha-senpai/note/kernel/av"
)

var databaseNumberFormats = []av.NumberFormat{"", "commas", "percent", "USD", "CNY", "EUR", "GBP", "JPY", "RUB", "INR", "KRW", "TRY", "CAD", "CHF", "THB", "AUD", "HKD", "TWD", "MOP", "SGD", "NZD", "ILS", "SKK"}

func preparePresentation(raw []byte, db *av.AttributeView, edit DatabaseFieldEdit) ([]byte, []DatabaseDelta, string, error) {
	fail := func(msg string) ([]byte, []DatabaseDelta, string, error) { return nil, nil, "", errors.New(msg) }
	if edit.Formula != "" || edit.Lookup != nil || edit.Validation != nil || edit.Type != "" || edit.Name != "" || edit.NewID != "" || len(edit.Options) != 0 {
		return fail("review presentation separately")
	}
	if _, _, err := transferColumns(db); err != nil {
		return nil, nil, "", err
	}
	var root map[string]any
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.UseNumber()
	if decoder.Decode(&root) != nil {
		return fail("invalid database")
	}
	var delta DatabaseDelta
	if edit.Action == "format" {
		if edit.KeyID == "" || edit.ViewID != "" || edit.Colors != nil || edit.NumberFormat == nil || !slices.Contains(databaseNumberFormats, *edit.NumberFormat) {
			return fail("select a number field and supported format")
		}
		columns, _ := root["keyValues"].([]any)
		for i, c := range db.KeyValues {
			if c.Key.ID != edit.KeyID || c.Key.Type != av.KeyTypeNumber {
				continue
			}
			if c.Key.NumberFormat == *edit.NumberFormat {
				return fail("number format has not changed")
			}
			col, _ := columns[i].(map[string]any)
			key, _ := col["key"].(map[string]any)
			if key == nil {
				return fail("missing field definition")
			}
			key["numberFormat"] = *edit.NumberFormat
			delta = DatabaseDelta{KeyID: edit.KeyID, Before: c.Key.NumberFormat, After: *edit.NumberFormat}
		}
		if delta.KeyID == "" {
			return fail("unknown numeric field")
		}
	} else {
		if edit.ViewID == "" || edit.KeyID != "" || edit.NumberFormat != nil || edit.Colors == nil || db.Spec < 5 {
			return fail("select a current view and supply an ordered color rule list")
		}
		rules := *edit.Colors
		if err := av.ValidateConditionalColors(db, rules); err != nil {
			return nil, nil, "", err
		}
		views, _ := root["views"].([]any)
		for i, v := range db.Views {
			if v == nil || v.ID != edit.ViewID {
				continue
			}
			if delta.KeyID != "" {
				return fail("ambiguous view ID")
			}
			view, _ := views[i].(map[string]any)
			if view == nil {
				return fail("missing view definition")
			}
			before := view["conditionalColors"]
			after, err := av.MergeColorRules(before, rules)
			if err != nil {
				return nil, nil, "", err
			}
			oldJSON, _ := json.Marshal(before)
			newJSON, _ := json.Marshal(after)
			if bytes.Equal(oldJSON, newJSON) || len(v.ConditionalColors) == 0 && len(rules) == 0 {
				return fail("conditional colors have not changed")
			}
			if len(rules) == 0 {
				delete(view, "conditionalColors")
			} else {
				view["conditionalColors"] = after
				if db.Spec < av.PresentationSpec {
					root["spec"] = av.PresentationSpec
				}
			}
			delta = DatabaseDelta{KeyID: v.ID, Before: before, After: after}
		}
		if delta.KeyID == "" {
			return fail("unknown view")
		}
	}
	next, err := json.Marshal(root)
	return next, []DatabaseDelta{delta}, delta.KeyID, err
}
