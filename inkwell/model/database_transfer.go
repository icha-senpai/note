// Scribli - Refactor your thinking
// SPDX-License-Identifier: AGPL-3.0-or-later

package model

import (
	"encoding/csv"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"math/big"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/icha-senpai/note/inkwell/av"
	"github.com/icha-senpai/note/third_party/forks/lute/ast"
)

type DatabaseTransfer struct {
	AllowDuplicate   bool        `json:"allowDuplicate,omitempty"`
	Stream           *ImportPart `json:"stream,omitempty"`
	IncludeFormulas  bool        `json:"includeFormulas,omitempty"`
	IncludeRelations bool        `json:"includeRelations,omitempty"`
	Mode             string      `json:"mode"`
	Format           string      `json:"format"`
	Data             string      `json:"data,omitempty"`
	Match            string      `json:"match,omitempty"`
	Fields           []string    `json:"fields,omitempty"`
	ClearBlank       bool        `json:"clearBlank,omitempty"`
	Encoded          bool        `json:"encoded,omitempty"`
}

type TransferResult struct {
	Duplicates   int      `json:"duplicates,omitempty"`
	PartialIndex bool     `json:"partialIndex,omitempty"`
	Encoded      bool     `json:"encoded,omitempty"`
	Completed    int      `json:"completed,omitempty"`
	Headers      []string `json:"headers"`
	Fields       []string `json:"fields"`
	Rows         int      `json:"rows"`
	Data         string   `json:"data,omitempty"`
}

const transferSize = 8 << 20

func (q *DatabaseTransfer) delimiter() (rune, error) {
	switch q.Format {
	case "csv":
		return ',', nil
	case "tsv":
		return '\t', nil
	}
	return 0, errors.New("choose csv or tsv")
}

func (q *DatabaseTransfer) parse() ([][]string, error) {
	if q.IncludeFormulas || q.IncludeRelations {
		return nil, errors.New("formula and relationship snapshots are export only")
	}
	comma, err := q.delimiter()
	if err != nil {
		return nil, err
	}
	if len(q.Data) > transferSize || !utf8.ValidString(q.Data) || strings.ContainsRune(q.Data, 0) {
		return nil, errors.New("expected UTF-8 input up to 8 MiB")
	}
	r := csv.NewReader(strings.NewReader(strings.TrimPrefix(q.Data, "\ufeff")))
	r.Comma = comma
	var rows [][]string
	for {
		row, err := r.Read()
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, err
		}
		if len(row) > 256 || len(rows) > 10000 || len(rows)*len(row) > 500000 {
			return nil, errors.New("transfer exceeds row or column limits")
		}
		rows = append(rows, row)
	}
	if len(rows) < 2 {
		return nil, errors.New("include a header and at least one record")
	}
	return rows, nil
}

// Escape spreadsheet expressions and literal escape prefixes reversibly.
func transferText(value string) string {
	if value == "" || strings.HasPrefix(value, "'") || strings.ContainsAny(value, "\r\n") || strings.TrimSpace(value) != value || strings.ContainsAny(value[:1], "=+-@") {
		raw, _ := json.Marshal(value)
		return "'" + string(raw)
	}
	return value
}

func transferValue(key *av.Key, text string, encoded bool) (any, error) {
	switch key.Type {
	case av.KeyTypeNumber:
		n, err := strconv.ParseFloat(text, 64)
		if err != nil || len(text) > 128 || !json.Valid([]byte(text)) || math.Abs(n) > 9007199254740991 {
			return nil, errors.New("expected an unambiguous decimal number")
		}
		if text != strconv.FormatFloat(n, 'g', -1, 64) {
			if i := strings.IndexAny(text, "eE"); i >= 0 && len(text[i+1:]) > 4 {
				return nil, errors.New("invalid decimal exponent")
			}
			input, ok := new(big.Rat).SetString(text)
			rounded, _ := new(big.Rat).SetString(strconv.FormatFloat(n, 'g', -1, 64))
			if !ok || input.Cmp(rounded) != 0 {
				return nil, errors.New("number would lose precision")
			}
		}
		return n, nil
	case av.KeyTypeCheckbox:
		switch strings.ToLower(text) {
		case "true", "1":
			return true, nil
		case "false", "0":
			return false, nil
		}
		return nil, errors.New("expected true, false, 1 or 0")
	case av.KeyTypeDate:
		if d, err := time.ParseInLocation(time.DateOnly, text, time.Local); err == nil && d.Format(time.DateOnly) == text {
			return map[string]any{"start": float64(d.UnixMilli()), "dateOnly": true}, nil
		}
		for _, layout := range []string{time.DateTime, "2006-01-02T15:04:05", time.RFC3339} {
			d, err := time.ParseInLocation(layout, text, time.Local)
			if err == nil && len(text) >= 19 && d.Nanosecond()%1000000 == 0 && d.Format(time.DateTime) == strings.Replace(text[:19], "T", " ", 1) {
				return map[string]any{"start": float64(d.UnixMilli()), "dateOnly": false}, nil
			}
		}
		var date map[string]any
		if json.Unmarshal([]byte(text), &date) != nil {
			return nil, errors.New("expected YYYY-MM-DD, a date-time with seconds, or date JSON")
		}
		return date, nil
	case av.KeyTypeSelect, av.KeyTypeMSelect:
		if !encoded && !strings.HasPrefix(text, "[") {
			return []any{text}, nil
		}
		var options []any
		if json.Unmarshal([]byte(text), &options) != nil {
			return nil, errors.New("expected a JSON array of options")
		}
		return options, nil
	default:
		if encoded && strings.HasPrefix(text, "'") {
			var value string
			if !strings.HasPrefix(text, "'\"") || json.Unmarshal([]byte(text[1:]), &value) != nil {
				return nil, errors.New("invalid escaped text")
			}
			return value, nil
		}
		return text, nil
	}
}

func transferColumns(db *av.AttributeView) (*av.KeyValues, map[string]*av.KeyValues, error) {
	cols := map[string]*av.KeyValues{}
	var primary *av.KeyValues
	for _, c := range db.KeyValues {
		if c == nil || c.Key == nil || c.Key.ID == "" || cols[c.Key.ID] != nil {
			return nil, nil, errors.New("invalid column identity")
		}
		if c.Key.Type == av.KeyTypeBlock {
			if primary != nil {
				return nil, nil, errors.New("ambiguous primary column")
			}
			primary = c
		}
		cols[c.Key.ID] = c
	}
	if primary == nil {
		return nil, nil, errors.New("missing primary field")
	}
	seen := map[string]bool{}
	for _, row := range primary.Values {
		if row == nil || row.Block == nil || !ast.IsNodeIDPattern(row.BlockID) || seen[row.BlockID] {
			return nil, nil, errors.New("invalid record identity")
		}
		seen[row.BlockID] = true
	}
	return primary, cols, nil
}

func snapshotHeader(header string) bool {
	parts := strings.SplitN(header, ":", 4)
	return len(parts) == 4 && parts[0] == "scribli" && (parts[1] == "formula" || parts[1] == "error" || parts[1] == "links") && ast.IsNodeIDPattern(parts[2])
}

func transferHeader(name string) string {
	if snapshotHeader(name) {
		raw, _ := json.Marshal(name)
		return "'" + string(raw)
	}
	return transferText(name)
}

// Export stored destinations, not cached display values or linked notebook contents.
func transferLinks(key *av.Key, v *av.Value) (string, error) {
	if v.Relation == nil || len(v.Relation.BlockIDs) == 0 {
		return "[]", nil
	}
	if key.Relation == nil || !ast.IsNodeIDPattern(key.Relation.AvID) {
		return "", errors.New("missing relationship database ID")
	}
	links := make([]string, 0, len(v.Relation.BlockIDs))
	for _, id := range v.Relation.BlockIDs {
		if !ast.IsNodeIDPattern(id) {
			return "", errors.New("invalid linked record ID")
		}
		links = append(links, "record:"+key.Relation.AvID+":"+id)
	}
	data, err := json.Marshal(links)
	return string(data), err
}

func inspectTransfer(db *av.AttributeView, b *DatabaseBatch) (*DatabaseBatchResult, error) {
	q := b.Transfer
	comma, err := q.delimiter()
	if err != nil {
		return nil, err
	}
	primary, _, err := transferColumns(db)
	if err != nil {
		return nil, err
	}
	t := &TransferResult{}
	result := &DatabaseBatchResult{Revision: b.Revision, Transfer: t, Changes: []DatabaseDelta{}}
	if q.Mode == "inspect" {
		rows, err := q.parse()
		if err != nil {
			return nil, err
		}
		t.Headers, t.Rows = rows[0], len(rows)-1
		for _, name := range t.Headers {
			if snapshotHeader(name) {
				t.Fields = append(t.Fields, "")
				continue
			}
			var ids []string
			if name == "itemID" {
				ids = append(ids, "itemID")
			}
			if name == "title" {
				ids = append(ids, "title")
			}
			for _, c := range db.KeyValues {
				if recordScalar(c.Key) && c.Key.Formula == "" && (transferHeader(c.Key.Name) == name || c.Key.ID == name) {
					ids = append(ids, c.Key.ID)
				}
			}
			if len(ids) == 1 {
				t.Fields = append(t.Fields, ids[0])
			} else {
				t.Fields = append(t.Fields, "")
			}
		}
		return result, nil
	}
	if q.IncludeFormulas {
		if _, err = projectDatabaseFormulas(db, ""); err != nil {
			return nil, err
		}
	}
	t.Rows = len(primary.Values)
	t.Headers = []string{"itemID", "title"}
	t.Fields = []string{"itemID", "title"}
	type column struct {
		cells   map[string]string
		missing string
	}
	var values []column
	for _, col := range db.KeyValues {
		formula := col.Key.Formula != ""
		relation := col.Key.Type == av.KeyTypeRelation
		header, field, missing := transferHeader(col.Key.Name), col.Key.ID, ""
		var failures map[string]string
		switch {
		case formula && q.IncludeFormulas:
			header, field = "scribli:formula:"+field+":"+header, ""
			failures = map[string]string{}
		case relation && q.IncludeRelations:
			header, field, missing = "scribli:links:"+field+":"+header, "", "[]"
		case formula || !recordScalar(col.Key):
			continue
		}
		t.Headers = append(t.Headers, header)
		t.Fields = append(t.Fields, field)
		cells := map[string]string{}
		for _, v := range col.Values {
			if v == nil || v.Type != col.Key.Type {
				return nil, errors.New("invalid database value")
			}
			if _, ok := cells[v.BlockID]; ok {
				return nil, errors.New("ambiguous database cell")
			}
			if relation {
				cells[v.BlockID], err = transferLinks(col.Key, v)
				if err != nil {
					return nil, err
				}
				continue
			}
			if formula && v.FormulaError != "" {
				failures[v.BlockID] = transferText(v.FormulaError)
				cells[v.BlockID] = ""
				continue
			}
			val := batchValue(v)
			switch x := val.(type) {
			case nil:
				cells[v.BlockID] = ""
			case string:
				cells[v.BlockID] = transferText(x)
			default:
				data, err := json.Marshal(x)
				if err != nil {
					return nil, err
				}
				cells[v.BlockID] = string(data)
			}
		}
		values = append(values, column{cells, missing})
		if formula {
			t.Headers = append(t.Headers, "scribli:error:"+col.Key.ID+":"+transferText(col.Key.Name))
			t.Fields = append(t.Fields, "")
			values = append(values, column{cells: failures})
		}
	}
	var buf strings.Builder
	w := csv.NewWriter(&buf)
	w.Comma = comma
	if err = w.Write(t.Headers); err != nil {
		return nil, err
	}
	for _, row := range primary.Values {
		line := []string{row.BlockID, transferText(row.Block.Content)}
		for _, col := range values {
			value, ok := col.cells[row.BlockID]
			if !ok {
				value = col.missing
			}
			line = append(line, value)
		}
		if err = w.Write(line); err != nil {
			return nil, err
		}
		if buf.Len() > transferSize {
			return nil, errors.New("export exceeds 8 MiB")
		}
	}
	w.Flush()
	if err = w.Error(); err != nil {
		return nil, err
	}
	if buf.Len() > transferSize {
		return nil, errors.New("export exceeds 8 MiB")
	}
	t.Data = buf.String()
	return result, nil
}

func prepareTransfer(raw []byte, db *av.AttributeView, q *DatabaseTransfer, apply bool) ([]byte, []DatabaseDelta, error) {
	rows, err := q.parse()
	if err != nil {
		return nil, nil, err
	}
	primary, cols, err := transferColumns(db)
	if err != nil {
		return nil, nil, err
	}
	create := q.Mode == "append"
	if !create && q.Mode != "update" || len(rows[0]) != len(q.Fields) {
		return nil, nil, errors.New("choose append or update and map each column")
	}
	positions := map[string]int{}
	for i, id := range q.Fields {
		if id == "" {
			continue
		}
		if snapshotHeader(rows[0][i]) {
			return nil, nil, errors.New("ignore read-only snapshot columns when importing")
		}
		if _, ok := positions[id]; ok {
			return nil, nil, errors.New("duplicate mapped field")
		}
		positions[id] = i
		if id == "itemID" || id == "title" {
			continue
		}
		if c := cols[id]; c == nil || !recordScalar(c.Key) || c.Key.Formula != "" {
			return nil, nil, errors.New("map writable scalar fields only")
		}
	}
	title, hasTitle := positions["title"]
	match, hasMatch := positions[q.Match]
	if create && (!hasTitle || q.Match != "") || !create && (!hasMatch || q.Match == "title") {
		return nil, nil, errors.New("append needs a title; update needs an ID or matching field")
	}
	index := map[any]string{}
	ids := map[string]bool{}
	for _, row := range primary.Values {
		ids[row.BlockID] = true
		index[row.BlockID] = row.BlockID
	}
	if !create && q.Match != "itemID" {
		c := cols[q.Match]
		if c == nil || c.Key.Type != av.KeyTypeNumber && c.Key.Type != av.KeyTypeText && c.Key.Type != av.KeyTypeEmail {
			return nil, nil, errors.New("match by ID, text, email or number")
		}
		index = map[any]string{}
		for _, v := range c.Values {
			if v == nil || v.Type != c.Key.Type {
				return nil, nil, errors.New("invalid match field")
			}
			x := batchValue(v)
			if x == nil || x == "" {
				continue
			}
			if index[x] != "" || !ids[v.BlockID] {
				return nil, nil, errors.New("match field is not unique")
			}
			index[x] = v.BlockID
		}
	}
	var changes []DatabaseCellChange
	var added []DatabaseDelta
	seen := map[string]bool{}
	for n, row := range rows[1:] {
		var item string
		if create {
			value, err := transferValue(&av.Key{Type: av.KeyTypeText}, row[title], q.Encoded)
			if err != nil || strings.TrimSpace(value.(string)) == "" || len(value.(string)) > 65536 {
				return nil, nil, fmt.Errorf("invalid title at row %d", n+2)
			}
			item = ast.NewNodeID()
			if ids[item] {
				return nil, nil, errors.New("new row ID conflict")
			}
			added = append(added, DatabaseDelta{item, primary.Key.ID, nil, value})
		} else {
			var key any = row[match]
			if q.Match != "itemID" {
				key, err = transferValue(cols[q.Match].Key, row[match], q.Encoded)
				if err != nil {
					return nil, nil, fmt.Errorf("invalid match at row %d: %w", n+2, err)
				}
			}
			item = index[key]
			if !ids[item] {
				return nil, nil, fmt.Errorf("no matching record at row %d", n+2)
			}
			if i, ok := positions["itemID"]; ok && row[i] != "" && row[i] != item {
				return nil, nil, fmt.Errorf("conflicting record ID at row %d", n+2)
			}
		}
		if seen[item] {
			return nil, nil, fmt.Errorf("duplicate record at row %d", n+2)
		}
		seen[item] = true
		for i, id := range q.Fields {
			if id == "" || id == "title" || id == "itemID" || id == q.Match {
				continue
			}
			c := DatabaseCellChange{ItemID: item, KeyID: id}
			if row[i] == "" {
				if create || !q.ClearBlank {
					continue
				}
				c.Clear = true
			} else {
				c.Value, err = transferValue(cols[id].Key, row[i], q.Encoded)
				if err != nil || !validateBatchValue(cols[id].Key, &c) {
					return nil, nil, fmt.Errorf("invalid %s at row %d, column %d", cols[id].Key.Type, n+2, i+1)
				}
			}
			changes = append(changes, c)
			if len(changes)+len(added) > 10000 {
				return nil, nil, errors.New("import exceeds 10000 cells")
			}
		}
	}
	if len(added)+len(changes) > 10000 {
		return nil, nil, errors.New("import exceeds 10000 cells")
	}
	if create {
		raw, err = appendTransferRows(raw, db, primary, added)
		if err != nil {
			return nil, nil, err
		}
	}
	var deltas []DatabaseDelta
	if len(changes) > 0 {
		raw, deltas, err = prepareDatabaseCells(raw, db, changes)
		if err != nil {
			return nil, nil, err
		}
	}
	if create && !apply {
		// Preview identifies new rows by input position. Real IDs are
		// allocated at apply and never taken from an imported file.
		refs := map[string]string{}
		for i, d := range added {
			refs[d.ItemID] = fmt.Sprintf("row:%d", i+2)
			added[i].ItemID = refs[d.ItemID]
		}
		for i := range deltas {
			deltas[i].ItemID = refs[deltas[i].ItemID]
		}
	}
	return raw, append(added, deltas...), nil
}

func appendTransferRows(raw []byte, db *av.AttributeView, primary *av.KeyValues, added []DatabaseDelta) ([]byte, error) {
	type object = map[string]json.RawMessage
	var root object
	var columns, views []object
	if json.Unmarshal(raw, &root) != nil || json.Unmarshal(root["keyValues"], &columns) != nil || json.Unmarshal(root["views"], &views) != nil || len(views) != len(db.Views) {
		return nil, errors.New("invalid database structure")
	}
	now := time.Now().UnixMilli()
	for i, c := range db.KeyValues {
		if c != primary {
			continue
		}
		var values []json.RawMessage
		if len(c.Values) > 0 && json.Unmarshal(columns[i]["values"], &values) != nil {
			return nil, errors.New("invalid primary values")
		}
		for _, d := range added {
			v := &av.Value{ID: ast.NewNodeID(), KeyID: d.KeyID, BlockID: d.ItemID, Type: av.KeyTypeBlock, IsDetached: true, CreatedAt: now, UpdatedAt: now, Block: &av.ValueBlock{Content: d.After.(string), Created: now, Updated: now}}
			data, err := json.Marshal(v)
			if err != nil {
				return nil, err
			}
			values = append(values, data)
			c.Values = append(c.Values, v)
		}
		columns[i]["values"], _ = json.Marshal(values)
	}
	for i, v := range db.Views {
		if v == nil || views[i] == nil {
			return nil, errors.New("invalid database view")
		}
		if len(v.ItemIDs) == 0 && len(primary.Values) > len(added) {
			continue
		}
		for _, d := range added {
			v.ItemIDs = append(v.ItemIDs, d.ItemID)
		}
		views[i]["itemIds"], _ = json.Marshal(v.ItemIDs)
	}
	root["keyValues"], _ = json.Marshal(columns)
	root["views"], _ = json.Marshal(views)
	return json.Marshal(root)
}
