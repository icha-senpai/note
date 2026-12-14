// Scribli - Refactor your thinking
// SPDX-License-Identifier: AGPL-3.0-or-later

package model

import (
	"encoding/json"
	"errors"
	"maps"
	"reflect"
	"slices"
	"strings"
	"time"

	"github.com/icha-senpai/note/inkwell/av"
	"github.com/icha-senpai/note/third_party/forks/lute/ast"
)

type DatabaseAction struct {
	Start        string `json:"start,omitempty"`
	EveryMinutes int    `json:"everyMinutes,omitempty"`
	source       string
	ID           string            `json:"id"`
	Name         string            `json:"name"`
	Trigger      string            `json:"trigger"`
	Disabled     bool              `json:"disabled"`
	Field        string            `json:"field"`
	Value        any               `json:"value"`
	Filters      []KnowledgeFilter `json:"filters,omitempty"`
	MatchAny     bool              `json:"matchAny,omitempty"`
}

type DatabaseExecution struct {
	Slot     string    `json:"slot,omitempty"`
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
	if a.Trigger == "schedule" {
		if _, err := time.Parse(time.RFC3339, a.Start); err != nil || a.EveryMinutes < 0 || a.EveryMinutes > 525600 {
			return errors.New("choose a scheduled start and an interval of 0 to 525600 minutes")
		}
	} else if a.Start != "" || a.EveryMinutes != 0 {
		return errors.New("only scheduled actions accept a start and interval")
	}
	if !slices.Contains([]string{"manual", "button", "schedule"}, a.Trigger) || !ast.IsNodeIDPattern(a.ID) || a.Name == "" || len(a.Name) > 160 {
		return errors.New("invalid database action")
	}
	return s.validateQuery(KnowledgeQuery{Filters: a.Filters})
}

func (s *knowledgeState) actionChange(req KnowledgeRequest, source string) (*DatabaseAction, error) {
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
	if a.Trigger == "schedule" && !a.Disabled {
		prior := actions[a.ID]
		if !prior.Disabled || prior.Trigger != "schedule" {
			return nil, errors.New("save the schedule paused before activation")
		}
		prior.Disabled = false
		prior.source = ""
		if len(a.Filters) == 0 {
			a.Filters = nil
		}
		if len(prior.Filters) == 0 {
			prior.Filters = nil
		}
		if !reflect.DeepEqual(prior, a) {
			return nil, errors.New("save schedule changes paused before reviewing")
		}
		batch := &DatabaseBatch{ActionID: a.ID, action: a, Revision: db.Revision, journal: s.revision, source: source}
		preview, e := editDatabaseCells(req.Notebook, o.NativeID, batch, false)
		if e != nil {
			return nil, e
		}
		if req.Plan == "" || req.Plan != preview.Plan {
			return nil, errors.New("preview the saved schedule before activation")
		}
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

func (a DatabaseAction) due(now time.Time, last string) string {
	return (KnowledgeRule{Trigger: a.Trigger, Disabled: a.Disabled, Start: a.Start, EveryMinutes: a.EveryMinutes}).due(now, last)
}

// Use the activation channel's current policy and re-resolve notebook
// membership before running. A moved or unavailable database is not a target.
func (s *knowledgeState) runDatabaseSchedules(box string, now time.Time, access KnowledgeAccess) (bool, error) {
	active := false
	var failures error
	for _, obj := range slices.Sorted(maps.Keys(s.databaseActions)) {
		actions := s.databaseActions[obj]
		var id string
		for _, key := range slices.Sorted(maps.Keys(actions)) {
			a := actions[key]
			if a.Trigger != "schedule" || a.Disabled {
				continue
			}
			active = true
			if a.due(now, "") == "" || !access.allows(a.source, "save_database_action") {
				continue
			}
			if id == "" {
				o, err := s.identity(box, obj)
				if err != nil || o.Kind != "database" || o.Unavailable {
					break
				}
				id = o.NativeID
			}
			if err := a.runScheduled(box, id, s.revision, now); err != nil {
				failures = errors.Join(failures, errors.New("scheduled database action failed: "+key))
			}
		}
	}
	return active, failures
}

func (a DatabaseAction) runScheduled(box, id, journal string, now time.Time) error {
	scope := ""
	if IsEncryptedBox(box) {
		scope = box
	}
	raw, err := av.ReadAttributeViewDataInBoxLocked(id, scope)
	if err != nil {
		return err
	}
	var state struct {
		Slots map[string]string `json:"scribliScheduleSlots"`
	}
	if err = json.Unmarshal(raw, &state); err != nil {
		return err
	}
	slot := a.due(now, state.Slots[a.ID])
	if slot == "" {
		return nil
	}
	b := &DatabaseBatch{Revision: resourceHash(raw), ActionID: a.ID, action: a, slot: slot, journal: journal, source: a.source, manage: true}
	preview, err := editDatabaseCells(box, id, b, false)
	if err != nil {
		return err
	}
	b.Plan = preview.Plan
	_, err = editDatabaseCells(box, id, b, true)
	return err
}

func databaseExecutions(raw []byte) ([]DatabaseExecution, error) {
	var data struct {
		Log []DatabaseExecution `json:"scribliExecutions"`
	}
	err := json.Unmarshal(raw, &data)
	return data.Log, err
}

// Undoing a non-automation edit must not erase later zero-change receipts
// or reopen a completed schedule slot.
func keepExecutionHistory(restored, current []byte) ([]byte, error) {
	var root, live map[string]json.RawMessage
	if err := json.Unmarshal(restored, &root); err != nil {
		return nil, err
	}
	if err := json.Unmarshal(current, &live); err != nil {
		return nil, err
	}
	if root == nil || live["scribliExecutions"] == nil || live["scribliScheduleSlots"] == nil {
		return nil, errors.New("invalid schedule history")
	}
	for _, key := range []string{"scribliExecutions", "scribliScheduleSlots"} {
		root[key] = live[key]
	}
	return json.Marshal(root)
}

// Keep the execution receipt and the native cell edits in one revision.
func appendExecution(next, previous []byte, run DatabaseExecution) ([]byte, error) {
	var root map[string]json.RawMessage
	if err := json.Unmarshal(next, &root); err != nil {
		return nil, err
	}
	// Preserve extension fields on existing receipts, including during undo.
	var prior struct {
		Log   []json.RawMessage `json:"scribliExecutions"`
		Slots map[string]string `json:"scribliScheduleSlots"`
	}
	if err := json.Unmarshal(previous, &prior); err != nil {
		return nil, err
	}
	// The bounded receipt list can roll over. Preserve completed slots
	// separately, including when undo restores an older set of cells.
	if run.Slot != "" {
		if prior.Slots == nil {
			prior.Slots = map[string]string{}
		}
		if prior.Slots[run.ActionID] >= run.Slot {
			return nil, errors.New("database schedule slot already completed")
		}
		prior.Slots[run.ActionID] = run.Slot
	}
	if prior.Slots != nil {
		slots, err := json.Marshal(prior.Slots)
		if err != nil {
			return nil, err
		}
		root["scribliScheduleSlots"] = slots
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
