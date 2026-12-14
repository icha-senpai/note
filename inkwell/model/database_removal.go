// SPDX-License-Identifier: AGPL-3.0-or-later

package model

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"

	"github.com/icha-senpai/note/inkwell/av"
	"github.com/icha-senpai/note/inkwell/filesys"
	"github.com/icha-senpai/note/inkwell/treenode"
	"github.com/icha-senpai/note/inkwell/util"
	"github.com/icha-senpai/note/third_party/forks/filelock"
	"github.com/icha-senpai/note/third_party/forks/lute/ast"
)

type DatabaseRemoval struct {
	Operation          string `json:"operation"`
	ID                 string `json:"id"`
	Notebook           string `json:"notebook"`
	KeyID              string `json:"keyID"`
	ItemIDs            string `json:"itemIDs"`
	RemoveRelationDest bool   `json:"removeRelationDest"`
	Plan               string `json:"plan"`
}

type RemovalImpact struct {
	IDs    []string `json:"ids"`
	Rows   int      `json:"rows"`
	Fields int      `json:"fields"`
	Links  int      `json:"links"`
	Bound  int      `json:"bound"`
	Plan   string   `json:"plan"`
}

var removalMu sync.Mutex

func ReviewDatabaseRemoval(q DatabaseRemoval, source string, apply bool) (*RemovalImpact, error) {
	if apply {
		if util.ReadOnly || q.Plan == "" {
			return nil, errors.New("review removal first")
		}
		release, err := util.TryWorkspaceWrite()
		if err != nil {
			return nil, err
		}
		defer release()
	}
	removalMu.Lock()
	defer removalMu.Unlock()
	plan := q.Plan
	q.Plan = ""
	impact := &RemovalImpact{}
	scope := ""
	journal := ""
	expected := map[string]string{}
	var ids []string
	if q.Operation == "clean" {
		if q.Notebook != "" || q.KeyID != "" || q.ItemIDs != "" || q.RemoveRelationDest {
			return nil, errors.New("cleanup is for shared unused databases only")
		}
		FlushTxQueue()
		unused, err := UnusedAttributeViews(false)
		if err != nil {
			return nil, err
		}
		for _, item := range unused {
			if q.ID == "" || q.ID == item.Item {
				ids = append(ids, item.Item)
			}
		}
		if len(ids) == 0 {
			return nil, errors.New("no matching unused database; refresh references")
		}
	} else {
		if !ast.IsNodeIDPattern(q.Notebook) || !ast.IsNodeIDPattern(q.ID) {
			return nil, ErrInvalidID
		}
		if q.Operation != "key_remove" && q.Operation != "item_remove" {
			return nil, errors.New("choose a removal operation")
		}
		res, err := Knowledge(KnowledgeRequest{Action: "describe_database", Notebook: q.Notebook, Object: "database:" + q.ID, IncludeIncoming: true}, source)
		if err != nil {
			return nil, err
		}
		if !res.Access.allows(source, "define") {
			return nil, errors.New("manage access required")
		}
		journal = res.Revision
		expected[q.ID] = res.Database.Revision
		if q.Operation == "key_remove" && res.Database.usesConfiguredField(q.KeyID) {
			return nil, errors.New("remove the field from project settings, record layout or actions first")
		}
		if IsEncryptedBox(q.Notebook) {
			scope = q.Notebook
		}
		ids = []string{q.ID}
		for _, ref := range res.Database.Incoming.References {
			if ref.Kind == "relation" {
				ids = append(ids, ref.SourceID)
			}
		}
		related, err := av.GetSrcAvIDsWithError(q.ID)
		if err != nil {
			return nil, err
		}
		ids = append(ids, related...)
	}
	dbs := map[string]*av.AttributeView{}
	before := map[string]string{}
	for i := 0; i < len(ids); i++ {
		id := ids[i]
		if dbs[id] != nil {
			continue
		}
		path, box := av.FindAttributeViewPath(id)
		if path == "" || box != scope || util.IsSymlinkPath(path) || util.IsSymlinkPath(filepath.Dir(path)) || util.IsSymlinkPath(filepath.Dir(filepath.Dir(path))) {
			return nil, errors.New("database scope unavailable")
		}
		if q.Operation != "clean" && id != q.ID {
			peer, err := Knowledge(KnowledgeRequest{Action: "describe_database", Notebook: q.Notebook, Object: "database:" + id}, source)
			if err != nil || peer.Revision != journal || !peer.Access.allows(source, "define") {
				return nil, errors.New("related database not available in this notebook")
			}
			expected[id] = peer.Database.Revision
			if q.Operation == "key_remove" && q.RemoveRelationDest {
				for _, field := range peer.Database.Fields {
					if r := field.Relation; r != nil && r.AvID == q.ID && r.BackKeyID == q.KeyID && peer.Database.usesConfiguredField(field.ID) {
						return nil, errors.New("reciprocal field still in use")
					}
				}
			}
		}
		raw, err := av.ReadAttributeViewDataInBox(id, scope)
		if err != nil {
			return nil, err
		}
		db, err := av.ParseAttributeViewInBox(id, scope)
		if err != nil || db.ID != id || !db.MatchesOrigin(scope, raw) {
			return nil, av.ErrDatabaseChanged
		}
		primary, _, err := transferColumns(db)
		if err != nil {
			return nil, err
		}
		before[id] = resourceHash(raw)
		if expected[id] != "" && expected[id] != before[id] {
			return nil, av.ErrDatabaseChanged
		}
		dbs[id] = db
		if q.Operation == "clean" {
			impact.Rows += len(primary.Values)
			impact.Fields += len(db.KeyValues)
		} else if id == q.ID {
			for _, col := range db.KeyValues {
				if r := col.Key.Relation; r != nil && r.IsTwoWay {
					ids = append(ids, r.AvID)
				}
			}
		}
	}
	slices.Sort(ids)
	ids = slices.Compact(ids)
	impact.IDs = ids
	signature, _ := json.Marshal([]any{util.WorkspaceEpoch(), source, q, scope, before, journal})
	impact.Plan = resourceHash(signature)
	if apply && plan != impact.Plan {
		return nil, av.ErrDatabaseChanged
	}
	var bound []string
	var changed []*av.AttributeView
	if q.Operation != "clean" {
		var err error
		changed, bound, err = prepareRemoval(q, dbs, impact)
		if err != nil {
			return nil, err
		}
	}
	if !apply {
		return impact, nil
	}
	if util.HistoryDir == "" || util.IsSymlinkPath(util.HistoryDir) {
		return nil, errors.New("local history unavailable")
	}
	history, err := getHistoryDir(HistoryOpClean)
	if err != nil {
		return nil, err
	}
	if util.IsSymlinkPath(history) {
		return nil, errors.New("invalid history directory")
	}
	backup, err := os.MkdirTemp(history, "database-")
	if err != nil {
		return nil, err
	}
	for _, id := range ids {
		path, box := av.FindAttributeViewPath(id)
		if box != scope || path == "" {
			return nil, av.ErrDatabaseChanged
		}
		raw, e := filelock.ReadFile(path)
		if e != nil {
			return nil, e
		}
		if scope != "" && !util.IsCiphertext(raw) {
			return nil, av.ErrDatabaseChanged
		}
		if e = filesys.CreateFile(filepath.Join(backup, id+".json"), raw); e != nil {
			return nil, e
		}
	}
	if q.Operation == "clean" {
		unused, e := UnusedAttributeViews(false)
		if e != nil {
			return nil, e
		}
		var current []string
		for _, item := range unused {
			if q.ID == "" || q.ID == item.Item {
				current = append(current, item.Item)
			}
		}
		slices.Sort(current)
		if !slices.Equal(ids, current) {
			return nil, av.ErrDatabaseChanged
		}
		for _, id := range ids {
			if err := av.RemoveReviewedUnused(id, before[id]); err != nil {
				return nil, err
			}
			IncSync()
		}
		return impact, nil
	}
	if err = av.SaveRelationGroup(changed...); err != nil {
		return nil, err
	}
	IncSync()
	for _, db := range changed {
		if q.Operation == "key_remove" {
			for _, target := range ids {
				if !slices.ContainsFunc(db.KeyValues, func(c *av.KeyValues) bool { return c.Key.Relation != nil && c.Key.Relation.AvID == target }) {
					av.RemoveAvRel(db.ID, target)
				}
			}
		}
		ReloadAttrView(db.ID)
	}
	for _, block := range bound {
		tree, e := LoadTreeByBlockID(block)
		if e != nil || tree == nil || tree.Box != q.Notebook {
			return nil, errors.New("membership removed; refresh source metadata")
		}
		node := treenode.GetNodeInTree(tree, block)
		if node == nil || removeNodeAvID(node, q.ID, nil, tree) != nil {
			return nil, errors.New("membership removed; refresh source metadata")
		}
	}
	return impact, nil
}

func (d *DatabaseDescription) usesConfiguredField(id string) bool {
	if p := d.Project; p != nil && slices.Contains([]string{p.Repeat, p.Schedule, p.Predecessors, p.Milestone, p.Completed, p.Owner, p.Hours}, id) {
		return true
	}
	if d.RecordLayout != nil {
		for _, section := range d.RecordLayout.Sections {
			for _, f := range section.Fields {
				if f.ID == id || f.When == id {
					return true
				}
			}
		}
	}
	for _, a := range d.Actions {
		if a.Field == id {
			return true
		}
		for _, filter := range a.Filters {
			if filter.Field == id {
				return true
			}
		}
	}
	return false
}

func prepareRemoval(q DatabaseRemoval, dbs map[string]*av.AttributeView, impact *RemovalImpact) ([]*av.AttributeView, []string, error) {
	db := dbs[q.ID]
	changed := []*av.AttributeView{db}
	if q.Operation == "key_remove" {
		key, err := db.GetKey(q.KeyID)
		if err != nil || key.Type == av.KeyTypeBlock || q.ItemIDs != "" {
			return nil, nil, errors.New("select a non-primary field")
		}
		drop := func(target *av.AttributeView, keyID string) error {
			for _, other := range dbs {
				for _, edge := range databaseDependencies(other) {
					if edge.DatabaseID == target.ID && edge.TargetID == keyID && edge.Kind != "relation" {
						return errors.New("field still used by " + edge.Kind)
					}
				}
			}
			target.KeyValues = slices.DeleteFunc(target.KeyValues, func(c *av.KeyValues) bool { return c.Key.ID == keyID })
			target.RemoveNewItemTemplateFieldValue(keyID)
			for _, v := range target.Views {
				if v == nil {
					return errors.New("invalid view")
				}
				if v.Table != nil {
					v.Table.Columns = slices.DeleteFunc(v.Table.Columns, func(f *av.ViewTableColumn) bool { return f != nil && f.ID == keyID })
				}
				if v.Gallery != nil {
					v.Gallery.CardFields = slices.DeleteFunc(v.Gallery.CardFields, func(f *av.ViewGalleryCardField) bool { return f != nil && f.ID == keyID })
				}
				if v.Kanban != nil {
					v.Kanban.Fields = slices.DeleteFunc(v.Kanban.Fields, func(f *av.ViewKanbanField) bool { return f != nil && f.ID == keyID })
				}
			}
			impact.Fields++
			return nil
		}
		if r := key.Relation; r != nil && r.IsTwoWay {
			dest := dbs[r.AvID]
			if dest == nil {
				return nil, nil, av.ErrDatabaseChanged
			}
			back, e := dest.GetKey(r.BackKeyID)
			if e != nil || back.Relation == nil || back.Relation.AvID != db.ID || back.Relation.BackKeyID != key.ID || !back.Relation.IsTwoWay {
				return nil, nil, av.ErrDatabaseChanged
			}
			if dest != db {
				changed = append(changed, dest)
			}
			if q.RemoveRelationDest {
				if err = drop(dest, back.ID); err != nil {
					return nil, nil, err
				}
			} else {
				back.Relation.IsTwoWay = false
				back.Relation.BackKeyID = ""
			}
		} else if q.RemoveRelationDest {
			return nil, nil, errors.New("no reciprocal field")
		}
		col, _ := db.GetKeyValues(key.ID)
		for _, v := range col.Values {
			if v != nil && v.Relation != nil {
				impact.Links += len(v.Relation.BlockIDs)
			}
		}
		return changed, nil, drop(db, key.ID)
	}
	if q.KeyID != "" || q.RemoveRelationDest {
		return nil, nil, errors.New("choose memberships only")
	}
	items := strings.Split(q.ItemIDs, ",")
	removed := map[string]bool{}
	var bound []string
	for _, id := range items {
		if !ast.IsNodeIDPattern(id) || removed[id] {
			return nil, nil, ErrInvalidID
		}
		row := db.GetBlockValue(id)
		if row == nil {
			return nil, nil, av.ErrDatabaseChanged
		}
		removed[id] = true
		if !row.IsDetached && row.Block.ID != "" {
			bt := treenode.GetBlockTreeInBox(row.Block.ID, q.Notebook)
			if bt == nil || bt.BoxID != q.Notebook {
				return nil, nil, errors.New("bound source not in notebook")
			}
			bound = append(bound, row.Block.ID)
		}
	}
	impact.Rows, impact.Bound = len(items), len(bound)
	for _, other := range dbs {
		dirty := other.RemoveNewItemTemplateRelationItems(db.ID, items)
		for _, c := range other.KeyValues {
			if r := c.Key.Relation; r != nil && r.AvID == db.ID {
				for _, v := range c.Values {
					if v == nil || v.Relation == nil {
						continue
					}
					old := len(v.Relation.BlockIDs)
					v.Relation.BlockIDs = slices.DeleteFunc(v.Relation.BlockIDs, func(id string) bool { return removed[id] })
					if old != len(v.Relation.BlockIDs) {
						dirty = true
						impact.Links += old - len(v.Relation.BlockIDs)
						v.Relation.Contents = nil
						for _, id := range items {
							delete(v.Relation.EdgeIDs, id)
						}
					}
				}
			}
			if other == db {
				c.Values = slices.DeleteFunc(c.Values, func(v *av.Value) bool { return v != nil && removed[v.BlockID] })
			}
		}
		if dirty && other != db {
			changed = append(changed, other)
		}
	}
	for _, v := range db.Views {
		if v == nil {
			return nil, nil, errors.New("invalid view")
		}
		v.ItemIDs = slices.DeleteFunc(v.ItemIDs, func(id string) bool { return removed[id] })
	}
	regenAttrViewGroups(db)
	return changed, bound, nil
}
