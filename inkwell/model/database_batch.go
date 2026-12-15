// Scribli - Refactor your thinking
// SPDX-License-Identifier: AGPL-3.0-or-later

package model

import (
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/mail"
	"net/url"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"time"
	"unicode"

	"github.com/icha-senpai/note/inkwell/av"
	"github.com/icha-senpai/note/inkwell/util"
	"github.com/icha-senpai/note/third_party/forks/gulu"
	"github.com/icha-senpai/note/third_party/forks/lute/ast"
)

type DatabaseBatch struct {
	Transfer       *DatabaseTransfer `json:"transfer,omitempty"`
	ActionID       string            `json:"actionID,omitempty"`
	ItemID         string            `json:"itemID,omitempty"`
	action         DatabaseAction
	source         string
	journal        string
	slot           string
	recordRevision string
	Schema         *DatabaseFieldEdit `json:"schema,omitempty"`
	manage         bool
	Revision       string               `json:"revision"`
	Plan           string               `json:"plan,omitempty"`
	Undo           bool                 `json:"undo,omitempty"`
	UndoStream     string               `json:"undoStream,omitempty"`
	Changes        []DatabaseCellChange `json:"changes,omitempty"`
}

type DatabaseCellChange struct {
	ItemID string `json:"itemID"`
	KeyID  string `json:"keyID"`
	Value  any    `json:"value,omitempty"`
	Clear  bool   `json:"clear,omitempty"`
}

type DatabaseDelta struct {
	ItemID string `json:"itemID"`
	KeyID  string `json:"keyID"`
	Before any    `json:"before"`
	After  any    `json:"after"`
}

type DatabaseBatchResult struct {
	Transfer *TransferResult `json:"transfer,omitempty"`
	Samples  []FormulaSample `json:"samples,omitempty"`
	FieldID  string          `json:"fieldID,omitempty"`
	Revision string          `json:"revision"`
	Plan     string          `json:"plan"`
	Changes  []DatabaseDelta `json:"changes"`
	Applied  bool            `json:"applied"`
}

type databaseRecovery struct {
	Progress         *streamProgress    `json:"progress,omitempty"`
	Group            bool               `json:"group,omitempty"`
	Import           bool               `json:"import,omitempty"`
	Execution        *DatabaseExecution `json:"execution,omitempty"`
	FieldID          string             `json:"fieldID,omitempty"`
	OriginalRevision string             `json:"originalRevision"`
	Database         string             `json:"database"`
	Revision         string             `json:"revision"`
	Original         []byte             `json:"original"`
	Changes          []DatabaseDelta    `json:"changes"`
}

// A receipt-only run advances the file revision without changing any cells.
// Keep both sides of the pending replacement valid so a crash before the
// native write cannot strand the previous undo. Never follow a chain.
type receiptRecovery struct {
	Database string `json:"database"`
	Before   string `json:"before"`
	After    string `json:"after"`
	Base     string `json:"base"`
	Digest   string `json:"digest"`
}

func (ref receiptRecovery) digest() string {
	return resourceHash([]byte(ref.Database + ":" + ref.Before + ":" + ref.After + ":" + ref.Base))
}

func recoveryRevision(dir, box, id, revision string) (string, error) {
	path := filepath.Join(dir, revision+".json")
	if _, err := os.Lstat(path); !os.IsNotExist(err) {
		return revision, err
	}
	path = filepath.Join(dir, "receipts-"+id+".json")
	if util.IsSymlinkPath(path) {
		return "", errors.New("invalid receipt recovery path")
	}
	data, err := readKnowledgeData(path, box)
	if os.IsNotExist(err) {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	var ref receiptRecovery
	if json.Unmarshal(data, &ref) != nil || ref.Database != id || !validCheckpointHash(ref.Base) || ref.Digest != ref.digest() {
		return "", errors.New("invalid receipt recovery data")
	}
	if revision != ref.Before && revision != ref.After {
		return "", nil
	}
	return ref.Base, nil
}

func carryReceiptRecovery(dir, box, id, before, after string) error {
	base, err := recoveryRevision(dir, box, id, before)
	if err != nil || base == "" {
		return err
	}
	path := filepath.Join(dir, "receipts-"+id+".json")
	if util.IsSymlinkPath(path) {
		return errors.New("invalid receipt recovery path")
	}
	ref := receiptRecovery{Database: id, Before: before, After: after, Base: base}
	ref.Digest = ref.digest()
	data, err := json.Marshal(ref)
	if err != nil {
		return err
	}
	data, err = knowledgeCrypt(box, data, true)
	if err != nil {
		return err
	}
	return gulu.File.WriteFileSafer(path, data, 0600)
}

func editDatabaseCells(box, id string, b *DatabaseBatch, apply bool) (*DatabaseBatchResult, error) {
	scope := ""
	if IsEncryptedBox(box) {
		scope = box
	}
	raw, err := av.ReadAttributeViewDataInBoxLocked(id, scope)
	if err != nil {
		return nil, err
	}
	if len(raw) == 0 || resourceHash(raw) != b.Revision {
		return nil, av.ErrDatabaseChanged
	}
	db, err := av.DecodeDatabaseForInspection(raw, id)
	if err != nil {
		return nil, err
	}
	var execution *DatabaseExecution
	if b.UndoStream != "" && (!b.Undo || !validCheckpointHash(b.UndoStream)) {
		return nil, errors.New("select a streamed job for undo")
	}
	var progress *streamProgress
	if b.Transfer != nil {
		if b.ActionID != "" || b.Undo || b.Schema != nil || len(b.Changes) != 0 || b.recordRevision != "" {
			return nil, errors.New("review transfers separately")
		}
		if part := b.Transfer.Stream; part != nil {
			if !part.valid() || b.Transfer.Mode != "inspect" && b.Transfer.Mode != "append" {
				return nil, errors.New("invalid streamed append")
			}
			progress, err = loadStreamProgress(box, id, b.Revision, part)
			if err != nil {
				return nil, err
			}
			if b.Transfer.Mode == "append" {
				if err = progress.advance(b.Transfer); err != nil {
					return nil, err
				}
			}
		}
		if b.Transfer.Mode == "export" || b.Transfer.Mode == "inspect" {
			if apply {
				return nil, errors.New("export and inspection are read only")
			}
			result, e := inspectTransfer(db, b)
			if e == nil && progress != nil {
				result.Transfer.Completed = progress.Completed
				if b.Transfer.Stream.Part == progress.Completed+1 {
					rows, err := b.Transfer.parse()
					if err != nil {
						return nil, err
					}
					result.Transfer.Duplicates, err = progress.indexRows(rows[1:], false)
					if err != nil {
						return nil, err
					}
					result.Transfer.PartialIndex = progress.PartialIndex
				}
				if progress.Completed > 0 {
					result.Transfer.Fields = progress.Fields
					result.Transfer.Encoded = progress.Encoded
				}
			}
			return result, e
		}
	}
	if b.ActionID != "" {
		if b.action.ID != b.ActionID || b.Schema != nil || b.Undo || len(b.Changes) != 0 || b.recordRevision != "" {
			return nil, errors.New("review database actions separately")
		}
		if b.action.Trigger == "schedule" {
			if apply && (b.slot == "" || b.action.Disabled) {
				return nil, errors.New("scheduled actions run only on the notebook clock")
			}
			copyBatch := *b
			copyBatch.action.Disabled = false
			b = &copyBatch
		}
		changes, err := b.action.changes(raw, id, b.ItemID)
		if err != nil {
			return nil, err
		}
		if len(changes) == 0 && b.action.Trigger != "schedule" {
			return &DatabaseBatchResult{Revision: b.Revision, Changes: []DatabaseDelta{}}, nil
		}
		copyBatch := *b
		b = &copyBatch
		b.Changes = changes
		execution = &DatabaseExecution{ID: ast.NewNodeID(), ActionID: b.ActionID, Time: time.Now().UTC(), Trigger: b.action.Trigger, Source: b.source, Count: len(changes)}
		execution.Slot = b.slot
	}
	if b.Schema != nil {
		if b.Undo || len(b.Changes) > 0 {
			return nil, errors.New("review schema changes separately")
		}
		if (b.Schema.Action == "create" || b.Schema.Action == "convert") && b.Schema.NewID == "" && !apply {
			b.Schema.NewID = ast.NewNodeID()
		}
	}
	planData, err := json.Marshal([]any{box, id, b.Revision, b.Undo, b.Changes, b.Schema})
	if b.Transfer != nil {
		planData, err = json.Marshal([]any{"transfer-v1", box, id, b.Revision, b.Transfer})
	}
	if execution != nil {
		planData = append(planData, []byte("/action/"+b.ActionID+"/"+b.journal+"/"+b.source)...)
	}
	if b.recordRevision != "" {
		planData = append(planData, []byte("/record/"+b.recordRevision)...)
	}
	if err != nil {
		return nil, err
	}
	res := &DatabaseBatchResult{Revision: b.Revision, Plan: resourceHash(planData), Changes: []DatabaseDelta{}}
	dir := filepath.Join(util.DataDir, box, "storage", "database-recovery")
	if util.IsSymlinkPath(dir) {
		return nil, errors.New("invalid database recovery path")
	}
	var next []byte
	if b.Undo {
		if len(b.Changes) != 0 {
			return nil, errors.New("undo must not contain changes")
		}
		base, err := recoveryRevision(dir, box, id, b.Revision)
		if err != nil {
			return nil, err
		}
		if base == "" {
			return nil, errors.New("no batch to undo at this revision")
		}
		path := filepath.Join(dir, base+".json")
		if util.IsSymlinkPath(path) {
			return nil, errors.New("invalid recovery file")
		}
		data, readErr := os.ReadFile(path)
		if readErr != nil {
			return nil, errors.New("no batch to undo at this revision")
		}
		data, err = knowledgeCrypt(box, data, false)
		if err != nil {
			return nil, err
		}
		var prior databaseRecovery
		if json.Unmarshal(data, &prior) != nil || prior.Database != id || prior.Revision != base || resourceHash(prior.Original) != prior.OriginalRevision {
			return nil, errors.New("invalid database recovery data")
		}
		if b.UndoStream != "" {
			if apply && !b.manage {
				return nil, errors.New("stream rollback requires manage access")
			}
			prior, err = streamRollback(dir, box, id, b.UndoStream, prior, db.GetBlockKey().ID)
			if err != nil {
				return nil, err
			}
			planData, err = json.Marshal([]any{"undo-stream-v1", util.WorkspaceEpoch(), box, id, b.Revision, b.UndoStream, prior.OriginalRevision, prior.Changes})
			if err != nil {
				return nil, err
			}
		}
		next = prior.Original
		if prior.Group {
			return nil, errors.New("review rollback for the entire related import")
		}
		if prior.Import || prior.Progress != nil {
			if prior.Import && apply && !b.manage {
				return nil, errors.New("import rollback requires manage access")
			}
			links, e := nativeDatabaseLinks(box)
			if e != nil {
				return nil, e
			}
			prefix := "record:" + id + ":"
			removed := map[string]bool{}
			for _, d := range prior.Changes {
				removed[prefix+d.ItemID] = true
			}
			for _, link := range links {
				if removed[link.To] && !removed[link.From] {
					return nil, errors.New("another database references these imported rows; review its links first")
				}
			}
		}
		if prior.Execution != nil {
			if apply && !b.manage {
				return nil, errors.New("automation undo requires manage access")
			}
			execution = &DatabaseExecution{ID: ast.NewNodeID(), ActionID: prior.Execution.ActionID, Time: time.Now().UTC(), Trigger: "undo", Source: b.source, Count: len(prior.Changes), UndoOf: prior.Execution.ID}
		} else if base != b.Revision {
			next, err = keepExecutionHistory(next, raw)
			if err != nil {
				return nil, err
			}
		}
		res.FieldID = prior.FieldID
		res.Plan = resourceHash(append(planData, data...))
		for _, d := range prior.Changes {
			res.Changes = append(res.Changes, DatabaseDelta{d.ItemID, d.KeyID, d.After, d.Before})
		}
	} else if execution != nil && len(b.Changes) == 0 {
		next = raw
	} else if b.Transfer != nil {
		next, res.Changes, err = prepareTransfer(raw, db, b.Transfer, apply)
		if err != nil {
			return nil, err
		}
		// Bind interpreted values as well as raw input (notably local
		// dates). New record IDs differ between preview and apply.
		values := make([]any, len(res.Changes))
		for i, d := range res.Changes {
			values[i] = d.After
		}
		interpreted, err := json.Marshal(values)
		if err != nil {
			return nil, err
		}
		res.Plan = resourceHash(append(planData, interpreted...))
	} else if b.Schema != nil {
		next, res.Changes, res.FieldID, err = prepareDatabaseSchema(raw, db, *b.Schema)
		if err != nil {
			return nil, err
		}
	} else {
		next, res.Changes, err = prepareDatabaseCells(raw, db, b.Changes)
		if err != nil {
			return nil, err
		}
	}
	candidate, err := av.DecodeDatabaseForInspection(next, id)
	if err != nil {
		return nil, err
	}
	if err = candidate.ValidateFields(); err != nil {
		return nil, err
	}
	if b.Schema != nil && b.Schema.Formula != "" {
		res.Samples, err = projectDatabaseFormulas(candidate, res.FieldID)
		if err != nil {
			return nil, err
		}
	}
	if apply && res.FieldID != "" && !b.manage {
		return nil, errors.New("schema changes and their undo require manage access")
	}
	if apply && b.Plan != res.Plan {
		return nil, errors.New("preview this exact batch before applying")
	}
	if !apply || len(res.Changes) == 0 && b.slot == "" {
		return res, nil
	}
	if execution != nil {
		next, err = appendExecution(next, raw, *execution)
		if err != nil {
			return nil, err
		}
	}
	revision := resourceHash(next)
	if b.slot != "" && len(res.Changes) == 0 {
		if err = carryReceiptRecovery(dir, box, id, b.Revision, revision); err != nil {
			return nil, err
		}
	}
	if !b.Undo && len(res.Changes) > 0 {
		if err = saveDatabaseRecovery(box, &databaseRecovery{Progress: progress, Execution: execution, FieldID: res.FieldID, OriginalRevision: b.Revision, Database: id, Revision: revision, Original: raw, Changes: res.Changes}); err != nil {
			return nil, err
		}
	}
	if err = av.ReplaceDatabaseLocked(id, scope, raw, next); err != nil {
		return nil, err
	}
	res.Revision, res.Applied = revision, true
	if scope == "" && !b.Undo && b.Schema == nil && b.Transfer == nil {
		advanceFormulaRevision(b.Revision, revision, res.Changes)
	}
	ReloadAttrView(id)
	return res, nil
}

func saveDatabaseRecovery(box string, r *databaseRecovery) error {
	dir := filepath.Join(util.DataDir, box, "storage", "database-recovery")
	if util.IsSymlinkPath(dir) || !validCheckpointHash(r.Revision) {
		return errors.New("invalid database recovery path")
	}
	data, err := json.Marshal(r)
	if err != nil {
		return err
	}
	data, err = knowledgeCrypt(box, data, true)
	if err != nil {
		return err
	}
	if err = os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	path := filepath.Join(dir, r.Revision+".json")
	if util.IsSymlinkPath(path) {
		return errors.New("invalid recovery file")
	}
	return gulu.File.WriteFileSafer(path, data, 0600)
}

func batchValue(v *av.Value) any {
	if v == nil {
		return nil
	}
	switch v.Type {
	case av.KeyTypeNumber:
		if v.Number != nil && v.Number.IsNotEmpty {
			return v.Number.Content
		}
	case av.KeyTypeCheckbox:
		if v.Checkbox != nil {
			return v.Checkbox.Checked
		}
	case av.KeyTypeText:
		if v.Text != nil {
			return v.Text.Content
		}
	case av.KeyTypeEmail:
		if v.Email != nil {
			return v.Email.Content
		}
	case av.KeyTypeURL:
		if v.URL != nil {
			return v.URL.Content
		}
	case av.KeyTypePhone:
		if v.Phone != nil {
			return v.Phone.Content
		}
	case av.KeyTypeSelect, av.KeyTypeMSelect:
		var names []any
		for _, option := range v.MSelect {
			if option != nil {
				names = append(names, option.Content)
			}
		}
		if len(names) > 0 {
			return names
		}
	case av.KeyTypeDate:
		if d := v.Date; d != nil && d.IsNotEmpty {
			value := map[string]any{"start": float64(d.Content), "dateOnly": d.IsNotTime}
			if d.HasEndDate && d.IsNotEmpty2 {
				value["end"] = float64(d.Content2)
			}
			return value
		}
	}
	return nil
}

func batchTimestamp(value any) bool {
	n, ok := value.(float64)
	// Native AV dates reserve zero for an unset date.
	return ok && n != 0 && n >= -62135596800000 && n <= 253402300799999 && math.Trunc(n) == n
}

func validateBatchValue(key *av.Key, c *DatabaseCellChange) bool {
	if c.Clear && c.Value != nil {
		return false
	}
	s, isString := c.Value.(string)
	switch key.Type {
	case av.KeyTypeNumber:
		n, ok := c.Value.(float64)
		return c.Clear || ok && !math.IsNaN(n) && !math.IsInf(n, 0)
	case av.KeyTypeCheckbox:
		_, ok := c.Value.(bool)
		return c.Clear || ok
	case av.KeyTypeText:
		return c.Clear || isString && len(s) <= 65536
	case av.KeyTypePhone:
		return c.Clear || isString && len(s) <= 128 && strings.TrimSpace(s) == s && strings.IndexFunc(s, unicode.IsDigit) >= 0 && strings.IndexFunc(s, unicode.IsControl) < 0
	case av.KeyTypeEmail:
		if c.Clear {
			return true
		}
		a, err := mail.ParseAddress(s)
		return err == nil && a.Address == s && len(s) <= 320
	case av.KeyTypeURL:
		if c.Clear {
			return true
		}
		u, err := url.Parse(s)
		return err == nil && (u.Scheme == "https" || u.Scheme == "http") && u.Hostname() != "" && u.User == nil && len(s) <= 8192 && strings.IndexFunc(s, unicode.IsSpace) < 0
	case av.KeyTypeSelect, av.KeyTypeMSelect:
		if c.Clear {
			return true
		}
		options, ok := c.Value.([]any)
		if !ok || len(options) == 0 || len(options) > len(key.Options) || key.Type == av.KeyTypeSelect && len(options) != 1 {
			return false
		}
		counts := map[string]int{}
		for _, opt := range key.Options {
			if opt != nil {
				counts[opt.Name]++
			}
		}
		for _, o := range options {
			name, ok := o.(string)
			if !ok || counts[name] != 1 {
				return false
			}
			delete(counts, name)
		}
		return true
	case av.KeyTypeDate:
		if c.Clear {
			return true
		}
		d, ok := c.Value.(map[string]any)
		if !ok || !batchTimestamp(d["start"]) {
			return false
		}
		for k := range d {
			if k != "start" && k != "end" && k != "dateOnly" {
				return false
			}
		}
		if end, exists := d["end"]; exists && (!batchTimestamp(end) || end.(float64) < d["start"].(float64)) {
			return false
		}
		if _, exists := d["dateOnly"]; !exists {
			copy := map[string]any{"dateOnly": false}
			for k, v := range d {
				copy[k] = v
			}
			c.Value = copy
			return true
		}
		_, ok = d["dateOnly"].(bool)
		return ok
	}
	return false
}

func batchOptions(key *av.Key, old json.RawMessage, names []any) (json.RawMessage, error) {
	var prior []map[string]json.RawMessage
	if old != nil && json.Unmarshal(old, &prior) != nil {
		return nil, errors.New("invalid stored options")
	}
	byName := map[string]map[string]json.RawMessage{}
	for _, option := range prior {
		var name string
		if json.Unmarshal(option["content"], &name) != nil || byName[name] != nil {
			return nil, errors.New("ambiguous stored option")
		}
		byName[name] = option
	}
	colors := map[string]string{}
	for _, opt := range key.Options {
		if opt != nil {
			colors[opt.Name] = opt.Color
		}
	}
	var next []map[string]json.RawMessage
	for _, item := range names {
		name := item.(string)
		option := byName[name]
		if option == nil {
			option = map[string]json.RawMessage{}
		}
		option["content"], _ = json.Marshal(name)
		option["color"], _ = json.Marshal(colors[name])
		next = append(next, option)
	}
	return json.Marshal(next)
}

// Patch selected scalar payloads and their record clocks. Keep unrelated native JSON, including
// future field types and exact numeric IDs, out of the typed re-encoder.
func prepareDatabaseCells(raw []byte, db *av.AttributeView, changes []DatabaseCellChange) ([]byte, []DatabaseDelta, error) {
	if len(changes) == 0 || len(changes) > 10000 {
		return nil, nil, errors.New("select 1 to 10000 cells")
	}
	type object = map[string]json.RawMessage
	var root object
	var columns []object
	if json.Unmarshal(raw, &root) != nil || json.Unmarshal(root["keyValues"], &columns) != nil || len(columns) != len(db.KeyValues) {
		return nil, nil, errors.New("invalid database columns")
	}
	keys := map[string]int{}
	rows := map[string]*av.Value{}
	for i, col := range db.KeyValues {
		if col == nil || col.Key == nil {
			return nil, nil, errors.New("invalid column")
		}
		if _, exists := keys[col.Key.ID]; exists {
			return nil, nil, errors.New("duplicate field ID")
		}
		keys[col.Key.ID] = i
		if col.Key.Type == av.KeyTypeBlock {
			for _, row := range col.Values {
				if row == nil || rows[row.BlockID] != nil {
					return nil, nil, errors.New("ambiguous row identity")
				}
				rows[row.BlockID] = row
			}
		}
	}
	grouped := map[int][]DatabaseCellChange{}
	seen := map[[2]string]bool{}
	for _, c := range changes {
		i, ok := keys[c.KeyID]
		cell := [2]string{c.KeyID, c.ItemID}
		if !ok || rows[c.ItemID] == nil || !ast.IsNodeIDPattern(c.ItemID) || seen[cell] {
			return nil, nil, fmt.Errorf("unknown or repeated cell %s/%s", c.ItemID, c.KeyID)
		}
		seen[cell] = true
		key := db.KeyValues[i].Key
		if key.Formula != "" {
			return nil, nil, errors.New("computed fields are read-only")
		}
		if !validateBatchValue(key, &c) {
			return nil, nil, fmt.Errorf("expected %s or explicit clear for %s", key.Type, c.KeyID)
		}
		grouped[i] = append(grouped[i], c)
	}
	now := time.Now().UnixMilli()
	deltas := []DatabaseDelta{}
	for i, col := range db.KeyValues {
		if len(grouped[i]) == 0 {
			continue
		}
		var values []object
		if len(col.Values) > 0 && json.Unmarshal(columns[i]["values"], &values) != nil {
			return nil, nil, errors.New("invalid cell data")
		}
		indices := map[string]int{}
		for j, v := range col.Values {
			if v == nil || indices[v.BlockID] != 0 {
				return nil, nil, errors.New("ambiguous cell identity")
			}
			indices[v.BlockID] = j + 1
		}
		for _, c := range grouped[i] {
			pos := indices[c.ItemID] - 1
			var before any
			var cell object
			if pos >= 0 {
				if col.Values[pos].Type != col.Key.Type {
					return nil, nil, errors.New("stored cell type does not match field")
				}
				before = batchValue(col.Values[pos])
				cell = values[pos]
			}
			if reflect.DeepEqual(before, c.Value) {
				continue
			}
			deltas = append(deltas, DatabaseDelta{c.ItemID, c.KeyID, before, c.Value})
			if c.Clear {
				values[pos] = nil
				continue
			}
			if pos < 0 {
				v := av.Value{ID: ast.NewNodeID(), KeyID: c.KeyID, BlockID: c.ItemID, Type: col.Key.Type, CreatedAt: now, IsDetached: rows[c.ItemID].IsDetached}
				data, _ := json.Marshal(v)
				if err := json.Unmarshal(data, &cell); err != nil {
					return nil, nil, err
				}
				values = append(values, cell)
			}
			name := string(col.Key.Type)
			cell["updatedAt"], _ = json.Marshal(now)
			if names, ok := c.Value.([]any); ok {
				options, err := batchOptions(col.Key, cell["mSelect"], names)
				if err != nil {
					return nil, nil, err
				}
				cell["mSelect"] = options
				continue
			}
			var payload object
			if data := cell[name]; data != nil && json.Unmarshal(data, &payload) != nil {
				return nil, nil, errors.New("invalid stored cell")
			}
			if payload == nil {
				payload = object{}
			}
			switch x := c.Value.(type) {
			case map[string]any:
				end, hasEnd := x["end"].(float64)
				date := av.NewFormattedValueDate(int64(x["start"].(float64)), int64(end), av.DateFormatNone, x["dateOnly"].(bool), hasEnd)
				date.IsNotEmpty2 = hasEnd
				data, _ := json.Marshal(date)
				if err := json.Unmarshal(data, &payload); err != nil {
					return nil, nil, err
				}
			case float64:
				data, err := json.Marshal(av.NewFormattedValueNumber(x, col.Key.NumberFormat))
				if err != nil {
					return nil, nil, err
				}
				if err = json.Unmarshal(data, &payload); err != nil {
					return nil, nil, err
				}
			case bool:
				payload["checked"], _ = json.Marshal(x)
			case string:
				payload["content"], _ = json.Marshal(x)
			}
			cell[name], _ = json.Marshal(payload)
		}
		kept := values[:0]
		for _, v := range values {
			if v != nil {
				kept = append(kept, v)
			}
		}
		columns[i]["values"], _ = json.Marshal(kept)
	}
	if len(deltas) == 0 {
		return raw, deltas, nil
	}
	// Native edits advance both the membership clock and the block timestamp
	// used by detached calendars. Bound documents keep their own source clock.
	touched := make(map[string]bool, len(deltas))
	for _, delta := range deltas {
		touched[delta.ItemID] = true
	}
	stamp, _ := json.Marshal(now)
	for i, col := range db.KeyValues {
		if col.Key.Type != av.KeyTypeBlock {
			continue
		}
		var values []json.RawMessage
		if json.Unmarshal(columns[i]["values"], &values) != nil || len(values) != len(col.Values) {
			return nil, nil, errors.New("invalid record timestamps")
		}
		for j, row := range col.Values {
			if !touched[row.BlockID] {
				continue
			}
			var entry, block object
			if err := json.Unmarshal(values[j], &entry); err != nil {
				return nil, nil, err
			}
			clock := av.Value{CreatedAt: row.CreatedAt}
			clock.SetUpdatedAt(now)
			entry["updatedAt"], _ = json.Marshal(clock.UpdatedAt)
			if row.Block != nil {
				if err := json.Unmarshal(entry["block"], &block); err != nil {
					return nil, nil, err
				}
				block["updated"] = stamp
				entry["block"], _ = json.Marshal(block)
			}
			values[j], _ = json.Marshal(entry)
		}
		columns[i]["values"], _ = json.Marshal(values)
	}
	root["keyValues"], _ = json.Marshal(columns)
	if err := patchBatchGroups(root, db, deltas); err != nil {
		return nil, nil, err
	}
	next, err := json.Marshal(root)
	return next, deltas, err
}

// Native grouped views persist membership separately from the cells. Patch only
// those lists so manual order, group IDs and unknown view properties survive.
func patchBatchGroups(root map[string]json.RawMessage, db *av.AttributeView, deltas []DatabaseDelta) error {
	type object = map[string]json.RawMessage
	var views []object
	var updated av.AttributeView
	fields := map[string]bool{}
	for _, delta := range deltas {
		fields[delta.KeyID] = true
	}
	for i, view := range db.Views {
		if view == nil || len(view.Groups) == 0 || !view.IsGroupView() || !fields[view.Group.Field] {
			continue
		}
		if views == nil && (json.Unmarshal(root["views"], &views) != nil || len(views) != len(db.Views) ||
			json.Unmarshal(root["keyValues"], &updated.KeyValues) != nil) {
			return errors.New("invalid database views")
		}
		reconciled := reconcileValueGroups(&updated, view)
		if reconciled == nil {
			continue
		}
		var groups []object
		if json.Unmarshal(views[i]["groups"], &groups) != nil || len(groups) != len(view.Groups) {
			return errors.New("invalid database groups")
		}
		for j, group := range reconciled {
			if j < len(view.Groups) {
				groups[j]["groupItemIds"], _ = json.Marshal(group.GroupItemIDs)
				continue
			}
			data, err := json.Marshal(group)
			if err != nil {
				return err
			}
			var entry object
			if err = json.Unmarshal(data, &entry); err != nil {
				return err
			}
			groups = append(groups, entry)
		}
		views[i]["groups"], _ = json.Marshal(groups)
	}
	if views != nil {
		root["views"], _ = json.Marshal(views)
	}
	return nil
}
