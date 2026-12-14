// Scribli - Refactor your thinking
// SPDX-License-Identifier: AGPL-3.0-or-later

package model

import (
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"time"

	"github.com/icha-senpai/note/kernel/av"
	"github.com/icha-senpai/note/third_party/forks/lute/ast"
)

type DatabaseAction struct {
	ID       string            `json:"id"`
	Name     string            `json:"name"`
	Trigger  string            `json:"trigger"`
	Disabled bool              `json:"disabled"`
	Field    string            `json:"field"`
	Value    any               `json:"value"`
	Filters  []KnowledgeFilter `json:"filters,omitempty"`
	MatchAny bool              `json:"matchAny,omitempty"`
}

type DatabaseExecution struct {
	ID       string    `json:"id"`
	ActionID string    `json:"actionID"`
	Trigger  string    `json:"trigger"`
	Time     time.Time `json:"time"`
	Source   string    `json:"source"`
	Count    int       `json:"count"`
	UndoOf   string    `json:"undoOf,omitempty"`
}

func actionFields(fields []*av.Key) map[string]KnowledgeField {
	out := map[string]KnowledgeField{}
	for _, key := range fields {
		kind := string(key.Type)
		switch key.Type {
		case av.KeyTypeText, av.KeyTypeNumber:
		case av.KeyTypeCheckbox:
			kind = "boolean"
		default:
			continue
		}
		out[key.ID] = KnowledgeField{ID: key.ID, Type: kind, Formula: key.Formula}
	}
	return out
}

func (a DatabaseAction) validate(fields []*av.Key) error {
	s := knowledgeState{fields: actionFields(fields)}
	target, ok := s.fields[a.Field]
	if !ok || target.Formula != "" || !validKnowledgeValue(target.Type, a.Value) {
		return errors.New("select a writable text, number or checkbox field and matching value")
	}
	if !slices.Contains([]string{"manual", "button"}, a.Trigger) || !ast.IsNodeIDPattern(a.ID) || a.Name == "" || len(a.Name) > 160 {
		return errors.New("invalid database action")
	}
	return s.validateQuery(KnowledgeQuery{Filters: a.Filters})
}

func (s *knowledgeState) actionChange(req KnowledgeRequest) (*DatabaseAction, error) {
	if req.DatabaseAction == nil {
		return nil, errors.New("database action required")
	}
	o, err := s.identity(req.Notebook, req.Object)
	if err != nil || o.Kind != "database" || o.Unavailable {
		return nil, errors.New("select an available database")
	}
	db, err := describeDatabase(req.Notebook, o, false)
	if err != nil {
		return nil, err
	}
	if req.DatabaseRevision != db.Revision {
		return nil, av.ErrDatabaseChanged
	}
	a := *req.DatabaseAction
	a.Name = strings.TrimSpace(a.Name)
	actions := s.databaseActions[req.Object]
	if a.ID == "" {
		a.ID = ast.NewNodeID()
	} else if actions[a.ID].ID == "" {
		return nil, errors.New("unknown database action")
	}
	for _, other := range actions {
		if other.ID != a.ID && strings.EqualFold(other.Name, a.Name) {
			return nil, errors.New("duplicate database action name")
		}
	}
	if err = a.validate(db.Fields); err != nil {
		return nil, err
	}
	return &a, nil
}

func (a DatabaseAction) matches(values map[string]any, failures map[string]string) bool {
	return (KnowledgeQuery{Filters: a.Filters, MatchAny: a.MatchAny}).matches(KnowledgeObject{Properties: values, Errors: failures})
}

func (a DatabaseAction) changes(raw []byte, id, item string) ([]DatabaseCellChange, error) {
	if a.Disabled || a.ID == "" || (a.Trigger == "button") != (item != "") {
		return nil, errors.New("select an enabled action and its correct record scope")
	}
	db, err := av.DecodeDatabaseForInspection(raw, id)
	if err != nil {
		return nil, err
	}
	var fields []*av.Key
	var primary *av.KeyValues
	for _, col := range db.KeyValues {
		if col == nil || col.Key == nil {
			return nil, errors.New("unsupported database schema")
		}
		fields = append(fields, col.Key)
		if col.Key.Type == av.KeyTypeBlock {
			primary = col
		}
	}
	if primary == nil {
		return nil, errors.New("database has no records column")
	}
	if err = a.validate(fields); err != nil {
		return nil, err
	}
	if _, err = projectDatabaseFormulas(db, ""); err != nil {
		return nil, err
	}
	wanted := map[string]bool{a.Field: true}
	for _, f := range a.Filters {
		wanted[f.Field] = true
	}
	values := map[string]map[string]any{}
	failures := map[string]map[string]string{}
	for _, col := range db.KeyValues {
		key := col.Key.ID
		if !wanted[key] {
			continue
		}
		for _, v := range col.Values {
			if v == nil || item != "" && v.BlockID != item {
				continue
			}
			if v.Type != col.Key.Type {
				return nil, errors.New("database action field type mismatch")
			}
			if values[v.BlockID] == nil {
				values[v.BlockID] = map[string]any{}
				failures[v.BlockID] = map[string]string{}
			}
			if v.FormulaError != "" {
				failures[v.BlockID][key] = v.FormulaError
			} else if value := batchValue(v); value != nil {
				values[v.BlockID][key] = value
			}
		}
	}
	var changes []DatabaseCellChange
	matched := false
	for _, v := range primary.Values {
		if v == nil || item != "" && v.BlockID != item || !a.matches(values[v.BlockID], failures[v.BlockID]) {
			continue
		}
		matched = true
		if values[v.BlockID][a.Field] != a.Value {
			changes = append(changes, DatabaseCellChange{ItemID: v.BlockID, KeyID: a.Field, Value: a.Value})
		}
	}
	if !matched && item != "" {
		return nil, errors.New("record does not match action conditions")
	}
	return changes, nil
}

func databaseExecutions(raw []byte) ([]DatabaseExecution, error) {
	var data struct {
		Log []DatabaseExecution `json:"scribliExecutions"`
	}
	err := json.Unmarshal(raw, &data)
	return data.Log, err
}

// Keep the execution receipt and the native cell edits in one revision.
func appendExecution(next, previous []byte, run DatabaseExecution) ([]byte, error) {
	var root map[string]json.RawMessage
	if err := json.Unmarshal(next, &root); err != nil {
		return nil, err
	}
	// Preserve extension fields on existing receipts, including during undo.
	var prior struct {
		Log []json.RawMessage `json:"scribliExecutions"`
	}
	if err := json.Unmarshal(previous, &prior); err != nil {
		return nil, err
	}
	receipt, err := json.Marshal(run)
	if err != nil {
		return nil, err
	}
	log := append(prior.Log, receipt)
	root["scribliExecutions"], err = json.Marshal(log[max(0, len(log)-200):])
	if err != nil {
		return nil, err
	}
	return json.Marshal(root)
}
