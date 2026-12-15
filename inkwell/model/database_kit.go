// Scribli - Refactor your thinking
// SPDX-License-Identifier: AGPL-3.0-or-later

package model

import (
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	goast "go/ast"
	"go/parser"
	"go/token"
	"io"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode"

	"github.com/icha-senpai/note/inkwell/av"
	"github.com/icha-senpai/note/inkwell/util"
	"github.com/icha-senpai/note/third_party/forks/lute/ast"
)

// The portable format intentionally has no records, paths, block references,
// credentials, execution receipts or captured data.
type WorkspaceKit struct {
	Version   int           `json:"version"`
	Name      string        `json:"name"`
	Databases []KitDatabase `json:"databases"`
}

type KitDatabase struct {
	ID      string            `json:"id"`
	Name    string            `json:"name"`
	Fields  []KitField        `json:"fields"`
	Views   []KitView         `json:"views"`
	Actions []DatabaseAction  `json:"actions,omitempty"`
	Widgets []DashboardWidget `json:"widgets,omitempty"`
	Layout  *RecordLayout     `json:"layout,omitempty"`
	Project *ProjectRequest   `json:"project,omitempty"`
}

type KitField struct {
	Created      *av.Created         `json:"created,omitempty"`
	Updated      *av.Updated         `json:"updated,omitempty"`
	NumberFormat av.NumberFormat     `json:"numberFormat,omitempty"`
	Rollup       *KitRollup          `json:"rollup,omitempty"`
	ID           string              `json:"id"`
	Name         string              `json:"name"`
	Type         av.KeyType          `json:"type"`
	Options      []*av.SelectOption  `json:"options,omitempty"`
	Formula      string              `json:"formula,omitempty"`
	Relation     *av.Relation        `json:"relation,omitempty"`
	Validation   *av.FieldValidation `json:"validation,omitempty"`
}

type KitRollup struct {
	Relation string          `json:"relation"`
	Field    string          `json:"field"`
	Operator av.CalcOperator `json:"operator"`
}

type KitView struct {
	Projection *av.Projection             `json:"projection,omitempty"`
	Filters    []*av.ViewFilter           `json:"filters,omitempty"`
	Colors     []*av.ConditionalColorRule `json:"colors,omitempty"`
	Name       string                     `json:"name"`
	Type       av.LayoutType              `json:"type"`
	Date       string                     `json:"date,omitempty"`
	Group      *av.ViewGroup              `json:"group,omitempty"`
	Sorts      []*av.ViewSort             `json:"sorts,omitempty"`
	Columns    []string                   `json:"columns,omitempty"`
	Hidden     []string                   `json:"hidden,omitempty"`
}

type KitRequest struct {
	RollbackImport string       `json:"rollbackImport,omitempty"`
	ImportHistory  bool         `json:"importHistory,omitempty"`
	Import         *TableImport `json:"import,omitempty"`
	ParentID       string       `json:"parentID,omitempty"`
	NewDocument    string       `json:"newDocument,omitempty"`
	Definition     string       `json:"definition,omitempty"`
	Databases      []string     `json:"databases,omitempty"`
	Starter        string       `json:"starter,omitempty"`
}

type KitResult struct {
	RolledBackGroups []string        `json:"rolledBackGroups,omitempty"`
	History          []ImportReceipt `json:"history,omitempty"`
	Import           *ImportSummary  `json:"import,omitempty"`
	ParentID         string          `json:"parentID,omitempty"`
	ParentPath       string          `json:"parentPath,omitempty"`
	Document         string          `json:"document,omitempty"`
	Definition       string          `json:"definition,omitempty"`
	Name             string          `json:"name"`
	Impact           []KitImpact     `json:"impact"`
	Warnings         []string        `json:"warnings,omitempty"`
	Plan             string          `json:"plan,omitempty"`
	Applied          bool            `json:"applied"`
}

type KitImpact struct {
	Create   bool   `json:"create,omitempty"`
	Name     string `json:"name"`
	Database string `json:"database"`
	Fields   int    `json:"fields"`
	Views    int    `json:"views"`
	Widgets  int    `json:"widgets"`
	Actions  int    `json:"actions"`
	Records  int    `json:"records"`
}

func kitStarter(name string) (WorkspaceKit, error) {
	switch name {
	case "projects":
		return WorkspaceKit{Version: 1, Name: "Project desk", Databases: []KitDatabase{
			{ID: "projects", Name: "Projects", Fields: []KitField{
				{ID: "owner", Name: "Project lead", Type: av.KeyTypeText},
				{ID: "work", Name: "Work items", Type: av.KeyTypeRelation, Relation: &av.Relation{AvID: "tasks", IsTwoWay: true, BackKeyID: "project"}},
				{ID: "total", Name: "Planned hours", Type: av.KeyTypeRollup, Rollup: &KitRollup{Relation: "work", Field: "hours", Operator: av.CalcOperatorSum}},
			}, Views: []KitView{{Name: "Project cards", Type: av.LayoutTypeGallery}}},
			{ID: "tasks", Name: "Tasks", Fields: []KitField{
				{ID: "project", Name: "Project", Type: av.KeyTypeRelation, Relation: &av.Relation{AvID: "projects", IsTwoWay: true, BackKeyID: "work"}},
				{ID: "dates", Name: "Delivery dates", Type: av.KeyTypeDate},
				{ID: "assignee", Name: "Assignee", Type: av.KeyTypeText},
				{ID: "done", Name: "Completed", Type: av.KeyTypeCheckbox},
				{ID: "hours", Name: "Hours", Type: av.KeyTypeNumber},
				{ID: "days", Name: "Work days", Type: av.KeyTypeNumber, Formula: `field("hours") / 8`},
			}, Views: []KitView{{Name: "Delivery", Type: av.LayoutTypeTable, Colors: []*av.ConditionalColorRule{
				{Enabled: true, Color: "#d6f0dc", Filter: &av.ViewFilter{Column: "done", Operator: av.FilterOperatorIsTrue, Value: &av.Value{Type: av.KeyTypeCheckbox, Checkbox: &av.ValueCheckbox{Checked: true}}}},
			}}, {Name: "Calendar", Type: av.LayoutTypeCalendar, Date: "dates"}, {Name: "By assignee", Type: av.LayoutTypeKanban, Group: &av.ViewGroup{Field: "assignee"}}},
				Project: &ProjectRequest{Schedule: "dates", Owner: "assignee", Completed: "done", Hours: "hours"},
				Widgets: []DashboardWidget{{Name: "Days by assignee", Style: "bars", Metric: "sum", Report: &ReportRequest{Row: "assignee", Measure: "days"}}},
				Actions: []DatabaseAction{{Name: "Complete task", Trigger: "button", Field: "done", Value: true}}},
		}}, nil
	case "reading":
		return WorkspaceKit{Version: 1, Name: "Reading desk", Databases: []KitDatabase{
			{ID: "books", Name: "Reading list", Fields: []KitField{
				{ID: "author", Name: "Author", Type: av.KeyTypeText}, {ID: "read", Name: "Finished", Type: av.KeyTypeCheckbox},
				{ID: "rating", Name: "Rating", Type: av.KeyTypeNumber},
			}, Views: []KitView{{Name: "Bookshelf", Type: av.LayoutTypeGallery}, {Name: "Reading queue", Type: av.LayoutTypeTable}},
				Actions: []DatabaseAction{{Name: "Finish reading", Trigger: "button", Field: "read", Value: true}},
				Widgets: []DashboardWidget{{Name: "Reading progress", Style: "bars", Metric: "count", Report: &ReportRequest{Row: "read"}}}},
		}}, nil
	}
	return WorkspaceKit{}, errors.New("unknown starter kit")
}

// Rewrite only field() arguments, never identical strings used as data.
func kitFormula(source string, ids map[string]string) (string, error) {
	if source == "" {
		return "", nil
	}
	if len(source) > 2048 {
		return "", errors.New("kit formula too long")
	}
	expr, err := parser.ParseExpr(source)
	if err != nil {
		return "", err
	}
	var edits []struct {
		start, end int
		text       string
	}
	goast.Inspect(expr, func(n goast.Node) bool {
		call, ok := n.(*goast.CallExpr)
		if !ok {
			return true
		}
		fn, ok := call.Fun.(*goast.Ident)
		if !ok || fn.Name != "field" || len(call.Args) != 1 {
			return true
		}
		lit, ok := call.Args[0].(*goast.BasicLit)
		if !ok || lit.Kind != token.STRING {
			return true
		}
		id, _ := strconv.Unquote(lit.Value)
		if ids[id] == "" {
			err = errors.New("unmapped formula field")
			return false
		}
		edits = append(edits, struct {
			start, end int
			text       string
		}{int(lit.Pos()) - 1, int(lit.End()) - 1, strconv.Quote(ids[id])})
		return true
	})
	for i := len(edits) - 1; i >= 0; i-- {
		e := edits[i]
		source = source[:e.start] + e.text + source[e.end:]
	}
	return source, err
}

func mapKitFilters(v *KitView, ref func(string) string) error {
	var walk func(*av.ViewFilter) error
	walk = func(f *av.ViewFilter) error {
		if f == nil {
			return errors.New("missing kit filter")
		}
		if f.IsGroup() {
			if f.Combination != av.FilterCombinationAnd && f.Combination != av.FilterCombinationOr {
				return errors.New("unsupported filter group")
			}
			f.Column, f.Value = "", nil
			for _, child := range f.Filters {
				if err := walk(child); err != nil {
					return err
				}
			}
			return nil
		}
		f.Column = ref(f.Column)
		if f.Column == "" || f.Value == nil {
			return errors.New("unmapped kit filter")
		}
		val := f.Value
		f.Value = &av.Value{Type: val.Type, Text: val.Text, Number: val.Number, Checkbox: val.Checkbox, Date: val.Date, MSelect: val.MSelect, URL: val.URL, Email: val.Email, Phone: val.Phone}
		// Only the comparison belongs to the definition, not a cell's timestamps.
		if val.Type == av.KeyTypeCreated {
			f.Value.Created = val.Created
		} else if val.Type == av.KeyTypeUpdated {
			f.Value.Updated = val.Updated
		}
		if val.Block != nil {
			f.Value.Block = &av.ValueBlock{Content: val.Block.Content}
		}
		if val.Relation != nil || val.Rollup != nil || len(val.MAsset) > 0 {
			return errors.New("record-specific filters are not portable")
		}
		for _, option := range val.MSelect {
			if option == nil {
				return errors.New("invalid filter option")
			}
		}
		return nil
	}
	if err := av.ValidateFilterDepth(v.Filters); err != nil {
		return err
	}
	for _, f := range v.Filters {
		if err := walk(f); err != nil {
			return err
		}
	}
	for _, c := range v.Colors {
		if c == nil {
			return errors.New("missing kit color rule")
		}
		if err := av.ValidateFilterDepth([]*av.ViewFilter{c.Filter}); err != nil {
			return err
		}
		if err := walk(c.Filter); err != nil {
			return err
		}
	}
	return nil
}

func kitView(v KitView, ids map[string]string, keys map[string]*av.Key, order []string) (*av.View, error) {
	view := &av.View{ID: ast.NewNodeID(), Name: v.Name, LayoutType: v.Type, PageSize: av.ViewDefaultPageSize, Filters: []*av.ViewFilter{{Combination: av.FilterCombinationAnd}}}
	if err := mapKitFilters(&v, func(key string) string { return ids[key] }); err != nil {
		return nil, err
	}
	if len(v.Filters) > 0 {
		view.Filters = v.Filters
	}
	for _, c := range v.Colors {
		c.ID = ast.NewNodeID()
	}
	view.ConditionalColors = v.Colors
	if av.IsProjection(v.Type) {
		p := av.Projection{Kind: v.Type}
		if v.Projection != nil {
			p = *v.Projection
		}
		if p.Kind != v.Type || !p.Remap(func(key string) string { return ids[key] }) {
			return nil, errors.New("unmapped kit projection")
		}
		view.Projection = &p
		view.LayoutType = av.LayoutTypeTable
		v.Type = av.LayoutTypeTable
	} else if v.Projection != nil {
		return nil, av.ErrWrongLayoutType
	}
	switch v.Type {
	case av.LayoutTypeGallery:
		view.Gallery = av.NewLayoutGallery()
	case av.LayoutTypeKanban:
		view.Kanban = av.NewLayoutKanban()
	case av.LayoutTypeTable, av.LayoutTypeCalendar:
		view.Table = av.NewLayoutTable()
		if v.Type == av.LayoutTypeCalendar {
			if v.Date != "" && (keys[v.Date] == nil || !av.CalendarDateType(keys[v.Date].Type) || ids[v.Date] == "") {
				return nil, errors.New("unmapped calendar date")
			}
			view.Calendar = &av.CalendarConfig{DateKeyID: ids[v.Date]}
		}
	default:
		return nil, errors.New("unsupported kit view")
	}
	if v.Group != nil && v.Group.Field != "" {
		g := *v.Group
		g.Field = ids[g.Field]
		if g.Field == "" || g.Method != av.GroupMethodValue {
			return nil, errors.New("unsupported grouping; use a mapped value group")
		}
		view.Group = &g
	}
	for _, sort := range v.Sorts {
		if sort == nil || ids[sort.Column] == "" || sort.Order != av.SortOrderAsc && sort.Order != av.SortOrderDesc {
			return nil, errors.New("invalid kit sort")
		}
		view.Sorts = append(view.Sorts, &av.ViewSort{Column: ids[sort.Column], Order: sort.Order})
	}
	seen := map[string]bool{}
	for _, ref := range append(slices.Clone(v.Columns), order...) {
		if seen[ref] {
			continue
		}
		seen[ref] = true
		if ids[ref] == "" {
			return nil, errors.New("unknown kit column")
		}
		base := &av.BaseField{ID: ids[ref], Hidden: ref != "primary" && slices.Contains(v.Hidden, ref)}
		switch v.Type {
		case av.LayoutTypeGallery:
			view.Gallery.CardFields = append(view.Gallery.CardFields, &av.ViewGalleryCardField{BaseField: base})
		case av.LayoutTypeKanban:
			view.Kanban.Fields = append(view.Kanban.Fields, &av.ViewKanbanField{BaseField: base})
		default:
			view.Table.Columns = append(view.Table.Columns, &av.ViewTableColumn{BaseField: base})
		}
	}
	return view, nil
}

type kitTarget struct {
	id      string
	db      *av.AttributeView
	raw     []byte
	ids     map[string]string
	primary string
	rows    int
}

func newKitTarget(name string) (*kitTarget, error) {
	id, primary := ast.NewNodeID(), ast.NewNodeID()
	db := &av.AttributeView{ID: id, Spec: 5, Name: name, KeyValues: []*av.KeyValues{{Key: av.NewKey(primary, av.GetAttributeViewI18n("key"), "", av.KeyTypeBlock)}}}
	raw, err := json.Marshal(db)
	if err != nil {
		return nil, err
	}
	return &kitTarget{id: id, primary: primary, db: db, raw: raw, ids: map[string]string{"primary": primary}}, nil
}

func (s *knowledgeState) kitTarget(box, id string) (*kitTarget, error) {
	o, err := s.identity(box, "database:"+id)
	if err != nil || o.Unavailable || o.Kind != "database" {
		return nil, errors.New("select a database referenced in this notebook")
	}
	scope := ""
	if IsEncryptedBox(box) {
		scope = box
	}
	raw, err := av.ReadAttributeViewDataInBoxLocked(id, scope)
	if err != nil {
		return nil, err
	}
	db, err := av.DecodeDatabaseForInspection(raw, id)
	if err != nil {
		return nil, err
	}
	t := &kitTarget{id: id, raw: raw, db: db, ids: map[string]string{}}
	for _, col := range db.KeyValues {
		if col == nil || col.Key == nil {
			return nil, errors.New("invalid kit target schema")
		}
		if col.Key.Type == av.KeyTypeBlock {
			t.primary = col.Key.ID
			t.rows = len(col.Values)
		}
	}
	if t.primary == "" {
		return nil, errors.New("missing primary field")
	}
	t.ids["primary"] = t.primary
	return t, nil
}

func (t *kitTarget) extend(spec KitDatabase, targets map[string]*kitTarget) ([]byte, []*av.Key, error) {
	var root map[string]json.RawMessage
	if err := json.Unmarshal(t.raw, &root); err != nil {
		return nil, nil, err
	}
	keys := map[string]*av.Key{}
	fields := []*av.Key{}
	order := []string{"primary"}
	names := map[string]bool{}
	for _, col := range t.db.KeyValues {
		names[strings.ToLower(col.Key.Name)] = true
	}
	for _, f := range spec.Fields {
		if strings.TrimSpace(f.Name) == "" || len(f.Name) > 160 || names[strings.ToLower(f.Name)] {
			return nil, nil, fmt.Errorf("invalid or conflicting field name: %s", f.Name)
		}
		names[strings.ToLower(f.Name)] = true
		key := av.NewKey(t.ids[f.ID], f.Name, "", f.Type)
		if f.Created != nil && f.Type != av.KeyTypeCreated || f.Updated != nil && f.Type != av.KeyTypeUpdated {
			return nil, nil, errors.New("timestamp settings do not match kit field type")
		}
		if f.NumberFormat != "" {
			if key.Type != av.KeyTypeNumber || !slices.Contains(databaseNumberFormats, f.NumberFormat) {
				return nil, nil, errors.New("unsupported kit number format")
			}
			key.NumberFormat = f.NumberFormat
		}
		key.Validation = f.Validation
		if f.Type == av.KeyTypeCreated || f.Type == av.KeyTypeUpdated {
			if f.Formula != "" || f.Validation != nil || f.Relation != nil || f.Rollup != nil || len(f.Options) != 0 {
				return nil, nil, errors.New("timestamp fields are generated from destination records")
			}
			key.Created, key.Updated = f.Created, f.Updated
		} else if f.Type == av.KeyTypeRelation {
			if f.Relation == nil || targets[f.Relation.AvID] == nil {
				return nil, nil, errors.New("include every related database in the kit")
			}
			target := targets[f.Relation.AvID]
			key.Relation = &av.Relation{AvID: target.id, IsTwoWay: f.Relation.IsTwoWay}
			if key.Relation.IsTwoWay {
				key.Relation.BackKeyID = target.ids[f.Relation.BackKeyID]
				if key.Relation.BackKeyID == "" {
					return nil, nil, errors.New("missing reciprocal field")
				}
			}
		} else if f.Type == av.KeyTypeRollup {
			if f.Rollup == nil {
				return nil, nil, errors.New("missing kit rollup")
			}
			r := f.Rollup
			idx := slices.IndexFunc(spec.Fields, func(k KitField) bool { return k.ID == r.Relation && k.Type == av.KeyTypeRelation })
			if idx < 0 || spec.Fields[idx].Relation == nil {
				return nil, nil, errors.New("missing rollup relation")
			}
			target := targets[spec.Fields[idx].Relation.AvID]
			if target == nil || target.ids[r.Field] == "" {
				return nil, nil, errors.New("missing related rollup field")
			}
			key.Rollup = &av.Rollup{RelationKeyID: t.ids[r.Relation], KeyID: target.ids[r.Field], Calc: &av.RollupCalc{Operator: r.Operator}}
		} else if !recordScalar(key) {
			return nil, nil, errors.New("unsupported kit field type")
		}
		if f.Type == av.KeyTypeSelect || f.Type == av.KeyTypeMSelect {
			for _, option := range f.Options {
				if option == nil || option.Name == "" || len(option.Name) > 160 || key.GetOption(option.Name) != nil {
					return nil, nil, errors.New("invalid kit option")
				}
				key.Options = append(key.Options, option)
			}
		}
		formula, err := kitFormula(f.Formula, t.ids)
		if err != nil {
			return nil, nil, err
		}
		key.Formula = formula
		keys[f.ID] = key
		fields = append(fields, key)
		order = append(order, f.ID)
	}
	appendRaw := func(name string, items []any) error {
		var values []json.RawMessage
		if err := json.Unmarshal(root[name], &values); err != nil {
			return err
		}
		for _, item := range items {
			b, err := json.Marshal(item)
			if err != nil {
				return err
			}
			values = append(values, b)
		}
		b, err := json.Marshal(values)
		root[name] = b
		return err
	}
	var columns, views []any
	for _, key := range fields {
		columns = append(columns, &av.KeyValues{Key: key})
	}
	for _, v := range spec.Views {
		if strings.TrimSpace(v.Name) == "" || len(v.Name) > 160 {
			return nil, nil, errors.New("invalid view name")
		}
		view, err := kitView(v, t.ids, keys, order)
		if err != nil {
			return nil, nil, err
		}
		views = append(views, view)
	}
	if err := appendRaw("keyValues", columns); err != nil {
		return nil, nil, err
	}
	if err := appendRaw("views", views); err != nil {
		return nil, nil, err
	}
	if len(t.db.Views) == 0 && len(views) > 0 {
		root["viewID"], _ = json.Marshal(views[0].(*av.View).ID)
	}
	if len(t.db.KeyIDs) > 0 {
		var added []any
		for _, k := range fields {
			added = append(added, k.ID)
		}
		if err := appendRaw("keyIDs", added); err != nil {
			return nil, nil, err
		}
	}
	data, err := json.Marshal(root)
	if err != nil {
		return nil, nil, err
	}
	db, err := av.DecodeDatabaseForInspection(data, t.id)
	if err != nil {
		return nil, nil, err
	}
	if _, err = compileDatabaseFormulas(db); err != nil {
		return nil, nil, err
	}
	if err = db.ValidateFields(); err != nil {
		return nil, nil, err
	}
	if db.Spec < 5 {
		return nil, nil, errors.New("upgrade legacy database before installing a kit")
	}
	// Apply the same storage compatibility barrier as an embedded save
	// without re-encoding existing rows or dropping unknown extensions.
	av.UpgradeSpec(db)
	if db.Spec != t.db.Spec {
		root["spec"], _ = json.Marshal(db.Spec)
		data, err = json.Marshal(root)
		if err != nil {
			return nil, nil, err
		}
	}
	for _, v := range db.Views[len(t.db.Views):] {
		if v.Projection != nil {
			if err = validateProjection(db, v, v.Projection); err != nil {
				return nil, nil, err
			}
		}
		if err = av.ValidateConditionalColors(db, v.ConditionalColors); err != nil {
			return nil, nil, err
		}
		for _, filter := range v.Filters {
			if filter.IsGroup() && len(filter.Filters) == 0 {
				continue
			}
			if err = av.ValidateScalarFilter(db, filter); err != nil {
				return nil, nil, err
			}
		}
	}
	t.db = db
	return data, fields, nil
}

func (s *knowledgeState) exportKit(box string, ids []string, out *KitResult) (WorkspaceKit, error) {
	kit := WorkspaceKit{Version: 1, Name: "Workspace"}
	seen := map[string]bool{}
	if len(ids) == 0 || len(ids) > 12 {
		return kit, errors.New("select 1 to 12 databases")
	}
	for _, id := range ids {
		if seen[id] {
			return kit, errors.New("duplicate database")
		}
		seen[id] = true
		t, err := s.kitTarget(box, id)
		if err != nil {
			return kit, err
		}
		obj := "database:" + id
		d := KitDatabase{ID: id, Name: t.db.Name, Layout: s.recordLayouts[obj], Project: s.projects[obj]}
		if d.Name == "" {
			d.Name = id
		}
		if d.Project != nil && d.Project.Baseline != "" {
			p := *d.Project
			p.Baseline = ""
			d.Project = &p
			out.Warnings = append(out.Warnings, d.Name+": baseline capture omitted")
		}
		for _, col := range t.db.KeyValues {
			k := col.Key
			if k.Type == av.KeyTypeBlock {
				continue
			}
			if !recordScalar(k) && k.Type != av.KeyTypeRelation && k.Type != av.KeyTypeRollup && k.Type != av.KeyTypeCreated && k.Type != av.KeyTypeUpdated {
				return kit, fmt.Errorf("unsupported kit field: %s (%s)", k.Name, k.Type)
			}
			if k.Relation != nil && !slices.Contains(ids, k.Relation.AvID) {
				return kit, fmt.Errorf("include the database linked by %s", k.Name)
			}
			f := KitField{ID: k.ID, Name: k.Name, Type: k.Type, Options: k.Options, Formula: k.Formula, Relation: k.Relation, Validation: k.Validation}
			if k.Type == av.KeyTypeCreated {
				f.Created = k.Created
			} else if k.Type == av.KeyTypeUpdated {
				f.Updated = k.Updated
			}
			if k.Type == av.KeyTypeNumber {
				f.NumberFormat = k.NumberFormat
			}
			if k.Type == av.KeyTypeRollup {
				r := k.Rollup
				if r == nil || r.Calc == nil {
					return kit, errors.New("incomplete rollup definition")
				}
				rel, err := t.db.GetKeyValues(r.RelationKeyID)
				if err != nil || rel.Key.Relation == nil || !slices.Contains(ids, rel.Key.Relation.AvID) {
					return kit, errors.New("include rollup destination")
				}
				target, err := s.kitTarget(box, rel.Key.Relation.AvID)
				if err != nil {
					return kit, err
				}
				key := r.KeyID
				if key == target.primary {
					key = "primary"
				}
				f.Rollup = &KitRollup{Relation: r.RelationKeyID, Field: key, Operator: r.Calc.Operator}
			}
			d.Fields = append(d.Fields, f)
		}
		ref := func(key string) string {
			if key == t.primary {
				return "primary"
			}
			return key
		}
		for _, v := range t.db.Views {
			if v == nil {
				return kit, errors.New("invalid view")
			}
			view := KitView{Name: v.Name, Type: v.Layout()}
			if v.Projection != nil {
				p := *v.Projection
				p.Remap(ref)
				view.Projection = &p
			}
			if v.Calendar != nil {
				view.Date = v.Calendar.DateKeyID
			}
			if v.Group != nil {
				g := *v.Group
				g.Field = ref(g.Field)
				view.Group = &g
			}
			for _, sort := range v.Sorts {
				if sort != nil {
					view.Sorts = append(view.Sorts, &av.ViewSort{Column: ref(sort.Column), Order: sort.Order})
				}
			}
			view.Columns, view.Hidden = viewColumns(v)
			for i, id := range view.Columns {
				view.Columns[i] = ref(id)
			}
			for i, id := range view.Hidden {
				view.Hidden[i] = ref(id)
			}
			view.Filters, view.Colors = v.Filters, v.ConditionalColors
			if err := mapKitFilters(&view, ref); err != nil {
				return kit, err
			}
			d.Views = append(d.Views, view)
		}
		for _, a := range s.databaseActions[obj] {
			if a.Trigger == "schedule" {
				a.Disabled = true
			}
			d.Actions = append(d.Actions, a)
		}
		slices.SortFunc(d.Actions, func(a, b DatabaseAction) int { return strings.Compare(a.ID, b.ID) })
		for _, w := range s.workspace.Widgets {
			if w.Object != obj || w.Report == nil {
				continue
			}
			if w.Report.Capture != "" || w.Compare != nil && w.Compare.Capture != "" {
				out.Warnings = append(out.Warnings, w.Name+": captured widget omitted")
				continue
			}
			d.Widgets = append(d.Widgets, w)
		}
		kit.Databases = append(kit.Databases, d)
	}
	return kit, nil
}

func (s *knowledgeState) kitMetadata(spec KitDatabase, t *kitTarget, fields []*av.Key, workspace *NotebookWorkspace, events *[]KnowledgeEvent, box, source string) error {
	obj := "database:" + t.id
	add := func(event KnowledgeEvent) {
		if event.Object == "" {
			event.Object = obj
		}
		event.Time, event.Source, event.Revision = time.Now().UTC(), source, rand.Text()
		*events = append(*events, event)
	}
	remap := func(refs ...*string) error {
		for _, ref := range refs {
			if *ref == "" {
				continue
			}
			mapped := t.ids[*ref]
			if mapped == "" {
				return fmt.Errorf("unmapped kit field: %s", *ref)
			}
			*ref = mapped
		}
		return nil
	}
	if layout := spec.Layout; layout != nil {
		if s.recordLayouts[obj] != nil {
			return errors.New("target already has a record layout")
		}
		for _, section := range layout.Sections {
			for i := range section.Fields {
				f := &section.Fields[i]
				if err := remap(&f.ID, &f.When); err != nil {
					return err
				}
			}
		}
		if err := layout.validate(fields); err != nil {
			return err
		}
		add(KnowledgeEvent{Action: "save_record_layout", RecordLayout: layout})
	}
	if p := spec.Project; p != nil {
		if s.projects[obj] != nil || p.Baseline != "" || p.Revision != "" || p.Move != "" || p.Advance || p.Cascade || p.Days != 0 {
			return errors.New("expected a new project mapping without edits or history")
		}
		if err := remap(&p.Schedule, &p.Owner, &p.Completed, &p.Milestone, &p.Hours, &p.Predecessors, &p.Repeat); err != nil {
			return err
		}
		if _, _, err := projectColumns(t.db, p); err != nil {
			return err
		}
		add(KnowledgeEvent{Action: "save_project", Project: p})
	}
	names := map[string]bool{}
	for _, a := range s.databaseActions[obj] {
		names[strings.ToLower(a.Name)] = true
	}
	for _, a := range spec.Actions {
		if a.Trigger == "schedule" {
			a.Disabled = true
		}
		if names[strings.ToLower(a.Name)] {
			return errors.New("duplicate action name")
		}
		names[strings.ToLower(a.Name)] = true
		a.ID = ast.NewNodeID()
		if err := remap(&a.Field); err != nil {
			return err
		}
		for i := range a.Filters {
			if err := remap(&a.Filters[i].Field); err != nil {
				return err
			}
		}
		if err := a.validate(fields); err != nil {
			return err
		}
		add(KnowledgeEvent{Action: "save_database_action", DatabaseAction: &a})
	}
	for _, w := range spec.Widgets {
		w.ID, w.Object = ast.NewNodeID(), obj
		if w.Report == nil {
			return errors.New("only live report widgets are portable")
		}
		for _, q := range []*ReportRequest{w.Report, w.Compare} {
			if q == nil {
				continue
			}
			if q.Capture != "" {
				return errors.New("a kit cannot reference a local capture")
			}
			if err := remap(&q.Row, &q.Column, &q.Measure, &q.DateField); err != nil {
				return err
			}
			if err := aggregateReport(t.db, q, &DatabaseReport{}); err != nil {
				return err
			}
		}
		workspace.Widgets = append(workspace.Widgets, w)
	}
	c := &KnowledgeCollection{ID: ast.NewNodeID(), Name: spec.Name, Query: KnowledgeQuery{Kind: "record", DatabaseID: t.id}}
	for _, existing := range s.collections {
		if strings.EqualFold(existing.Name, c.Name) {
			return fmt.Errorf("collection already exists: %s", c.Name)
		}
	}
	add(KnowledgeEvent{Action: "collection", Object: box, Collection: c})
	return nil
}

func (s *knowledgeState) workspaceKit(req KnowledgeRequest, source, path string, j *knowledgeJournal) (*KnowledgeResult, error) {
	q := req.Kit
	if q == nil || req.At != "" {
		return nil, errors.New("provide a current workspace kit request")
	}
	out := &KitResult{}
	var parent *kitParent
	if q.ParentID != "" {
		if q.NewDocument == "" || req.Action == "export_kit" {
			return nil, errors.New("select a parent only when creating a new kit document")
		}
		bt, err := reviewedDocumentParent(req.Notebook, q.ParentID)
		if err != nil {
			return nil, err
		}
		parent = &kitParent{ID: bt.ID, Path: bt.Path, HPath: bt.HPath}
		out.ParentID, out.ParentPath = parent.ID, parent.HPath
	}
	result := &KnowledgeResult{Notebook: req.Notebook, Revision: s.revision, Kit: out}
	if q.RollbackImport != "" {
		return s.rollbackGroup(req, source, path, j, result)
	}
	if q.ImportHistory {
		if req.Action != "preview_kit" || q.Import != nil {
			return nil, errors.New("read import history separately")
		}
		for i := len(j.Events) - 1; i >= 0; i-- {
			if j.Events[i].Action == "rollback_import" {
				out.RolledBackGroups = append(out.RolledBackGroups, j.Events[i].Object)
			}
			if r := j.Events[i].ImportReceipt; r != nil {
				out.History = append(out.History, *r)
			}
		}
		return result, nil
	}
	var kit WorkspaceKit
	var seed *DatabaseTransfer
	var group *importGroup
	var err error
	switch {
	case q.Import != nil:
		if p := q.Import.Stream; p != nil && (!p.valid() || q.Import.AllTables || q.Import.GenerateTitles || len(q.Import.Links) > 0 || p.Part != 1 || !slices.Contains([]string{"csv", "tsv", "pipe", "semicolon"}, q.Import.Format)) {
			return nil, errors.New("start a streamed database with part 1, a title column and no relation mappings")
		}
		if q.Definition != "" || q.Starter != "" || len(q.Databases) > 0 || req.Action == "export_kit" ||
			q.Import.Inspect && req.Action != "preview_kit" || !q.Import.Inspect && q.NewDocument == "" {
			return nil, errors.New("import requires a new document and separate preview")
		}
		out.Import = &ImportSummary{}
		input := *q.Import
		qCopy := *q
		qCopy.Import = &input
		q = &qCopy
		if input.AllTables {
			kit, group, err = input.prepareGroup(q.NewDocument, out.Import)
		} else {
			if len(input.Tables)+len(input.Relations) > 0 {
				return nil, errors.New("select allTables to import related sources")
			}
			kit, seed, err = q.Import.prepare(q.NewDocument, out.Import)
		}
		if err != nil {
			return nil, err
		}
		if q.Import.Inspect {
			return result, nil
		}
		if len(q.Import.Profile) > 160 {
			return nil, errors.New("import profile name too long")
		}
		if !q.Import.AllowDuplicate {
			if out.Import.Duplicates > 0 {
				return nil, fmt.Errorf("review %d duplicate rows before importing", out.Import.Duplicates)
			}
			hash := importDigest(q.Import)
			for _, e := range j.Events {
				if r := e.ImportReceipt; r != nil && r.Digest == hash {
					return nil, fmt.Errorf("already imported as %s; confirm duplicate import", r.Name)
				}
			}
		}
	case req.Action == "export_kit" && q.Starter == "":
		kit, err = s.exportKit(req.Notebook, q.Databases, out)
	case q.Starter != "":
		kit, err = kitStarter(q.Starter)
	default:
		if len(q.Definition) > 2<<20 {
			return nil, errors.New("kit exceeds 2 MiB")
		}
		decoder := json.NewDecoder(strings.NewReader(q.Definition))
		decoder.DisallowUnknownFields()
		if err = decoder.Decode(&kit); err == nil && decoder.Decode(new(any)) != io.EOF {
			return nil, errors.New("unexpected trailing kit data")
		}
	}
	if err != nil {
		return nil, err
	}
	if kit.Version != 1 || len(kit.Databases) == 0 || len(kit.Databases) > 12 {
		return nil, errors.New("expected version 1 and 1 to 12 databases")
	}
	if group != nil {
		used := map[string]bool{}
		for _, c := range s.collections {
			used[strings.ToLower(c.Name)] = true
		}
		for i, d := range kit.Databases {
			name := d.Name
			for n := 2; used[strings.ToLower(name)]; n++ {
				name = fmt.Sprintf("%s (%d)", d.Name, n)
			}
			if name != d.Name {
				out.Warnings = append(out.Warnings, d.Name+" -> "+name)
			}
			kit.Databases[i].Name = name
			used[strings.ToLower(name)] = true
		}
	}
	out.Name = kit.Name
	definition, err := json.Marshal(kit)
	if err != nil || len(definition) > 2<<20 {
		return nil, errors.New("invalid or oversized kit")
	}
	out.Definition = string(definition)
	for _, d := range kit.Databases {
		out.Impact = append(out.Impact, KitImpact{Name: d.Name, Database: d.ID, Fields: len(d.Fields), Views: len(d.Views), Widgets: len(d.Widgets), Actions: len(d.Actions)})
	}
	if req.Action == "export_kit" {
		return result, nil
	}
	fresh := q.NewDocument != ""
	if fresh {
		if len(q.Databases) != 0 || !validKitTitle(q.NewDocument) {
			return nil, errors.New("enter a new kit document title without a path or existing destinations")
		}
	} else if len(q.Databases) != len(kit.Databases) {
		return nil, errors.New("select one destination per kit database")
	}
	targets := map[string]*kitTarget{}
	names := map[string]bool{}
	var revisions []string
	for i, d := range kit.Databases {
		if !fresh && slices.Contains(q.Databases[:i], q.Databases[i]) || d.ID == "" || targets[d.ID] != nil || strings.TrimSpace(d.Name) == "" || names[strings.ToLower(d.Name)] || len(d.Name) > 160 || len(d.Views) == 0 || len(d.Views) > 32 || len(d.Fields) > 128 || len(d.Actions) > 64 || len(d.Widgets) > 12 {
			return nil, errors.New("invalid kit limits, duplicate target or collection name")
		}
		names[strings.ToLower(d.Name)] = true
		var t *kitTarget
		if fresh {
			t, err = newKitTarget(d.Name)
			if err == nil && (seed != nil || group != nil) {
				columns := out.Import.Columns
				if group != nil {
					columns = group.tables[i].columns
				}
				for _, col := range columns {
					if col.Type != "title" {
						continue
					}
					title := strings.TrimSpace(col.Name)
					if title == "" || len(title) > 160 {
						return nil, errors.New("provide a title field name up to 160 bytes")
					}
					t.db.GetBlockKey().Name = title
					t.raw, err = json.Marshal(t.db)
				}
			}
		} else {
			t, err = s.kitTarget(req.Notebook, q.Databases[i])
		}
		if err != nil {
			return nil, err
		}
		existing := map[string]bool{}
		for _, col := range t.db.KeyValues {
			existing[strings.ToLower(col.Key.Name)] = true
		}
		for j, f := range d.Fields {
			if existing[strings.ToLower(f.Name)] {
				d.Fields[j].Name = d.Name + " / " + f.Name
				out.Warnings = append(out.Warnings, f.Name+" -> "+d.Fields[j].Name)
			}
		}
		for _, f := range d.Fields {
			if f.ID == "" || t.ids[f.ID] != "" {
				return nil, errors.New("missing or duplicate kit field ID")
			}
			t.ids[f.ID] = ast.NewNodeID()
		}
		out.Impact[i].Database, out.Impact[i].Records = t.id, t.rows
		if fresh {
			out.Impact[i].Create = true
			if req.Action == "preview_kit" {
				out.Impact[i].Database = ""
			}
			revisions = append(revisions, "")
		} else {
			revisions = append(revisions, resourceHash(t.raw))
		}
		targets[d.ID] = t
	}
	data, _ := json.Marshal([]any{req.Notebook, s.revision, source, q.Databases, revisions, definition})
	var linked []*kitTarget
	if fresh {
		plan := []any{"new-kit-v1", util.WorkspaceEpoch(), req.Notebook, s.revision, source, q.NewDocument, definition}
		if seed != nil || group != nil {
			plan = append(plan, q.Import)
			for i, link := range q.Import.Links {
				key := fmt.Sprintf("target%d", i)
				if link.Database == "" {
					targets[key] = targets["import"]
					linked = append(linked, nil)
					continue
				}
				target, e := s.importLinkTarget(req.Notebook, link)
				if e != nil {
					return nil, e
				}
				targets[key] = target
				linked = append(linked, target)
				plan = append(plan, resourceHash(target.raw))
			}
		}
		if parent != nil {
			plan = append(plan, parent)
		}
		data, _ = json.Marshal(plan)
	}
	out.Plan = resourceHash(data)
	if req.Action == "apply_kit" && (req.Revision != s.revision || req.Plan != out.Plan) {
		return nil, errors.New("kit preview changed; review the current destinations")
	}
	intent := kitIntent{Box: req.Notebook, Revision: s.revision, Parent: parent}
	if fresh {
		intent.Document = ast.NewNodeID()
		intent.Title = q.NewDocument
	}
	workspace := s.workspace
	workspace.Widgets = slices.Clone(workspace.Widgets)
	for i, d := range kit.Databases {
		t := targets[d.ID]
		next, fields, err := t.extend(d, targets)
		if err != nil {
			return nil, err
		}
		var recovery *databaseRecovery
		if group != nil {
			seed = group.tables[i].seed
		}
		if seed != nil {
			recovery = &databaseRecovery{Database: t.id, Original: next, OriginalRevision: resourceHash(next), Import: true}
			for j, key := range seed.Fields {
				if key != "" && key != "title" {
					seed.Fields[j] = t.ids[key]
				}
			}
			recovery.Group = group != nil
			if part := q.Import.Stream; part != nil {
				seed.Stream = part
				seed.AllowDuplicate = q.Import.AllowDuplicate
				recovery.Progress = &streamProgress{Job: part.Job, Total: part.Total}
				if err = recovery.Progress.advance(seed); err != nil {
					return nil, err
				}
			}
			if group == nil || len(group.tables[i].rows) > 0 {
				next, recovery.Changes, err = prepareTransfer(next, t.db, seed, true)
			}
			if err != nil {
				return nil, err
			}
			if len(linked) > 0 {
				next, err = seedRelations(next, t, seed, q.Import.Links, linked)
				if err != nil {
					return nil, err
				}
			}
			if _, err = av.DecodeDatabaseForInspection(next, t.id); err != nil {
				return nil, err
			}
			out.Impact[i].Records = out.Import.Rows
			if group != nil {
				out.Impact[i].Records = len(group.tables[i].rows)
			}
			recovery.Revision = resourceHash(next)
		}
		intent.Files = append(intent.Files, kitFile{ID: t.id, Before: revisions[i], After: resourceHash(next), Data: next, Recovery: recovery})
		if fresh {
			intent.Files[i].Block = ast.NewNodeID()
		}
		if err = s.kitMetadata(d, t, fields, &workspace, &intent.Events, req.Notebook, source); err != nil {
			return nil, err
		}
		if seed != nil {
			r := &ImportReceipt{Document: intent.Document, Database: t.id, Name: d.Name, Rows: out.Impact[i].Records, Revision: recovery.Revision, Time: time.Now().UTC(), Digest: importDigest(q.Import), Format: q.Import.Format}
			r.Stream = q.Import.Stream
			if group != nil {
				r.Group = true
				group.tables[i].receipt = r
			}
			if q.Import.Profile != "" {
				r.Profile = q.Import.Profile
				r.Headers = out.Import.Headers
				r.Columns = out.Import.Columns
				r.GenerateTitles = q.Import.GenerateTitles
				if group != nil {
					r.Headers = out.Import.Tables[i].Headers
					r.Columns = group.tables[i].columns
					r.GenerateTitles = !slices.ContainsFunc(r.Columns, func(c ImportColumn) bool { return c.Type == "title" })
				}
			}
			intent.Events[len(intent.Events)-1].ImportReceipt = r
		}
	}
	if group != nil {
		if err = group.connect(intent.Files, kit, targets); err != nil {
			return nil, err
		}
	}
	for _, d := range kit.Databases {
		for _, f := range d.Fields {
			if f.Type == av.KeyTypeRollup {
				db := targets[d.ID]
				roll, _ := db.db.GetKeyValues(db.ids[f.ID])
				rel, _ := db.db.GetKeyValues(roll.Key.Rollup.RelationKeyID)
				var target *kitTarget
				for _, t := range targets {
					if t.id == rel.Key.Relation.AvID {
						target = t
					}
				}
				if target == nil {
					return nil, errors.New("missing rollup target")
				}
				key, err := target.db.GetKeyValues(roll.Key.Rollup.KeyID)
				if err != nil || key.Key.Formula != "" || !slices.Contains(databaseOperators(key.Key.Type), f.Rollup.Operator) {
					return nil, errors.New("unsupported kit rollup calculation")
				}
			}
			r := f.Relation
			if r == nil || !r.IsTwoWay {
				continue
			}
			other := targets[r.AvID]
			if other == nil || f.Type != av.KeyTypeRelation {
				return nil, errors.New("invalid reciprocal endpoint")
			}
			col, err := other.db.GetKeyValues(other.ids[r.BackKeyID])
			if err != nil || col == nil || col.Key.Relation == nil || !col.Key.Relation.IsTwoWay || col.Key.Relation.AvID != targets[d.ID].id || col.Key.Relation.BackKeyID != targets[d.ID].ids[f.ID] {
				return nil, errors.New("reciprocal fields must point to each other")
			}
		}
	}
	if len(workspace.Widgets) != len(s.workspace.Widgets) {
		if err = workspace.validate(); err != nil {
			return nil, err
		}
		intent.Events = append(intent.Events, KnowledgeEvent{Object: req.Notebook, Revision: rand.Text(), Source: source, Time: time.Now().UTC(), Action: "save_workspace", Workspace: &workspace})
	}
	for _, e := range intent.Events {
		if err = s.apply(e); err != nil {
			return nil, err
		}
	}
	if req.Action == "preview_kit" {
		return result, nil
	}
	if err = intent.commit(path, j); err != nil {
		return nil, err
	}
	out.Applied = true
	out.Document = intent.Document
	result.Revision = s.revision
	return result, nil
}

func validKitTitle(title string) bool {
	return title != "" && title != "." && title != ".." && len(title) <= 512 && title == normalizeDocTitle(title) && !strings.Contains(title, "\\") && strings.IndexFunc(title, unicode.IsControl) < 0
}
