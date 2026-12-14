// Scribli - Refactor your thinking
// SPDX-License-Identifier: AGPL-3.0-or-later

package model

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"unicode"

	"github.com/icha-senpai/note/inkwell/av"
	"github.com/icha-senpai/note/third_party/forks/lute/ast"
)

type DatabaseFieldEdit struct {
	Projection   *av.Projection              `json:"projection,omitempty"`
	DateKey      *string                     `json:"dateKey,omitempty"`
	Columns      *[]string                   `json:"columns,omitempty"`
	Hidden       *[]string                   `json:"hidden,omitempty"`
	Filters      *[]*av.ViewFilter           `json:"filters,omitempty"`
	Sorts        *[]*av.ViewSort             `json:"sorts,omitempty"`
	ViewID       string                      `json:"viewID,omitempty"`
	Colors       *[]*av.ConditionalColorRule `json:"colors,omitempty"`
	NumberFormat *av.NumberFormat            `json:"numberFormat,omitempty"`
	Formula      string                      `json:"formula,omitempty"`
	Lookup       *DatabaseLookup             `json:"lookup,omitempty"`
	Validation   *av.FieldValidation         `json:"validation,omitempty"`
	Action       string                      `json:"action"`
	KeyID        string                      `json:"keyID,omitempty"`
	NewID        string                      `json:"newID,omitempty"`
	Name         string                      `json:"name"`
	Type         av.KeyType                  `json:"type,omitempty"`
	Options      []string                    `json:"options,omitempty"`
}

type DatabaseLookup struct {
	RelationID string          `json:"relationID"`
	DatabaseID string          `json:"databaseID"`
	Revision   string          `json:"revision"`
	FieldID    string          `json:"fieldID"`
	Operator   av.CalcOperator `json:"operator"`
}

func databaseOperators(t av.KeyType) []av.CalcOperator {
	if !databaseScalar(t) && t != av.KeyTypeBlock {
		return nil
	}
	ops := []av.CalcOperator{av.CalcOperatorNone, av.CalcOperatorUniqueValues, av.CalcOperatorCountValues, av.CalcOperatorCountUniqueValues}
	switch t {
	case av.KeyTypeNumber:
		return append(ops, av.CalcOperatorSum, av.CalcOperatorAverage, av.CalcOperatorMedian, av.CalcOperatorMin, av.CalcOperatorMax, av.CalcOperatorRange)
	case av.KeyTypeCheckbox:
		return append(ops, av.CalcOperatorChecked, av.CalcOperatorUnchecked, av.CalcOperatorPercentChecked, av.CalcOperatorPercentUnchecked)
	case av.KeyTypeDate:
		return append(ops, av.CalcOperatorEarliest, av.CalcOperatorLatest)
	}
	return ops
}

func databaseScalar(t av.KeyType) bool {
	switch t {
	case av.KeyTypeText, av.KeyTypeNumber, av.KeyTypeCheckbox, av.KeyTypeDate, av.KeyTypeURL, av.KeyTypeEmail, av.KeyTypePhone, av.KeyTypeSelect, av.KeyTypeMSelect:
		return true
	}
	return false
}

func convertDatabaseValue(value any, target av.KeyType) (any, error) {
	if target == av.KeyTypeText {
		switch x := value.(type) {
		case string:
			return x, nil
		case float64:
			return strconv.FormatFloat(x, 'f', -1, 64), nil
		case bool:
			return strconv.FormatBool(x), nil
		default:
			raw, err := json.Marshal(x)
			return string(raw), err
		}
	}
	if s, ok := value.(string); ok {
		switch target {
		case av.KeyTypeNumber:
			n, err := strconv.ParseFloat(s, 64)
			if err != nil || strconv.FormatFloat(n, 'f', -1, 64) != s {
				return nil, errors.New("expected a decimal that round-trips without changing text")
			}
			return n, nil
		case av.KeyTypeCheckbox:
			if s != "true" && s != "false" {
				return nil, errors.New("expected true or false")
			}
			return s == "true", nil
		case av.KeyTypeSelect, av.KeyTypeMSelect:
			return []any{s}, nil
		case av.KeyTypeDate:
			var date map[string]any
			if json.Unmarshal([]byte(s), &date) != nil {
				return nil, errors.New("expected a date object with start in Unix milliseconds")
			}
			return date, nil
		}
	}
	return value, nil
}

func prepareDatabaseSchema(raw []byte, db *av.AttributeView, edit DatabaseFieldEdit) ([]byte, []DatabaseDelta, string, error) {
	fail := func(msg string) ([]byte, []DatabaseDelta, string, error) { return nil, nil, "", errors.New(msg) }
	if edit.Action != "view_query" && (edit.Filters != nil || edit.Sorts != nil) {
		return fail("review filters and sorts separately")
	}
	if edit.Action != "view_columns" && (edit.Columns != nil || edit.Hidden != nil) {
		return fail("review column layout separately")
	}
	if edit.Action != "calendar" && edit.DateKey != nil {
		return fail("review calendar field separately")
	}
	if (edit.Action == "projection") != (edit.Projection != nil) {
		return fail("review projection settings separately")
	}
	if edit.Action == "projection" || edit.Action == "calendar" || edit.Action == "colors" || edit.Action == "format" || edit.Action == "view_query" || edit.Action == "view_columns" {
		return preparePresentation(raw, db, edit)
	}
	if edit.ViewID != "" || edit.Colors != nil || edit.NumberFormat != nil {
		return fail("review formatting separately")
	}
	editing := edit.Action == "formula"
	if edit.Formula != "" && !editing && edit.Action != "create" {
		return fail("only create or formula accepts an expression")
	}
	if edit.Formula != "" && db.Spec < 5 {
		return fail("upgrade this legacy database before adding formulas")
	}
	if edit.Action != "validate" && !editing && (edit.Name == "" || len(edit.Name) > 256 || strings.TrimSpace(edit.Name) != edit.Name || strings.IndexFunc(edit.Name, unicode.IsControl) >= 0 || edit.Name == "id_mod" || edit.Name == "id_mod_raw") {
		return fail("enter a valid field name")
	}
	sourceIndex := -1
	ids := map[string]bool{}
	for i, col := range db.KeyValues {
		if col == nil || col.Key == nil || col.Key.ID == "" || ids[col.Key.ID] {
			return fail("invalid or duplicate field identity")
		}
		ids[col.Key.ID] = true
		if col.Key.ID == edit.KeyID {
			sourceIndex = i
		}
		if edit.Action == "validate" || editing {
			continue
		}
		if strings.EqualFold(col.Key.Name, edit.Name) && (edit.Action != "rename" || col.Key.ID != edit.KeyID || col.Key.Name == edit.Name) {
			return fail("field name already in use")
		}
		if edit.Action != "rename" || col.Key.ID != edit.KeyID {
			for _, suffix := range []string{"_raw", "_end", "_str", "_created"} {
				if col.Key.Name+suffix == edit.Name || edit.Name+suffix == col.Key.Name {
					return fail("field name conflicts with a template variable")
				}
			}
		}
	}
	if edit.Action != "create" && sourceIndex < 0 {
		return fail("unknown source field")
	}
	// Keep future native properties and large JSON numbers intact.
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.UseNumber()
	var root map[string]any
	if decoder.Decode(&root) != nil {
		return fail("invalid database")
	}
	columns, _ := root["keyValues"].([]any)
	if len(columns) != len(db.KeyValues) {
		return fail("invalid native fields")
	}
	if editing {
		k := db.KeyValues[sourceIndex].Key
		if k.Formula == "" || edit.Formula == "" || edit.Name != "" || edit.NewID != "" || edit.Type != "" || len(edit.Options) > 0 || edit.Validation != nil || edit.Lookup != nil {
			return fail("select an existing formula and supply its expression only")
		}
		column, _ := columns[sourceIndex].(map[string]any)
		key, _ := column["key"].(map[string]any)
		if key == nil {
			return fail("missing formula definition")
		}
		key["scribliFormula"] = edit.Formula
		next, err := json.Marshal(root)
		return next, []DatabaseDelta{{KeyID: k.ID, Before: k.Formula, After: edit.Formula}}, k.ID, err
	}
	if edit.Action == "validate" {
		if edit.Validation == nil || edit.Name != "" || edit.Type != "" || edit.NewID != "" || len(edit.Options) > 0 {
			return fail("provide a field ID and validation rules only")
		}
		column, _ := columns[sourceIndex].(map[string]any)
		key, _ := column["key"].(map[string]any)
		if key == nil {
			return fail("missing native field")
		}
		old := db.KeyValues[sourceIndex].Key.Validation
		rule := edit.Validation
		if *rule == (av.FieldValidation{}) {
			delete(key, "scribliValidation")
			rule = nil
		} else {
			if db.Spec < 5 {
				return fail("upgrade this legacy database before enabling validation")
			}
			root["spec"] = max(db.Spec, av.ValidationSpec)
			key["scribliValidation"] = rule
		}
		before, _ := json.Marshal(old)
		after, _ := json.Marshal(rule)
		if bytes.Equal(before, after) {
			return fail("validation rules have not changed")
		}
		next, err := json.Marshal(root)
		return next, []DatabaseDelta{{KeyID: edit.KeyID, Before: old, After: rule}}, edit.KeyID, err
	}
	if edit.Validation != nil {
		return fail("use validate to configure field rules")
	}
	if edit.Action == "rename" {
		if edit.NewID != "" || edit.Type != "" || len(edit.Options) > 0 {
			return fail("rename cannot change the type or options")
		}
		old := db.KeyValues[sourceIndex].Key
		deltas := []DatabaseDelta{{KeyID: old.ID, Before: old.Name, After: edit.Name}}
		for i, col := range db.KeyValues {
			template := col.Key.Template
			if template == "" || old.Name == "" || !strings.Contains(template, old.Name) {
				continue
			}
			// Only complete, unambiguous lookups can be migrated automatically.
			// Don't replace text inside arbitrary expressions or quoted literals.
			from := ".action{." + old.Name + "}"
			if !ast.IsNodeIDPattern(old.ID) || strings.IndexFunc(old.Name, func(r rune) bool { return r != '_' && !unicode.IsLetter(r) && !unicode.IsDigit(r) }) >= 0 ||
				strings.Contains(strings.ReplaceAll(template, from, ""), ".action{") || !strings.Contains(template, from) {
				return fail("a template may use this name; switch it to an ID reference before renaming")
			}
			for _, other := range db.KeyValues {
				if other.Key.ID != old.ID && other.Key.Name == old.Name {
					return fail("ambiguous field name in template")
				}
			}
			updated := strings.ReplaceAll(template, from, `.action{index .id_mod "`+old.ID+`"}`)
			def, _ := columns[i].(map[string]any)
			templateKey, _ := def["key"].(map[string]any)
			if templateKey == nil {
				return fail("missing template field")
			}
			templateKey["template"] = updated
			deltas = append(deltas, DatabaseDelta{KeyID: col.Key.ID, Before: template, After: updated})
		}
		column, _ := columns[sourceIndex].(map[string]any)
		key, _ := column["key"].(map[string]any)
		if key == nil {
			return fail("missing native field")
		}
		key["name"] = edit.Name
		next, err := json.Marshal(root)
		return next, deltas, old.ID, err
	}
	if edit.Action != "convert" && edit.Action != "create" || edit.Action == "create" && edit.KeyID != "" {
		return fail("choose create, rename or convert")
	}
	if !databaseScalar(edit.Type) && edit.Type != av.KeyTypeRollup || !ast.IsNodeIDPattern(edit.NewID) || ids[edit.NewID] {
		return fail("invalid field type or new ID")
	}
	key := av.NewKey(edit.NewID, edit.Name, "", edit.Type)
	if edit.Formula != "" {
		key.Formula = edit.Formula
		root["spec"] = max(db.Spec, av.FormulaSpec)
	}
	if edit.Type == av.KeyTypeRollup {
		ref := edit.Lookup
		if ref == nil || edit.Action != "create" {
			return fail("create a rollup using a lookup definition")
		}
		relation, err := db.GetKey(ref.RelationID)
		if err != nil || relation.Type != av.KeyTypeRelation || relation.Relation == nil || relation.Relation.AvID != ref.DatabaseID {
			return fail("lookup does not match the selected relation")
		}
		key.Rollup = &av.Rollup{RelationKeyID: ref.RelationID, KeyID: ref.FieldID, Calc: &av.RollupCalc{Operator: ref.Operator}}
	}
	isSelect := edit.Type == av.KeyTypeSelect || edit.Type == av.KeyTypeMSelect
	if isSelect != (len(edit.Options) > 0) || len(edit.Options) > 500 {
		return fail("only select fields require options (1 to 500)")
	}
	seen := map[string]bool{}
	for i, name := range edit.Options {
		if name == "" || len(name) > 256 || strings.TrimSpace(name) != name || strings.IndexFunc(name, unicode.IsControl) >= 0 || seen[name] {
			return fail("enter unique nonempty option names")
		}
		seen[name] = true
		key.Options = append(key.Options, &av.SelectOption{Name: name, Color: strconv.Itoa(1 + i%14)})
	}
	if key.Type == av.KeyTypeDate {
		key.Date = &av.Date{}
	}
	var changes []DatabaseCellChange
	if sourceIndex >= 0 {
		source := db.KeyValues[sourceIndex]
		if !databaseScalar(source.Key.Type) || source.Key.Formula != "" {
			return fail("select a stored scalar field to convert")
		}
		for _, v := range source.Values {
			if v == nil || v.Type != source.Key.Type {
				return fail("source field contains invalid cells")
			}
			value := batchValue(v)
			if value == nil {
				continue
			}
			converted, err := convertDatabaseValue(value, key.Type)
			if err != nil {
				return fail(fmt.Sprintf("item %s: %s", v.BlockID, err))
			}
			changes = append(changes, DatabaseCellChange{ItemID: v.BlockID, KeyID: key.ID, Value: converted})
		}
	}
	column := &av.KeyValues{Key: key}
	root["keyValues"] = append(columns, column)
	order := []string{}
	inOrder := map[string]bool{}
	for _, id := range db.KeyIDs {
		if !inOrder[id] {
			order = append(order, id)
			inOrder[id] = true
		}
	}
	for _, col := range db.KeyValues {
		if !inOrder[col.Key.ID] {
			order = append(order, col.Key.ID)
		}
	}
	if inOrder[key.ID] {
		return fail("field ID already in the saved order")
	}
	root["keyIDs"] = append(order, key.ID)
	views, _ := root["views"].([]any)
	if len(views) == 0 {
		return fail("database has no views")
	}
	for _, item := range views {
		view, _ := item.(map[string]any)
		layout, _ := view["type"].(string)
		list := "fields"
		switch layout {
		case "calendar", "table":
			layout, list = "table", "columns"
		case "gallery", "kanban":
		default:
			return fail("unsupported view layout")
		}
		config, _ := view[layout].(map[string]any)
		if config == nil {
			return fail("missing view configuration")
		}
		fields, ok := config[list].([]any)
		if !ok && config[list] != nil {
			return fail("invalid view fields")
		}
		wrap, _ := config["wrapField"].(bool)
		config[list] = append(fields, &av.BaseField{ID: key.ID, Wrap: wrap})
	}
	next, err := json.Marshal(root)
	if err != nil {
		return nil, nil, "", err
	}
	deltas := []DatabaseDelta{{KeyID: key.ID, After: edit.Name + " (" + string(edit.Type) + ")"}}
	if key.Formula != "" {
		deltas = append(deltas, DatabaseDelta{KeyID: key.ID, After: key.Formula})
	}
	if key.Rollup != nil {
		deltas = append(deltas, DatabaseDelta{KeyID: key.ID, After: edit.Lookup})
	}
	if len(changes) > 0 {
		copyDB := *db
		copyDB.KeyValues = append(copyDB.KeyValues, column)
		var cells []DatabaseDelta
		next, cells, err = prepareDatabaseCells(next, &copyDB, changes)
		if err != nil {
			return nil, nil, "", err
		}
		deltas = append(deltas, cells...)
	}
	return next, deltas, key.ID, nil
}
