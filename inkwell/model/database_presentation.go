// Scribli - Refactor your thinking
// SPDX-License-Identifier: AGPL-3.0-or-later

package model

import (
	"bytes"
	"encoding/json"
	"errors"
	"reflect"
	"slices"
	"strings"

	"github.com/icha-senpai/note/inkwell/av"
)

var databaseNumberFormats = []av.NumberFormat{"", "commas", "percent", "USD", "CNY", "EUR", "GBP", "JPY", "RUB", "INR", "KRW", "TRY", "CAD", "CHF", "THB", "AUD", "HKD", "TWD", "MOP", "SGD", "NZD", "ILS", "SKK"}

func validateProjection(db *av.AttributeView, view *av.View, p *av.Projection) error {
	if p == nil || !av.IsProjection(p.Kind) || view.Layout() != p.Kind {
		return av.ErrWrongLayoutType
	}
	if !slices.Contains([]string{"", "bar", "line", "pie"}, p.Chart) ||
		!slices.Contains([]string{"", "list", "timeline", "pivot"}, p.Widget) {
		return errors.New("unknown chart or dashboard widget")
	}
	columns, _ := viewColumns(view)
	if len(p.Widgets) > 12 || p.Widgets != nil && (p.Kind != "dashboard" || len(p.Widgets) == 0) {
		return errors.New("dashboard requires 1 to 12 widgets")
	}
	seen := map[string]bool{}
	for _, w := range p.Widgets {
		if strings.TrimSpace(w.ID) == "" || len(w.ID) > 80 || seen[w.ID] || len(w.Name) > 320 ||
			w.Height != 0 && (w.Height < 140 || w.Height > 800) ||
			!slices.Contains([]string{"list", "timeline", "pivot", "bar", "line", "pie", "metric"}, w.Style) {
			return errors.New("invalid dashboard widget or duplicate ID")
		}
		seen[w.ID] = true
		if err := validateProjectionFields(db, columns, map[string]string{"category": w.Category, "measure": w.Measure, "series": w.Series, "date": w.Date}); err != nil {
			return err
		}
	}
	return validateProjectionFields(db, columns, map[string]string{"date": p.Date, "relation": p.Relation, "latitude": p.Latitude, "longitude": p.Longitude, "category": p.Category, "series": p.Series, "measure": p.Measure})
}

func validateProjectionFields(db *av.AttributeView, columns []string, bindings map[string]string) error {
	for role, id := range bindings {
		if id == "" {
			continue
		}
		field, err := db.GetKey(id)
		if err != nil || field == nil || !slices.Contains(columns, id) {
			return errors.New("unknown view field: " + role)
		}
		switch role {
		case "date":
			if !av.CalendarDateType(field.Type) {
				return errors.New("expected date field")
			}
		case "relation":
			if field.Type != av.KeyTypeRelation {
				return errors.New("expected relation field")
			}
		case "latitude", "longitude", "measure":
			if field.Type != av.KeyTypeNumber {
				return errors.New("expected number field: " + role)
			}
		}
	}
	return nil
}

func preparePresentation(raw []byte, db *av.AttributeView, edit DatabaseFieldEdit) ([]byte, []DatabaseDelta, string, error) {
	fail := func(msg string) ([]byte, []DatabaseDelta, string, error) { return nil, nil, "", errors.New(msg) }
	if edit.Formula != "" || edit.Lookup != nil || edit.Validation != nil || edit.Type != "" || edit.Name != "" || edit.NewID != "" || len(edit.Options) != 0 {
		return fail("review presentation separately")
	}
	primary, fields, err := transferColumns(db)
	if err != nil {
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
		if edit.ViewID == "" || edit.KeyID != "" || edit.NumberFormat != nil || db.Spec < 5 {
			return fail("select a current view")
		}
		if edit.Action == "colors" && edit.Colors == nil {
			return fail("supply an ordered color rule list")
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
			if edit.Action == "projection" {
				if err := validateProjection(db, v, edit.Projection); err != nil {
					return nil, nil, "", err
				}
				if reflect.DeepEqual(v.Projection, edit.Projection) || edit.Colors != nil {
					return fail("supply changed projection settings only")
				}
				delta = DatabaseDelta{KeyID: v.ID, Before: v.Projection, After: edit.Projection}
				config, _ := view["projection"].(map[string]any)
				for _, key := range []string{"date", "relation", "latitude", "longitude", "category", "series", "measure", "chart", "widget", "widgets"} {
					delete(config, key)
				}
				data, err := json.Marshal(edit.Projection)
				if err != nil || json.Unmarshal(data, &config) != nil {
					return fail("invalid view settings")
				}
				view["projection"] = config
				root["spec"] = av.CurrentSpec
				continue
			}
			if edit.Action == "calendar" {
				if v.LayoutType != av.LayoutTypeCalendar || edit.DateKey == nil || edit.Colors != nil {
					return fail("select a calendar view and supply dateKey")
				}
				key := *edit.DateKey
				if key != "" {
					columns, _ := viewColumns(v)
					if fields[key] == nil || !av.CalendarDateType(fields[key].Key.Type) || !slices.Contains(columns, key) {
						return fail("calendar requires a date field from this view")
					}
				}
				previous := ""
				if v.Calendar != nil {
					previous = v.Calendar.DateKeyID
				}
				if previous == key {
					return fail("calendar date field has not changed")
				}
				config, _ := view["calendar"].(map[string]any)
				if config == nil {
					config = map[string]any{}
					view["calendar"] = config
				}
				config["dateKeyID"] = key
				if db.Spec < av.PresentationSpec {
					root["spec"] = av.PresentationSpec
				}
				delta = DatabaseDelta{KeyID: v.ID, Before: map[string]any{"dateKey": previous}, After: map[string]any{"dateKey": key}}
				continue
			}
			if edit.Action == "view_query" || edit.Action == "view_columns" {
				var err error
				if edit.Action == "view_columns" {
					delta, err = prepareViewColumns(primary.Key.ID, fields, v, view, edit)
				} else {
					delta, err = prepareViewQuery(db, v, view, edit)
				}
				if err != nil {
					return nil, nil, "", err
				}
				continue
			}
			rules := *edit.Colors
			if err := av.ValidateConditionalColors(db, rules); err != nil {
				return nil, nil, "", err
			}
			before := view["conditionalColors"]
			after, err := av.MergeViewRules(before, rules)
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

func viewColumns(v *av.View) ([]string, []string) {
	columns, hidden := []string{}, []string{}
	add := func(f *av.BaseField) {
		if f != nil {
			columns = append(columns, f.ID)
			if f.Hidden {
				hidden = append(hidden, f.ID)
			}
		}
	}
	switch v.LayoutType {
	case av.LayoutTypeTable, av.LayoutTypeCalendar:
		if v.Table != nil {
			for _, f := range v.Table.Columns {
				if f != nil {
					add(f.BaseField)
				}
			}
		}
	case av.LayoutTypeGallery:
		if v.Gallery != nil {
			for _, f := range v.Gallery.CardFields {
				if f != nil {
					add(f.BaseField)
				}
			}
		}
	case av.LayoutTypeKanban:
		if v.Kanban != nil {
			for _, f := range v.Kanban.Fields {
				if f != nil {
					add(f.BaseField)
				}
			}
		}
	}
	return columns, hidden
}

func prepareViewColumns(primary string, fields map[string]*av.KeyValues, v *av.View, view map[string]any, edit DatabaseFieldEdit) (DatabaseDelta, error) {
	if edit.Colors != nil || edit.Columns == nil && edit.Hidden == nil {
		return DatabaseDelta{}, errors.New("supply column order, hidden fields or both")
	}
	layout, key := string(v.LayoutType), "fields"
	if v.LayoutType == av.LayoutTypeTable || v.LayoutType == av.LayoutTypeCalendar {
		layout, key = "table", "columns"
	}
	body, _ := view[layout].(map[string]any)
	raw, _ := body[key].([]any)
	current, hidden := viewColumns(v)
	order, hide := current, hidden
	if edit.Columns != nil {
		order = *edit.Columns
	}
	if edit.Hidden != nil {
		hide = *edit.Hidden
	}
	if len(current) == 0 || len(raw) != len(current) || len(order) != len(current) {
		return DatabaseDelta{}, errors.New("supply all saved view columns exactly once")
	}
	// Move the original column objects, including widths, calculations and
	// extensions unknown to this inkwell. Never rebuild columns from keys.
	byID := make(map[string]map[string]any, len(raw))
	for i, id := range current {
		col, _ := raw[i].(map[string]any)
		if fields[id] == nil || col["id"] != id || byID[id] != nil {
			return DatabaseDelta{}, errors.New("invalid saved view columns")
		}
		byID[id] = col
	}
	mask := make(map[string]bool, len(hide))
	for _, id := range hide {
		if byID[id] == nil || mask[id] {
			return DatabaseDelta{}, errors.New("unknown or duplicate hidden field")
		}
		mask[id] = true
	}
	next := make([]any, 0, len(order))
	nextHidden := []string{}
	for _, id := range order {
		col := byID[id]
		if col == nil {
			return DatabaseDelta{}, errors.New("unknown or duplicate view column")
		}
		delete(byID, id)
		if mask[id] {
			nextHidden = append(nextHidden, id)
		}
		wasHidden, _ := col["hidden"].(bool)
		if wasHidden != mask[id] {
			if mask[id] && id == primary {
				return DatabaseDelta{}, errors.New("keep the record title visible")
			}
			col["hidden"] = mask[id]
		}
		next = append(next, col)
	}
	if slices.Equal(current, order) && slices.Equal(hidden, nextHidden) {
		return DatabaseDelta{}, errors.New("view columns have not changed")
	}
	body[key] = next
	return DatabaseDelta{KeyID: v.ID, Before: map[string]any{"columns": current, "hidden": hidden}, After: map[string]any{"columns": order, "hidden": nextHidden}}, nil
}

// An empty OR is not a cleared filter: it hides every record.
func viewHasNoFilters(filters []*av.ViewFilter) bool {
	return len(filters) == 0 || len(filters) == 1 && filters[0] != nil && filters[0].Combination == av.FilterCombinationAnd && len(filters[0].Filters) == 0
}

func prepareViewQuery(db *av.AttributeView, v *av.View, view map[string]any, edit DatabaseFieldEdit) (DatabaseDelta, error) {
	if edit.Colors != nil || edit.Filters == nil && edit.Sorts == nil {
		return DatabaseDelta{}, errors.New("supply filters, sorts or both for one view")
	}
	before, after := map[string]any{}, map[string]any{}
	if edit.Filters != nil {
		filters := *edit.Filters
		// Match the native editor's single root group, including an empty
		// conjunction when the caller explicitly clears all filters.
		if len(filters) != 1 || !filters[0].IsGroup() {
			filters = []*av.ViewFilter{{Combination: av.FilterCombinationAnd, Filters: filters}}
		}
		if len(*edit.Filters) > 0 {
			if err := av.ValidateScalarFilter(db, filters[0]); err != nil {
				return DatabaseDelta{}, err
			}
			if err := validateViewComparison(filters[0]); err != nil {
				return DatabaseDelta{}, err
			}
		}
		if !reflect.DeepEqual(v.Filters, filters) && !(len(*edit.Filters) == 0 && viewHasNoFilters(v.Filters)) {
			next, err := av.MergeViewRules(view["filters"], filters)
			if err != nil {
				return DatabaseDelta{}, err
			}
			before["filters"], after["filters"] = view["filters"], next
			view["filters"] = next
		}
	}
	if edit.Sorts != nil {
		sorts := *edit.Sorts
		seen := map[string]bool{}
		for _, s := range sorts {
			if s == nil || s.Column == "" || seen[s.Column] || s.Order != av.SortOrderAsc && s.Order != av.SortOrderDesc {
				return DatabaseDelta{}, errors.New("use distinct sort fields and ASC or DESC")
			}
			if _, err := db.GetKey(s.Column); err != nil {
				return DatabaseDelta{}, err
			}
			seen[s.Column] = true
		}
		if !slices.EqualFunc(v.Sorts, sorts, func(a, b *av.ViewSort) bool { return a != nil && *a == *b }) {
			next, err := av.MergeViewRules(view["sorts"], sorts)
			if err != nil {
				return DatabaseDelta{}, err
			}
			before["sorts"], after["sorts"] = view["sorts"], next
			view["sorts"] = next
		}
	}
	if len(after) == 0 {
		return DatabaseDelta{}, errors.New("view filters and sorts have not changed")
	}
	return DatabaseDelta{KeyID: v.ID, Before: before, After: after}, nil
}

// The renderer tolerates unfinished conditions while a user types. Do not
// commit those placeholders as if they were working comparisons.
func validateViewComparison(f *av.ViewFilter) error {
	if f.IsGroup() {
		if f.Column != "" || f.Operator != "" || f.Value != nil {
			return errors.New("choose a filter group or a condition, not both")
		}
		for _, child := range f.Filters {
			if err := validateViewComparison(child); err != nil {
				return err
			}
		}
		return nil
	}
	op := f.Operator
	date := f.Value.Type == av.KeyTypeDate || f.Value.Type == av.KeyTypeCreated || f.Value.Type == av.KeyTypeUpdated
	if f.RelativeDate2 != nil && (f.RelativeDate == nil || op != av.FilterOperatorIsBetween) {
		return errors.New("second relative date requires a range")
	}
	for _, d := range []*av.RelativeDate{f.RelativeDate, f.RelativeDate2} {
		if d != nil && (!date || d.Count < 0 || d.Unit < av.RelativeDateUnitDay || d.Unit > av.RelativeDateUnitYear || d.Direction < av.RelativeDateDirectionBefore || d.Direction > av.RelativeDateDirectionAfter) {
			return errors.New("invalid relative date filter")
		}
	}
	if op == av.FilterOperatorIsEmpty || op == av.FilterOperatorIsNotEmpty {
		return nil
	}
	if f.Value.Type == av.KeyTypeCheckbox && (op == av.FilterOperatorIsTrue || op == av.FilterOperatorIsFalse) {
		return nil
	}
	if !f.IsValid() {
		return errors.New("filter comparison requires a value")
	}
	if op == av.FilterOperatorIsEqual || op == av.FilterOperatorIsNotEqual {
		return nil
	}
	switch f.Value.Type {
	case av.KeyTypeNumber, av.KeyTypeDate, av.KeyTypeCreated, av.KeyTypeUpdated:
		switch op {
		case av.FilterOperatorIsGreater, av.FilterOperatorIsGreaterOrEqual, av.FilterOperatorIsLess, av.FilterOperatorIsLessOrEqual:
			return nil
		case av.FilterOperatorIsBetween:
			if date {
				if f.RelativeDate != nil {
					return nil
				}
				v := f.Value
				if v.Type == av.KeyTypeDate && v.Date.Content != 0 && v.Date.Content2 != 0 ||
					v.Type == av.KeyTypeCreated && v.Created.Content != 0 && v.Created.Content2 != 0 ||
					v.Type == av.KeyTypeUpdated && v.Updated.Content != 0 && v.Updated.Content2 != 0 {
					return nil
				}
				return errors.New("date range requires both endpoints")
			}
		}
	case av.KeyTypeBlock, av.KeyTypeText, av.KeyTypeURL, av.KeyTypeEmail, av.KeyTypePhone:
		if op == av.FilterOperatorStartsWith || op == av.FilterOperatorEndsWith {
			return nil
		}
		fallthrough
	case av.KeyTypeSelect, av.KeyTypeMSelect:
		if op == av.FilterOperatorContains || op == av.FilterOperatorDoesNotContain {
			return nil
		}
	}
	return errors.New("unsupported comparison for this field")
}
