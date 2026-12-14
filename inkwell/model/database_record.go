// Scribli - Refactor your thinking
// SPDX-License-Identifier: AGPL-3.0-or-later

package model

import (
	"errors"
	"fmt"
	"slices"
	"strings"

	"github.com/icha-senpai/note/inkwell/av"
	"github.com/icha-senpai/note/inkwell/treenode"
	"github.com/icha-senpai/note/third_party/forks/lute/ast"
)

type RecordLayout struct {
	Mode     string          `json:"mode"`
	Sections []RecordSection `json:"sections"`
}

type RecordSection struct {
	Name   string        `json:"name"`
	Tab    string        `json:"tab,omitempty"`
	Fields []RecordField `json:"fields"`
}

type RecordField struct {
	ID        string `json:"id"`
	Required  bool   `json:"required,omitempty"`
	ReadOnly  bool   `json:"readOnly,omitempty"`
	When      string `json:"when,omitempty"`
	Unchecked bool   `json:"unchecked,omitempty"`
}

type RecordCell struct {
	Value    any    `json:"value"`
	Error    string `json:"error,omitempty"`
	Visible  bool   `json:"visible"`
	Editable bool   `json:"editable"`
}

type RecordButton struct {
	Native bool   `json:"native,omitempty"`
	ID     string `json:"id"`
	Name   string `json:"name"`
}

type RecordPage struct {
	fields   []*av.Key
	values   map[string]any
	failures map[string]string
	Buttons  []RecordButton        `json:"buttons,omitempty"`
	ItemID   string                `json:"itemID"`
	Title    string                `json:"title"`
	Source   string                `json:"source,omitempty"`
	Revision string                `json:"revision"`
	Layout   RecordLayout          `json:"layout"`
	Cells    map[string]RecordCell `json:"cells"`
	Links    []DatabaseLink        `json:"links,omitempty"`
}

func recordScalar(k *av.Key) bool {
	return slices.Contains([]av.KeyType{av.KeyTypeText, av.KeyTypeCheckbox, av.KeyTypeNumber, av.KeyTypeDate, av.KeyTypeSelect, av.KeyTypeMSelect, av.KeyTypePhone, av.KeyTypeURL, av.KeyTypeEmail}, k.Type)
}

func defaultRecordLayout(fields []*av.Key) *RecordLayout {
	section := RecordSection{Name: "", Fields: []RecordField{}}
	for _, k := range fields {
		if recordScalar(k) {
			section.Fields = append(section.Fields, RecordField{ID: k.ID})
		}
	}
	return &RecordLayout{Mode: "inline", Sections: []RecordSection{section}}
}

func (layout *RecordLayout) validate(fields []*av.Key) error {
	if layout == nil || !slices.Contains([]string{"inline", "dialog", "wide"}, layout.Mode) || len(layout.Sections) < 1 || len(layout.Sections) > 40 {
		return errors.New("select a record mode and 1 to 40 sections")
	}
	keys := map[string]*av.Key{}
	for _, k := range fields {
		keys[k.ID] = k
	}
	used := map[string]RecordField{}
	for _, section := range layout.Sections {
		if len(section.Tab) > 160 || len(section.Name) > 160 || strings.ContainsAny(section.Name+section.Tab, "\x00\r\n") {
			return errors.New("invalid record heading")
		}
		for _, f := range section.Fields {
			k := keys[f.ID]
			if k == nil || !recordScalar(k) || used[f.ID].ID != "" || f.ID == "" {
				return errors.New("unknown, unsupported or repeated record field")
			}
			if f.Required && (k.Formula != "" || f.ReadOnly) {
				return errors.New("required fields must be writable")
			}
			used[f.ID] = f
		}
	}
	for _, f := range used {
		if f.When == "" {
			continue
		}
		control, ok := used[f.When]
		if !ok || control.When != "" || keys[f.When].Type != av.KeyTypeCheckbox || keys[f.When].Formula != "" {
			return errors.New("visibility requires an unconditional source checkbox on this form")
		}
	}
	return nil
}

func (s *knowledgeState) recordLayoutChange(req KnowledgeRequest) (*RecordLayout, error) {
	obj, err := s.identity(req.Notebook, req.Object)
	if err != nil || obj.Kind != "database" {
		return nil, errors.New("select a notebook database")
	}
	db, err := describeDatabase(req.Notebook, obj, false)
	if err != nil {
		return nil, err
	}
	if req.DatabaseRevision != db.Revision {
		return nil, av.ErrDatabaseChanged
	}
	if err = req.RecordLayout.validate(db.Fields); err != nil {
		return nil, err
	}
	return req.RecordLayout, nil
}

func (s *knowledgeState) recordPage(req KnowledgeRequest, obj KnowledgeObject) (*KnowledgeResult, error) {
	if req.At != "" || obj.Kind != "database" || obj.Unavailable || !ast.IsNodeIDPattern(req.ItemID) {
		return nil, errors.New("select a current database and record")
	}
	scope := ""
	if IsEncryptedBox(req.Notebook) {
		scope = req.Notebook
	}
	raw, err := av.ReadAttributeViewDataInBoxLocked(obj.NativeID, scope)
	if err != nil {
		return nil, err
	}
	db, err := av.DecodeDatabaseForInspection(raw, obj.NativeID)
	if err != nil {
		return nil, err
	}
	page := &RecordPage{ItemID: req.ItemID, Revision: resourceHash(raw), Cells: map[string]RecordCell{}}
	res := &KnowledgeResult{Notebook: req.Notebook, Revision: s.revision, Record: page}
	var fields []*av.Key
	cols := map[string]*av.KeyValues{}
	var primary *av.Value
	for _, col := range db.KeyValues {
		if col == nil || col.Key == nil || cols[col.Key.ID] != nil {
			return nil, errors.New("invalid record schema")
		}
		fields = append(fields, col.Key)
		cols[col.Key.ID] = col
		if col.Key.Type != av.KeyTypeBlock {
			continue
		}
		for _, v := range col.Values {
			if v != nil && v.BlockID == req.ItemID {
				if primary != nil {
					return nil, errors.New("duplicate record")
				}
				primary = v
			}
		}
	}
	if primary == nil {
		return nil, errors.New("record no longer exists")
	}
	if primary.Block != nil {
		page.Title = primary.Block.Content
		if !primary.IsDetached && ast.IsNodeIDPattern(primary.Block.ID) {
			if bt := treenode.GetBlockTreeInBox(primary.Block.ID, req.Notebook); bt != nil && bt.BoxID == req.Notebook {
				page.Source = bt.ID
			}
		}
	}
	layout := s.recordLayouts[obj.ID]
	if layout == nil {
		layout = defaultRecordLayout(fields)
	}
	if err = layout.validate(fields); err != nil {
		return nil, err
	}
	page.Layout = *layout
	edit := req.Action != "record"
	if edit {
		if req.Revision != s.revision {
			return nil, errors.New("record layout or notebook changed; refresh before saving")
		}
		if req.Batch == nil || req.Batch.Undo || req.Batch.Schema != nil || len(req.Batch.Changes) == 0 || req.Batch.Revision != page.Revision {
			return nil, errors.New("preview record changes against the current database revision")
		}
		next, _, err := prepareDatabaseCells(raw, db, req.Batch.Changes)
		if err != nil {
			return nil, err
		}
		db, err = av.DecodeDatabaseForInspection(next, obj.NativeID)
		if err != nil {
			return nil, err
		}
		for _, col := range db.KeyValues {
			cols[col.Key.ID] = col
		}
	}
	if _, err = projectDatabaseFormulas(db, ""); err != nil {
		return nil, err
	}
	for _, section := range layout.Sections {
		for _, f := range section.Fields {
			col := cols[f.ID]
			cell := RecordCell{Editable: !f.ReadOnly && col.Key.Formula == ""}
			for _, v := range col.Values {
				if v != nil && v.BlockID == req.ItemID {
					cell.Value = batchValue(v)
					cell.Error = v.FormulaError
					break
				}
			}
			page.Cells[f.ID] = cell
		}
	}
	for _, section := range layout.Sections {
		for _, f := range section.Fields {
			cell := page.Cells[f.ID]
			cell.Visible = f.When == "" || page.Cells[f.When].Value == !f.Unchecked
			page.Cells[f.ID] = cell
			if edit && cell.Visible && f.Required && (cell.Value == nil || cell.Value == "") {
				return nil, fmt.Errorf("required record field: %s", f.ID)
			}
		}
	}
	if edit {
		for _, change := range req.Batch.Changes {
			c := page.Cells[change.KeyID]
			if change.ItemID != req.ItemID || !c.Editable || !c.Visible {
				return nil, errors.New("only visible writable fields on this record may change")
			}
		}
		req.Batch.recordRevision = s.revision
		res.Batch, err = editDatabaseCells(req.Notebook, obj.NativeID, req.Batch, req.Action == "apply_record")
		if err != nil {
			return nil, err
		}
		page.Revision = res.Batch.Revision
	} else {
		if len(s.databaseActions[obj.ID]) > 0 {
			page.fields, page.values, page.failures = fields, map[string]any{}, map[string]string{}
			for key, col := range cols {
				for _, v := range col.Values {
					if v == nil || v.BlockID != req.ItemID || v.Type != col.Key.Type {
						continue
					}
					if v.FormulaError != "" {
						page.failures[key] = v.FormulaError
					} else if value := batchValue(v); value != nil {
						page.values[key] = value
					}
				}
			}
		}
		links, err := nativeDatabaseLinks(req.Notebook)
		if err != nil {
			return nil, err
		}
		id := "record:" + obj.NativeID + ":" + req.ItemID
		for _, link := range links {
			if link.From == id || link.To == id {
				page.Links = append(page.Links, link)
			}
		}
	}
	return res, nil
}
