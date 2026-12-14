// Scribli - Refactor your thinking
// SPDX-License-Identifier: AGPL-3.0-or-later

package model

import (
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/icha-senpai/note/inkwell/av"
	"github.com/icha-senpai/note/inkwell/filesys"
	"github.com/icha-senpai/note/inkwell/treenode"
	"github.com/icha-senpai/note/inkwell/util"
	"github.com/icha-senpai/note/third_party/forks/lute/ast"
)

// Knowledge holds the workspace, journal and notebook lifecycle locks.
// A future placement is not yet evidence of ownership or encryption scope.
func createNotebookDatabase(req KnowledgeRequest) (*KnowledgeResult, error) {
	box, name := req.Notebook, strings.TrimSpace(req.DatabaseName)
	id := strings.TrimPrefix(req.Object, "database:")
	if id == "" && req.Object == "" {
		id = ast.NewNodeID()
	}
	if !ast.IsNodeIDPattern(id) || name == "" || req.DatabaseBlock != "" && !ast.IsNodeIDPattern(req.DatabaseBlock) {
		return nil, errors.New("provide a database name and valid identities")
	}
	if req.DatabaseBlock != "" {
		if bt := treenode.GetBlockTree(req.DatabaseBlock); bt != nil {
			return nil, errors.New("choose a new database placement ID")
		}
	}
	if path, _ := av.FindAttributeViewPath(id); path != "" {
		return nil, errors.New("database already exists")
	}
	scope := ""
	if IsEncryptedBox(box) {
		scope = box
	}
	dir := filepath.Join(util.DataDir, scope, "storage", "av")
	if util.IsSymlinkPath(filepath.Dir(dir)) || util.IsSymlinkPath(dir) {
		return nil, errors.New("invalid database destination")
	}
	db := av.NewAttributeView(id)
	db.Name = name
	data, err := av.EncodeNewDatabaseLocked(db, scope)
	if err != nil {
		return nil, err
	}
	if err = os.MkdirAll(dir, 0700); err != nil {
		return nil, err
	}
	if err = filesys.CreateFile(filepath.Join(dir, id+".json"), data); err != nil {
		return nil, err
	}
	if scope != "" {
		av.SetAVBoxID(id, scope)
	}
	IncSync()
	return &KnowledgeResult{Notebook: box, Database: &DatabaseDescription{ID: db.ID, Name: db.Name, CurrentView: db.ViewID, Spec: db.Spec}}, nil
}

type DatabaseDescription struct {
	Actions       []DatabaseAction              `json:"actions,omitempty"`
	Executions    []DatabaseExecution           `json:"executions,omitempty"`
	RecordLayout  *RecordLayout                 `json:"recordLayout,omitempty"`
	Project       *ProjectRequest               `json:"project,omitempty"`
	Links         []DatabaseLink                `json:"links,omitempty"`
	Incoming      *DatabaseIncoming             `json:"incoming,omitempty"`
	Operators     map[string][]av.CalcOperator  `json:"operators,omitempty"`
	Dependencies  []DatabaseDependency          `json:"dependencies,omitempty"`
	Hierarchies   map[string][]av.HierarchyItem `json:"hierarchies,omitempty"`
	Items         []DatabaseItemLabel           `json:"items,omitempty"`
	Version       int                           `json:"version"`
	SupportedSpec int                           `json:"supportedSpec"`
	FieldTypes    []av.KeyType                  `json:"fieldTypes"`
	Layouts       []av.LayoutType               `json:"layouts"`
	History       string                        `json:"history"`
	ID            string                        `json:"id,omitempty"`
	Name          string                        `json:"name,omitempty"`
	Revision      string                        `json:"revision,omitempty"`
	Spec          int                           `json:"spec,omitempty"`
	Fields        []*av.Key                     `json:"fields,omitempty"`
	Views         []DatabaseViewDescription     `json:"views,omitempty"`
	Records       int                           `json:"records"`
	Detached      int                           `json:"detached"`
	Anchors       []KnowledgeAnchor             `json:"anchors,omitempty"`
	CurrentView   string                        `json:"currentView,omitempty"`
}

type DatabaseIncoming struct {
	References  []DatabaseReference `json:"references"`
	Unavailable []string            `json:"unavailable"`
}

type DatabaseReference struct {
	DatabaseDependency
	SourceID   string `json:"sourceID"`
	SourceName string `json:"sourceName"`
	OwnerName  string `json:"ownerName"`
	Revision   string `json:"revision"`
}

func (d *DatabaseDescription) inspectIncoming(box string) error {
	if d.ID == "" {
		return errors.New("select a database before inspecting incoming dependencies")
	}
	report := &DatabaseIncoming{References: []DatabaseReference{}, Unavailable: []string{}}
	found := false
	objects, err := scanKnowledgeResources(box, "database", "", func(source *av.AttributeView, raw []byte) {
		if source.ID == d.ID {
			found = resourceHash(raw) == d.Revision
		}
		names := map[string]string{}
		for _, col := range source.KeyValues {
			names[col.Key.ID] = col.Key.Name
		}
		for _, view := range source.Views {
			if view != nil {
				names[view.ID] = view.Name
			}
		}
		revision := ""
		for _, edge := range databaseDependencies(source) {
			if edge.DatabaseID != d.ID {
				continue
			}
			if revision == "" {
				revision = resourceHash(raw)
			}
			owner := edge.FieldID
			if owner == "" {
				owner = edge.ViewID
			}
			report.References = append(report.References, DatabaseReference{edge, source.ID, source.Name, names[owner], revision})
		}
	})
	if err != nil {
		return err
	}
	if !found {
		return av.ErrDatabaseChanged
	}
	for _, o := range objects {
		if o.Unavailable {
			report.Unavailable = append(report.Unavailable, o.NativeID)
		}
	}
	slices.SortStableFunc(report.References, func(a, b DatabaseReference) int { return strings.Compare(a.SourceID, b.SourceID) })
	d.Incoming = report
	return nil
}

type DatabaseDependency struct {
	Kind       string `json:"kind"`
	FieldID    string `json:"fieldID,omitempty"`
	ViewID     string `json:"viewID,omitempty"`
	DatabaseID string `json:"databaseID"`
	TargetID   string `json:"targetID,omitempty"`
}

func databaseDependencies(db *av.AttributeView) []DatabaseDependency {
	var edges []DatabaseDependency
	seen := map[DatabaseDependency]bool{}
	add := func(edge DatabaseDependency) {
		if !seen[edge] {
			seen[edge] = true
			edges = append(edges, edge)
		}
	}
	if formulas, err := compileDatabaseFormulas(db); err == nil {
		for _, formula := range formulas {
			for _, id := range formula.refs {
				add(DatabaseDependency{Kind: "formula", FieldID: formula.column.Key.ID, DatabaseID: db.ID, TargetID: id})
			}
		}
	}
	for _, col := range db.KeyValues {
		k := col.Key
		if r := k.Relation; r != nil && r.AvID != "" {
			add(DatabaseDependency{Kind: "relation", FieldID: k.ID, DatabaseID: r.AvID, TargetID: r.BackKeyID})
		}
		if r := k.Rollup; r != nil && r.RelationKeyID != "" {
			add(DatabaseDependency{Kind: "via", FieldID: k.ID, DatabaseID: db.ID, TargetID: r.RelationKeyID})
			if rel, err := db.GetKey(r.RelationKeyID); err == nil && rel.Relation != nil {
				add(DatabaseDependency{Kind: "lookup", FieldID: k.ID, DatabaseID: rel.Relation.AvID, TargetID: r.KeyID})
			}
		}
	}
	for _, view := range db.Views {
		if view == nil {
			continue
		}
		link := func(kind, id string) {
			if id != "" {
				add(DatabaseDependency{Kind: kind, ViewID: view.ID, DatabaseID: db.ID, TargetID: id})
			}
		}
		var filters func(string, []*av.ViewFilter)
		filters = func(kind string, items []*av.ViewFilter) {
			for _, f := range items {
				if f != nil {
					link(kind, f.Column)
					filters(kind, f.Filters)
				}
			}
		}
		filters("filter", view.Filters)
		for _, color := range view.ConditionalColors {
			if color != nil {
				filters("color", []*av.ViewFilter{color.Filter})
			}
		}
		for _, sort := range view.Sorts {
			if sort != nil {
				link("sort", sort.Column)
			}
		}
		if view.Calendar != nil {
			link("calendar", view.Calendar.DateKeyID)
		}
		if view.Group != nil {
			link("group", view.Group.Field)
		}
		if view.GroupCalc != nil {
			link("aggregate", view.GroupCalc.Field)
		}
	}
	return edges
}

type DatabaseViewDescription struct {
	Columns           []string                   `json:"columns"`
	Hidden            []string                   `json:"hidden"`
	Filters           []*av.ViewFilter           `json:"filters"`
	Sorts             []*av.ViewSort             `json:"sorts"`
	ConditionalColors []*av.ConditionalColorRule `json:"conditionalColors,omitempty"`
	ID                string                     `json:"id"`
	Name              string                     `json:"name"`
	Layout            av.LayoutType              `json:"layout"`
	Projection        *av.Projection             `json:"projection,omitempty"`
	PageSize          int                        `json:"pageSize"`
	GroupKey          string                     `json:"groupKey,omitempty"`
	DateKey           string                     `json:"dateKey,omitempty"`
	EffectiveDateKey  string                     `json:"effectiveDateKey,omitempty"`
}

type DatabaseItemLabel struct {
	ID    string `json:"id"`
	Title string `json:"title"`
}

func describeDatabase(box string, o KnowledgeObject, includeItems bool) (*DatabaseDescription, error) {
	d := &DatabaseDescription{Version: 1, SupportedSpec: av.CurrentSpec, History: "sparse",
		FieldTypes: []av.KeyType{av.KeyTypeBlock, av.KeyTypeText, av.KeyTypeNumber, av.KeyTypeDate, av.KeyTypeSelect, av.KeyTypeMSelect, av.KeyTypeURL, av.KeyTypeEmail, av.KeyTypePhone, av.KeyTypeMAsset, av.KeyTypeTemplate, av.KeyTypeCreated, av.KeyTypeUpdated, av.KeyTypeCheckbox, av.KeyTypeRelation, av.KeyTypeRollup, av.KeyTypeLineNumber},
		Layouts:    av.Layouts()}
	if o.ID == box {
		return d, nil
	}
	if o.Kind != "database" || o.Unavailable {
		return nil, errors.New("select an available database in this notebook")
	}
	scope := ""
	if IsEncryptedBox(box) {
		scope = box
	}
	raw, err := av.ReadAttributeViewDataInBoxLocked(o.NativeID, scope)
	if err != nil {
		return nil, err
	}
	db, err := av.DecodeDatabaseForInspection(raw, o.NativeID)
	if err != nil {
		return nil, err
	}
	d.ID, d.Name, d.Revision, d.Spec, d.Anchors, d.CurrentView = db.ID, db.Name, resourceHash(raw), db.Spec, o.Anchors, db.ViewID
	d.Executions, _ = databaseExecutions(raw)
	d.Operators = map[string][]av.CalcOperator{}
	dateFields := map[string]bool{}
	for _, col := range db.KeyValues {
		if col == nil || col.Key == nil {
			return nil, errors.New("database column missing its key")
		}
		d.Fields = append(d.Fields, col.Key)
		if av.CalendarDateType(col.Key.Type) {
			dateFields[col.Key.ID] = true
		}
		if ops := databaseOperators(col.Key.Type); len(ops) > 0 && col.Key.Formula == "" {
			d.Operators[col.Key.ID] = ops
		}
		if includeItems && col.Key.Type == av.KeyTypeRelation && col.Key.Validation != nil && col.Key.Validation.Hierarchy {
			tree, err := db.RelationHierarchy(col)
			if err != nil {
				return nil, err
			}
			if d.Hierarchies == nil {
				d.Hierarchies = map[string][]av.HierarchyItem{}
			}
			d.Hierarchies[col.Key.ID] = tree
		}
		if col.Key.Type != av.KeyTypeBlock {
			continue
		}
		for _, val := range col.Values {
			if val == nil {
				continue
			}
			d.Records++
			if includeItems {
				item := DatabaseItemLabel{ID: val.BlockID}
				if val.Block != nil {
					item.Title = val.Block.Content
				}
				d.Items = append(d.Items, item)
			}
			if val.IsDetached {
				d.Detached++
			}
		}
	}
	d.Dependencies = databaseDependencies(db)
	for _, view := range db.Views {
		if view == nil {
			continue
		}
		v := DatabaseViewDescription{ID: view.ID, Name: view.Name, Layout: view.Layout(), Projection: view.Projection, PageSize: view.PageSize}
		v.Columns, v.Hidden = viewColumns(view)
		v.ConditionalColors = view.ConditionalColors
		v.Filters, v.Sorts = view.Filters, view.Sorts
		if viewHasNoFilters(v.Filters) {
			v.Filters = []*av.ViewFilter{}
		}
		if v.Sorts == nil {
			v.Sorts = []*av.ViewSort{}
		}
		if view.Group != nil {
			v.GroupKey = view.Group.Field
		}
		if view.Calendar != nil {
			v.DateKey = view.Calendar.DateKeyID
		}
		if view.LayoutType == av.LayoutTypeCalendar {
			var eligible []string
			for _, id := range v.Columns {
				if dateFields[id] {
					eligible = append(eligible, id)
				}
			}
			v.EffectiveDateKey = view.Calendar.EffectiveDateKey(eligible)
		}
		d.Views = append(d.Views, v)
	}
	return d, nil
}

// A membership is identified by database and item, not by the bound source.
func databaseMemberships(box string, o KnowledgeObject) ([]KnowledgeObject, error) {
	if o.Kind != "document" && o.Kind != "block" {
		return nil, errors.New("select a document or block")
	}
	if bt := treenode.GetBlockTreeInBox(o.ID, box); bt == nil || bt.BoxID != box {
		return nil, ErrBlockNotFound
	}
	rows, err := knowledgeResources(box, "record", "")
	if err != nil {
		return nil, err
	}
	return slices.DeleteFunc(rows, func(row KnowledgeObject) bool { return row.BoundBlock != o.ID }), nil
}
