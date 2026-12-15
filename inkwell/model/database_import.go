// Scribli contributors. SPDX-License-Identifier: AGPL-3.0-or-later

package model

import (
	"encoding/csv"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/icha-senpai/note/inkwell/av"
)

type TableImport struct {
	notionView     *notionProjection
	cardPages      map[string]string
	Stream         *ImportPart `json:"stream,omitempty"`
	LiveFormulas   bool        `json:"liveFormulas,omitempty"`
	properties     bool
	AllTables      bool           `json:"allTables,omitempty"`
	Tables         []importSource `json:"tables,omitempty"`
	Relations      []importJoin   `json:"relations,omitempty"`
	Links          []ImportLink   `json:"links,omitempty"`
	AllowDuplicate bool           `json:"allowDuplicate,omitempty"`
	Profile        string         `json:"profile,omitempty"`
	ListSheets     bool           `json:"listSheets,omitempty"`
	GenerateTitles bool           `json:"generateTitles,omitempty"`
	Format         string         `json:"format"`
	Data           string         `json:"data"`
	Sheet          string         `json:"sheet,omitempty"`
	NoHeader       bool           `json:"noHeader,omitempty"`
	Inspect        bool           `json:"inspect,omitempty"`
	Columns        []ImportColumn `json:"columns,omitempty"`
}

type ImportReceipt struct {
	Stream         *ImportPart    `json:"stream,omitempty"`
	Group          bool           `json:"group,omitempty"`
	Document       string         `json:"document"`
	Database       string         `json:"database"`
	Revision       string         `json:"revision"`
	Digest         string         `json:"digest"`
	Name           string         `json:"name"`
	Time           time.Time      `json:"time"`
	Rows           int            `json:"rows"`
	Format         string         `json:"format"`
	Profile        string         `json:"profile,omitempty"`
	Columns        []ImportColumn `json:"columns,omitempty"`
	Headers        []string       `json:"headers,omitempty"`
	GenerateTitles bool           `json:"generateTitles,omitempty"`
}

func importDigest(q *TableImport) string {
	if q.AllTables {
		tables := slices.Clone(q.Tables)
		for i := range tables {
			tables[i].Columns = nil
		}
		raw, _ := json.Marshal([]any{q.Format, tables, q.Data})
		return resourceHash(raw)
	}
	raw, _ := json.Marshal([]any{q.Format, q.Sheet, q.NoHeader, resourceHash([]byte(q.Data))})
	return resourceHash(raw)
}

type ImportColumn struct {
	Name string `json:"name"`
	Type string `json:"type"`
}

type ImportSummary struct {
	CachedColumns []int                   `json:"cachedColumns,omitempty"`
	NumberFormats map[int]av.NumberFormat `json:"numberFormats,omitempty"`
	sqlFields     []sqliteField
	Formulas      []importFormula `json:"formulas,omitempty"`
	formulaCells  map[int][]sheetFormula
	Tables        []importTableInfo `json:"tables,omitempty"`
	Relations     []importJoin      `json:"relations,omitempty"`
	foreign       []importJoin
	options       map[int][]string
	kinds         []string
	Links         []string       `json:"links,omitempty"`
	Duplicates    int            `json:"duplicates"`
	Headers       []string       `json:"headers,omitempty"`
	Sheets        []string       `json:"sheets,omitempty"`
	Columns       []ImportColumn `json:"columns,omitempty"`
	Rows          int            `json:"rows"`
	Sample        [][]string     `json:"sample,omitempty"`
	CSV           string         `json:"csv,omitempty"`
}

// Keep JSON numbers as written, and use first-seen key order across records.
func importJSON(data string) ([][]string, error) {
	dec := json.NewDecoder(strings.NewReader(data))
	dec.UseNumber()
	token, err := dec.Token()
	if err != nil || token != json.Delim('[') {
		return nil, errors.New("expected a JSON array of objects")
	}
	index := map[string]int{}
	rows := [][]string{nil}
	for dec.More() {
		if token, err = dec.Token(); err != nil || token != json.Delim('{') || len(rows) > 10000 {
			return nil, fmt.Errorf("expected an object at record %d (maximum 10000)", len(rows))
		}
		seen := map[string]bool{}
		row := make([]string, len(index))
		for dec.More() {
			key, err := dec.Token()
			name, ok := key.(string)
			if err != nil || !ok || seen[name] {
				return nil, fmt.Errorf("invalid or duplicate JSON key in record %d", len(rows))
			}
			seen[name] = true
			i, found := index[name]
			if !found {
				i = len(index)
				if i >= 256 {
					return nil, errors.New("too many JSON fields")
				}
				index[name] = i
				rows[0] = append(rows[0], name)
				row = append(row, "")
			}
			var raw json.RawMessage
			if err = dec.Decode(&raw); err != nil {
				return nil, err
			}
			if raw[0] == '"' {
				if err = json.Unmarshal(raw, &row[i]); err != nil {
					return nil, err
				}
			} else if string(raw) != "null" {
				row[i] = string(raw)
			}
		}
		if _, err = dec.Token(); err != nil {
			return nil, err
		}
		if len(rows)*len(index) > 500000 {
			return nil, errors.New("too many JSON cells")
		}
		rows = append(rows, row)
	}
	if _, err = dec.Token(); err != nil || dec.Decode(new(any)) != io.EOF {
		return nil, errors.New("invalid JSON ending")
	}
	return rows, nil
}

func (q *TableImport) read(out *ImportSummary) ([][]string, error) {
	data := strings.TrimPrefix(q.Data, "\ufeff")
	if q.Format == "sqlite" {
		return readSQLite(q, out)
	}
	if q.Format == "xlsx" {
		return importWorkbook(data, q.Sheet, q.ListSheets, out)
	}
	if len(data) > transferSize || !utf8.ValidString(data) || strings.ContainsRune(data, 0) {
		return nil, errors.New("expected UTF-8 input up to 8 MiB")
	}
	if q.Format == "trello" {
		rows, err := readTrello(data, out)
		if err == nil && len(q.cardPages) > 0 {
			out.kinds = append(out.kinds, "text")
			for i, row := range rows {
				row = append(row, make([]string, len(out.kinds)-len(row))...)
				if i == 0 {
					row[len(row)-1] = "Card page"
				} else {
					row[len(row)-1] = q.cardPages[row[7]]
				}
				rows[i] = row
			}
		}
		return rows, err
	}
	if q.Format == "json" {
		if q.NoHeader {
			return nil, errors.New("JSON keys supply headers")
		}
		return importJSON(data)
	}
	sep := map[string]rune{"csv": ',', "tsv": '\t', "semicolon": ';', "pipe": '|'}[q.Format]
	if sep == 0 {
		return nil, errors.New("unsupported table format")
	}
	r := csv.NewReader(strings.NewReader(data))
	r.Comma = sep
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
			return nil, errors.New("table exceeds import limits")
		}
		rows = append(rows, row)
	}
	return rows, nil
}

func inferImportColumn(rows [][]string, i int) string {
	kind := ""
	for _, row := range rows {
		v := row[i]
		if v == "" {
			continue
		}
		next := "text"
		switch {
		case strings.EqualFold(v, "true") || strings.EqualFold(v, "false"):
			next = "checkbox"
		case len(v) >= 10 && v[4] == '-' && v[7] == '-':
			next = "date"
		case strings.HasPrefix(v, "https://") || strings.HasPrefix(v, "http://"):
			next = "url"
		case strings.Contains(v, "@"):
			next = "email"
		case v[0] == '-' || v[0] >= '0' && v[0] <= '9':
			next = "number"
		}
		if next == "text" || kind != "" && kind != next {
			return "text"
		}
		key := &av.Key{Type: av.KeyType(next)}
		value, err := transferValue(key, v, false)
		if err != nil || !validateBatchValue(key, &DatabaseCellChange{Value: value}) {
			return "text"
		}
		kind = next
	}
	if kind == "" {
		return "text"
	}
	return kind
}

func (q *TableImport) prepare(name string, out *ImportSummary) (WorkspaceKit, *DatabaseTransfer, error) {
	var kit WorkspaceKit
	if q.ListSheets && (!q.Inspect || q.Format != "xlsx" && q.Format != "sqlite") {
		return kit, nil, errors.New("list sheets only when inspecting Excel or SQLite")
	}
	rows, err := q.read(out)
	if err != nil || q.ListSheets {
		return kit, nil, err
	}
	return q.prepareRows(name, out, rows)
}

func (q *TableImport) prepareRows(name string, out *ImportSummary, rows [][]string) (WorkspaceKit, *DatabaseTransfer, error) {
	var kit WorkspaceKit
	var err error
	if q.NoHeader && q.Format == "sqlite" {
		return kit, nil, errors.New("SQLite columns supply headers")
	}
	if q.NoHeader {
		rows = append([][]string{nil}, rows...)
	}
	width := 0
	for _, row := range rows {
		width = max(width, len(row))
	}
	if width == 0 || width > 256 || len(rows) < 2 || len(rows) > 10001 || (len(rows)-1)*width > 500000 {
		return kit, nil, errors.New("expected 1-10000 records, up to 256 columns and 500000 cells")
	}
	for i, row := range rows {
		rows[i] = append(row, make([]string, width-len(row))...)
	}
	out.Rows = len(rows) - 1
	seen := map[string]bool{}
	title := -1
	for i, v := range rows[0] {
		label := strings.TrimSpace(v)
		if label == "" {
			label = fmt.Sprintf("Column %d", i+1)
		}
		base := label
		for n := 2; seen[strings.ToLower(label)]; n++ {
			label = fmt.Sprintf("%s %d", base, n)
		}
		seen[strings.ToLower(label)] = true
		rows[0][i] = label
		kind := inferImportColumn(rows[1:], i)
		if snapshotHeader(v) {
			kind = "skip"
		}
		out.Columns = append(out.Columns, ImportColumn{label, kind})
		if kind != "skip" && !slices.ContainsFunc(rows[1:], func(row []string) bool { return strings.TrimSpace(row[i]) == "" }) &&
			(title < 0 || strings.EqualFold(label, "title") || strings.EqualFold(label, "name") && !strings.EqualFold(rows[0][title], "title")) {
			title = i
		}
	}
	if title >= 0 && !q.GenerateTitles {
		out.Columns[title].Type = "title"
	}
	if q.Format == "sqlite" {
		out.mapSQLiteFields(rows, q.GenerateTitles)
	}
	if q.Format == "trello" {
		if q.NoHeader || q.GenerateTitles {
			return kit, nil, errors.New("Trello requires card titles and board headers")
		}
		for i, kind := range out.kinds {
			out.Columns[i].Type = kind
		}
	}
	if q.GenerateTitles && !q.Inspect {
		rows[0] = append(rows[0], "title")
		for i := 1; i < len(rows); i++ {
			rows[i] = append(rows[i], fmt.Sprintf("%s %d", name, i))
		}
	}
	var buf strings.Builder
	writer := csv.NewWriter(&buf)
	if err = writer.WriteAll(rows); err != nil {
		return kit, nil, err
	}
	if buf.Len() > transferSize || strings.ContainsRune(buf.String(), 0) {
		return kit, nil, errors.New("normalized data exceeds 8 MiB or includes NUL")
	}
	out.Headers = slices.Clone(rows[0][:width])
	unique := map[string]bool{}
	for _, row := range rows[1:] {
		key, _ := json.Marshal(row[:width])
		if unique[string(key)] {
			out.Duplicates++
		}
		unique[string(key)] = true
	}
	if q.Inspect {
		out.planCalculations(rows)
		out.CSV = buf.String()
		out.Sample = rows[1:min(len(rows), 6)]
		return kit, nil, nil
	}
	if q.Columns != nil {
		if len(q.Columns) != width {
			return kit, nil, errors.New("map every column")
		}
		out.Columns = q.Columns
	}
	out.planCalculations(rows)
	if q.LiveFormulas && (q.Format != "xlsx" || len(out.Formulas) == 0) {
		return kit, nil, errors.New("no supported worksheet formulas to translate")
	}
	db := KitDatabase{ID: "import", Name: name, Views: []KitView{{Name: av.GetAttributeViewI18n("table"), Type: av.LayoutTypeTable}}}
	transfer := &DatabaseTransfer{Mode: "append", Format: "csv", Data: buf.String(), Fields: make([]string, width)}
	if q.GenerateTitles {
		transfer.Fields = append(transfer.Fields, "title")
	}
	for i, c := range out.Columns {
		switch c.Type {
		case "skip":
			continue
		case "title":
			if q.GenerateTitles {
				return kit, nil, errors.New("choose generated titles or a title column, not both")
			}
			transfer.Fields[i] = "title"
		default:
			f := KitField{ID: "col" + strconv.Itoa(i), Name: strings.TrimSpace(c.Name), Type: av.KeyType(c.Type)}
			if f.Type == av.KeyTypeNumber {
				f.NumberFormat = out.NumberFormats[i]
			}
			if i < len(out.sqlFields) {
				f.Validation = out.sqlFields[i].validation(c.Type)
			}
			if q.LiveFormulas {
				for _, formula := range out.Formulas {
					if formula.Column == i {
						f.Formula = formula.Expression
					}
				}
			}
			if !recordScalar(&av.Key{Type: f.Type}) {
				return kit, nil, errors.New("unsupported import field type")
			}
			if c.Type == "select" || c.Type == "mSelect" {
				options := map[string]bool{}
				if len(out.options[i]) > 256 {
					return kit, nil, errors.New("more than 256 options; use text")
				}
				for _, name := range out.options[i] {
					options[name] = true
					f.Options = append(f.Options, &av.SelectOption{Name: name, Color: strconv.Itoa(len(options)%12 + 1)})
				}
				for j, row := range rows[1:] {
					if row[i] == "" {
						continue
					}
					values, e := transferValue(&av.Key{Type: f.Type}, row[i], false)
					if e != nil {
						return kit, nil, fmt.Errorf("invalid selection at row %d", j+2)
					}
					for _, v := range values.([]any) {
						opt, ok := v.(string)
						if !ok || opt == "" {
							return kit, nil, fmt.Errorf("invalid option at row %d", j+2)
						}
						if options[opt] {
							continue
						}
						if len(options) >= 256 {
							return kit, nil, errors.New("more than 256 options; use text")
						}
						options[opt] = true
						f.Options = append(f.Options, &av.SelectOption{Name: opt, Color: strconv.Itoa(len(options)%12 + 1)})
					}
				}
			}
			db.Fields = append(db.Fields, f)
			if f.Formula == "" {
				transfer.Fields[i] = f.ID
			}
		}
	}
	if view := q.notionView; view != nil {
		member := &av.ViewFilter{Column: view.field, Operator: av.FilterOperatorIsTrue, Value: &av.Value{Type: av.KeyTypeCheckbox, Checkbox: &av.ValueCheckbox{Checked: true}}}
		exported := KitView{Name: "Exported view", Type: av.LayoutTypeTable, Columns: append([]string{"primary"}, view.columns...), Filters: []*av.ViewFilter{{Combination: av.FilterCombinationAnd, Filters: []*av.ViewFilter{member}}}}
		for _, f := range db.Fields {
			if !slices.Contains(exported.Columns, f.ID) {
				exported.Hidden = append(exported.Hidden, f.ID)
			}
		}
		db.Views = append(db.Views, exported)
	}
	if q.properties {
		for i, c := range out.Columns {
			if c.Name == "Reminder date" && c.Type == "date" {
				db.Views = append(db.Views, KitView{Name: "Reminders", Type: av.LayoutTypeCalendar, Date: fmt.Sprintf("col%d", i)})
			}
		}
	}
	if q.Format == "trello" {
		if out.Columns[1].Type != "select" || out.Columns[7].Type != "text" || out.Columns[10].Type != "text" {
			return kit, nil, errors.New("keep List as select and Source ID and Parent as text")
		}
		db.Views = append(db.Views, KitView{Name: av.GetAttributeViewI18n("kanban"), Type: av.LayoutTypeKanban, Group: &av.ViewGroup{Field: "col1", Method: av.GroupMethodValue, Order: av.GroupOrderSelectOption}})
		if out.Columns[3].Type == "date" {
			db.Views = append(db.Views, KitView{Name: "Due", Type: av.LayoutTypeCalendar, Date: "col3"})
		}
		if slices.ContainsFunc(rows[1:], func(r []string) bool { return r[10] != "" }) {
			q.Links = append(slices.Clone(q.Links), ImportLink{Column: 10, Field: "col7"})
		}
	}
	if len(q.Links) > 12 {
		return kit, nil, errors.New("limit of 12 linked columns")
	}
	for i, link := range q.Links {
		if link.Column < 0 || link.Column >= width || link.Database == "" && (q.Format != "trello" || link.Field != "col7") {
			return kit, nil, errors.New("invalid relation mapping")
		}
		db.Fields = append(db.Fields, KitField{ID: fmt.Sprintf("link%d", i), Name: out.Columns[link.Column].Name + " / Link", Type: av.KeyTypeRelation, Relation: &av.Relation{AvID: fmt.Sprintf("target%d", i)}})
	}
	return WorkspaceKit{Version: 1, Name: name, Databases: []KitDatabase{db}}, transfer, nil
}
