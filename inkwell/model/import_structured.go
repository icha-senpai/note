// Scribli contributors. SPDX-License-Identifier: AGPL-3.0-or-later
package model

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/base64"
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
	"github.com/icha-senpai/note/third_party/forks/go-sqlite3"
	"github.com/icha-senpai/note/third_party/forks/lute/ast"
)

type trelloValue struct {
	Text, Number, Checked, Date string
}

type trelloOption struct {
	ID    string
	Pos   float64
	Value trelloValue
}

type trelloCustomField struct {
	ID, Name, Type string
	Options        []trelloOption
}

type trelloItem struct {
	IDCustomField, IDValue string
	Value                  trelloValue
}

func trelloDate(s string) (string, error) {
	if s == "" {
		return "", nil
	}
	d, err := time.Parse(time.RFC3339, s)
	if err != nil {
		return "", err
	}
	return fmt.Sprintf(`{"start":%d}`, d.UnixMilli()), nil
}

func trelloChoice(s string) string {
	if !strings.HasPrefix(s, "[") {
		return s
	}
	data, _ := json.Marshal([]string{s})
	return string(data)
}

func trelloOptions(values []string) string {
	if len(values) == 0 {
		return ""
	}
	raw, _ := json.Marshal(values)
	return string(raw)
}

type trelloLabel struct{ ID, Name, Color string }
type trelloStep struct {
	ID, Name, State, Due, IDMember string
	Pos                            float64
}
type trelloChecklist struct {
	ID, IDCard, Name string
	Pos              float64
	CheckItems       []trelloStep
}

func readTrello(data string, out *ImportSummary) ([][]string, error) {
	type lane struct {
		ID, Name string
		Pos      float64
		Closed   bool
	}
	type card struct {
		ID, Name, IDList, Desc, Due, Start, URL string
		Pos                                     float64
		Closed, DueComplete                     bool
		Labels                                  []trelloLabel
		IDLabels                                []string
		IDMembers                               []string
		Attachments                             []struct{ URL string }
		CustomFieldItems                        []trelloItem
	}
	type action struct {
		Type, Date    string
		MemberCreator struct{ FullName, Username string }
		Data          struct {
			Card                  struct{ ID string }
			ListBefore, ListAfter struct{ Name string }
			Text                  string
		}
	}
	var b struct {
		Lists        []lane
		Cards        []card
		Actions      []action
		CustomFields []trelloCustomField
		Members      []struct{ ID, FullName, Username string }
		Labels       []trelloLabel
		Checklists   []trelloChecklist
	}
	if err := json.Unmarshal([]byte(data), &b); err != nil || len(b.Cards) == 0 {
		return nil, errors.New("expected Trello board JSON with cards")
	}
	lists, members := map[string]string{}, map[string]string{}
	out.options = map[int][]string{}
	slices.SortStableFunc(b.Lists, func(a, b lane) int { return cmp.Compare(a.Pos, b.Pos) })
	order := map[string]int{}
	used := map[string]bool{}
	unique := func(name string) string {
		label := name
		for n := 2; used[strings.ToLower(label)]; n++ {
			label = fmt.Sprintf("%s (%d)", name, n)
		}
		used[strings.ToLower(label)] = true
		return label
	}
	for _, l := range b.Lists {
		if l.ID == "" || lists[l.ID] != "" || strings.TrimSpace(l.Name) == "" {
			return nil, errors.New("invalid or duplicate Trello list")
		}
		name := l.Name
		if l.Closed {
			name += " (archived)"
		}
		lists[l.ID] = unique(name)
		order[l.ID] = len(order)
		out.options[1] = append(out.options[1], lists[l.ID])
	}
	slices.SortStableFunc(b.Cards, func(a, b card) int {
		if n := cmp.Compare(order[a.IDList], order[b.IDList]); n != 0 {
			return n
		}
		return cmp.Compare(a.Pos, b.Pos)
	})
	checklistLane := unique("Checklist")
	used = map[string]bool{}
	for _, m := range b.Members {
		if m.ID == "" || members[m.ID] != "" {
			return nil, errors.New("invalid or duplicate Trello member")
		}
		name := strings.TrimSpace(m.FullName)
		if name == "" {
			name = cmp.Or(m.Username, m.ID)
		}
		if used[strings.ToLower(name)] {
			name += " (" + cmp.Or(m.Username, m.ID) + ")"
		}
		members[m.ID] = unique(name)
		out.options[6] = append(out.options[6], members[m.ID])
	}
	memberChoices := func(ids []string) string {
		var names []string
		for _, id := range ids {
			if id == "" {
				continue
			}
			if members[id] == "" {
				members[id] = unique(id)
			}
			if !slices.Contains(names, members[id]) {
				names = append(names, members[id])
			}
		}
		return trelloOptions(names)
	}
	labelNames := map[string]string{}
	labelUsed := map[string]bool{}
	labelChoice := func(l trelloLabel) string {
		if labelNames[l.ID] != "" {
			return labelNames[l.ID]
		}
		name := cmp.Or(l.Name, l.Color, l.ID)
		if l.ID == "" {
			return name
		}
		base := name
		if labelUsed[name] {
			name += " (" + cmp.Or(l.Color, l.ID) + ")"
		}
		for n := 2; labelUsed[name]; n++ {
			name = fmt.Sprintf("%s (%d)", base, n)
		}
		labelUsed[name] = true
		labelNames[l.ID] = name
		return name
	}
	for _, l := range b.Labels {
		if l.ID != "" && labelNames[l.ID] != "" {
			return nil, errors.New("duplicate Trello label ID")
		}
		if name := labelChoice(l); name != "" && !slices.Contains(out.options[5], name) {
			out.options[5] = append(out.options[5], name)
		}
	}
	rows := [][]string{{"Title", "List", "Description", "Due", "Completed", "Labels", "Members", "Source ID", "Source URL", "Archived", "Parent", "Checklist", "Attachments", "Start", "Comments", "Activity"}}
	out.kinds = []string{"title", "select", "text", "date", "checkbox", "mSelect", "mSelect", "text", "url", "checkbox", "text", "text", "text", "date", "text", "text"}
	columns := map[string]int{}
	choices := map[string]map[string]string{}
	for _, field := range b.CustomFields {
		kind := map[string]string{"text": "text", "list": "select", "date": "date", "number": "number", "checkbox": "checkbox"}[field.Type]
		if field.ID == "" || columns[field.ID] != 0 || kind == "" {
			return nil, fmt.Errorf("invalid or unsupported Trello field %q", field.Name)
		}
		col := len(rows[0])
		if col >= 128 {
			return nil, errors.New("too many Trello fields")
		}
		columns[field.ID] = col
		rows[0] = append(rows[0], field.Name)
		out.kinds = append(out.kinds, kind)
		choices[field.ID] = map[string]string{}
		slices.SortStableFunc(field.Options, func(a, b trelloOption) int { return cmp.Compare(a.Pos, b.Pos) })
		for _, o := range field.Options {
			if o.ID == "" || o.Value.Text == "" || choices[field.ID][o.ID] != "" || slices.Contains(out.options[col], o.Value.Text) {
				return nil, fmt.Errorf("ambiguous Trello option in %q", field.Name)
			}
			choices[field.ID][o.ID] = o.Value.Text
			out.options[col] = append(out.options[col], o.Value.Text)
		}
	}
	comments, activity := map[string][]string{}, map[string][]string{}
	slices.SortStableFunc(b.Actions, func(a, b action) int { return cmp.Compare(a.Date, b.Date) })
	for _, a := range b.Actions {
		id := a.Data.Card.ID
		if id == "" {
			continue
		}
		actor := a.MemberCreator.FullName
		if actor == "" {
			actor = a.MemberCreator.Username
		}
		label := strings.TrimSpace(a.Date + " " + actor)
		if a.Type == "commentCard" {
			comments[id] = append(comments[id], label+": "+a.Data.Text)
			continue
		}
		event := label + " " + a.Type
		if a.Data.ListAfter.Name != "" {
			event += ": " + a.Data.ListBefore.Name + " -> " + a.Data.ListAfter.Name
		}
		activity[id] = append(activity[id], event)
	}
	seenCards := map[string]bool{}
	cardOrder := map[string]int{}
	for _, c := range b.Cards {
		if lists[c.IDList] == "" || c.ID == "" || seenCards[c.ID] {
			return nil, errors.New("missing Trello list or card ID")
		}
		seenCards[c.ID] = true
		cardOrder[c.ID] = len(rows)
		labels, links := []string{}, []string{}
		for _, l := range c.Labels {
			name := labelChoice(l)
			if name != "" && !slices.Contains(labels, name) {
				labels = append(labels, name)
			}
		}
		for _, id := range c.IDLabels {
			if name := labelChoice(trelloLabel{ID: id}); name != "" && !slices.Contains(labels, name) {
				labels = append(labels, name)
			}
		}
		for _, a := range c.Attachments {
			links = append(links, a.URL)
		}
		due, err := trelloDate(c.Due)
		if err != nil {
			return nil, err
		}
		start, err := trelloDate(c.Start)
		if err != nil {
			return nil, err
		}
		row := make([]string, len(rows[0]))
		copy(row, []string{c.Name, trelloChoice(lists[c.IDList]), c.Desc, due, strconv.FormatBool(c.DueComplete), trelloOptions(labels), memberChoices(c.IDMembers), c.ID, c.URL, strconv.FormatBool(c.Closed), "", "", strings.Join(links, "\n"), start, strings.Join(comments[c.ID], "\n\n"), strings.Join(activity[c.ID], "\n")})
		for _, item := range c.CustomFieldItems {
			i, ok := columns[item.IDCustomField]
			if !ok {
				return nil, errors.New("missing Trello custom field definition")
			}
			switch out.kinds[i] {
			case "select":
				opt := choices[item.IDCustomField][item.IDValue]
				if opt == "" {
					return nil, fmt.Errorf("unknown choice in %s", rows[0][i])
				}
				row[i] = trelloChoice(opt)
			case "number":
				row[i] = item.Value.Number
			case "checkbox":
				row[i] = item.Value.Checked
			case "date":
				row[i], err = trelloDate(item.Value.Date)
				if err != nil {
					return nil, err
				}
			default:
				row[i] = item.Value.Text
			}
		}
		rows = append(rows, row)
	}
	slices.SortStableFunc(b.Checklists, func(a, b trelloChecklist) int {
		if n := cmp.Compare(cardOrder[a.IDCard], cardOrder[b.IDCard]); n != 0 {
			return n
		}
		return cmp.Compare(a.Pos, b.Pos)
	})
	seenLists := map[string]bool{}
	for _, l := range b.Checklists {
		if cardOrder[l.IDCard] == 0 || l.ID != "" && seenLists[l.ID] {
			return nil, errors.New("missing Trello checklist parent or duplicate checklist")
		}
		seenLists[l.ID] = true
		if len(l.CheckItems) == 0 {
			parent := rows[cardOrder[l.IDCard]]
			if parent[11] != "" {
				parent[11] += "\n"
			}
			parent[11] += l.Name
		}
		slices.SortStableFunc(l.CheckItems, func(a, b trelloStep) int { return cmp.Compare(a.Pos, b.Pos) })
		for _, item := range l.CheckItems {
			if item.ID != "" && seenCards[item.ID] {
				return nil, errors.New("duplicate Trello checklist item ID")
			}
			if item.ID != "" {
				seenCards[item.ID] = true
			}
			due, err := trelloDate(item.Due)
			if err != nil {
				return nil, fmt.Errorf("invalid checklist due date: %w", err)
			}
			row := make([]string, len(rows[0]))
			copy(row, []string{item.Name, checklistLane, "", due, strconv.FormatBool(item.State == "complete"), "", memberChoices([]string{item.IDMember}), item.ID, "", rows[cardOrder[l.IDCard]][9], l.IDCard, l.Name})
			rows = append(rows, row)
		}
	}
	// Very large teams cannot fit the native option limit. Keep the JSON
	// arrays readable rather than discarding assignments or failing the board.
	if len(members) > 256 || slices.ContainsFunc(out.options[6], func(name string) bool { return len(name) > 160 }) {
		out.kinds[6] = "text"
		delete(out.options, 6)
	}
	return rows, nil
}

// Work on an isolated in-memory snapshot; only ordinary stored tables are selectable.
func importedSQLite(raw []byte, run func(context.Context, *sql.Conn) error) error {
	if len(raw) < 100 || string(raw[:16]) != "SQLite format 3\x00" {
		return errors.New("expected a standalone SQLite database")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	db, err := sql.Open("sqlite3", ":memory:")
	if err != nil {
		return err
	}
	defer db.Close()
	conn, err := db.Conn(ctx)
	if err != nil {
		return err
	}
	defer conn.Close()
	if _, err = conn.ExecContext(ctx, "PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; PRAGMA temp_store=MEMORY"); err != nil {
		return err
	}
	if err = conn.Raw(func(c any) error { return c.(*sqlite3.SQLiteConn).Deserialize(raw, "main") }); err != nil {
		return err
	}
	return run(ctx, conn)
}

type sqliteField struct {
	name            string
	declared        string
	unique, integer bool
	kind            string
}

func (f sqliteField) validation(kind string) *av.FieldValidation {
	if kind != "text" && kind != "number" {
		return nil
	}
	if !f.unique && !(kind == "number" && f.integer) {
		return nil
	}
	return &av.FieldValidation{Unique: f.unique, Integer: kind == "number" && f.integer}
}

func (s *ImportSummary) mapSQLiteFields(rows [][]string, generated bool) {
	title := -1
	for i, f := range s.sqlFields {
		kind := "text"
		declared := strings.ToUpper(strings.TrimSpace(f.declared))
		if base, _, ok := strings.Cut(declared, "("); ok {
			declared = strings.TrimSpace(base)
		}
		observed := inferImportColumn(rows[1:], i)
		empty := !slices.ContainsFunc(rows[1:], func(r []string) bool { return r[i] != "" })
		switch declared {
		case "INT", "INTEGER", "BIGINT", "SMALLINT", "TINYINT", "MEDIUMINT", "INT2", "INT8", "UNSIGNED BIG INT", "REAL", "FLOAT", "DOUBLE", "DOUBLE PRECISION", "NUMERIC", "DECIMAL":
			if empty || observed == "number" {
				kind = "number"
				f.integer = strings.Contains(declared, "INT")
				if f.integer {
					for _, r := range rows[1:] {
						if r[i] != "" {
							if _, e := strconv.ParseInt(r[i], 10, 64); e != nil {
								f.integer = false
								break
							}
						}
					}
				}
			}
		case "BOOL", "BOOLEAN":
			if !f.unique && !slices.ContainsFunc(rows[1:], func(r []string) bool { return !slices.Contains([]string{"", "true", "false", "1", "0"}, r[i]) }) {
				kind = "checkbox"
			}
		case "DATE", "DATETIME", "TIMESTAMP":
			if !f.unique && (empty || observed == "date") {
				kind = "date"
			}
		}
		if f.unique {
			seen := map[string]bool{}
			for _, row := range rows[1:] {
				value := strings.TrimSpace(row[i])
				if value != "" && seen[value] {
					f.unique = false
					break
				}
				seen[value] = true
			}
		}
		f.kind = kind
		s.sqlFields[i] = f
		s.Columns[i].Type = kind
		if !generated && kind == "text" && declared != "BLOB" && !f.unique && !slices.ContainsFunc(rows[1:], func(row []string) bool {
			return strings.TrimSpace(row[i]) == "" || strings.HasPrefix(row[i], "base64:")
		}) && (title < 0 || strings.EqualFold(rows[0][i], "name") || strings.EqualFold(rows[0][i], "title")) {
			title = i
		}
	}
	if title >= 0 {
		s.Columns[title].Type = "title"
	}
}

func readSQLite(q *TableImport, out *ImportSummary) (rows [][]string, err error) {
	if len(q.Data) > base64.StdEncoding.EncodedLen(transferSize) {
		return nil, errors.New("SQLite file exceeds import limit")
	}
	raw, err := base64.StdEncoding.DecodeString(q.Data)
	if err != nil {
		return nil, err
	}
	err = importedSQLite(raw, func(ctx context.Context, c *sql.Conn) error {
		tables, e := c.QueryContext(ctx, `SELECT name FROM pragma_table_list WHERE schema='main' AND type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name`)
		if e != nil {
			return e
		}
		defer tables.Close()
		for tables.Next() {
			var s string
			if e = tables.Scan(&s); e != nil {
				return e
			}
			out.Sheets = append(out.Sheets, s)
		}
		if e = tables.Err(); e != nil {
			return e
		}
		if len(out.Sheets) == 0 {
			return errors.New("no ordinary SQLite tables")
		}
		if q.ListSheets {
			return nil
		}
		table := q.Sheet
		if table == "" {
			table = out.Sheets[0]
		}
		if !slices.Contains(out.Sheets, table) {
			return errors.New("unknown table")
		}
		keys, e := c.QueryContext(ctx, `SELECT f.id,f."from",f."table",coalesce(f."to",(SELECT name FROM pragma_table_info(f."table") WHERE pk=f.seq+1),'') FROM pragma_foreign_key_list(?) f ORDER BY f.id,f.seq`, table)
		if e != nil {
			return e
		}
		defer keys.Close()
		last := -1
		for keys.Next() {
			var a, b, d string
			var id int
			if e = keys.Scan(&id, &a, &b, &d); e != nil {
				return e
			}
			if last != id {
				out.foreign = append(out.foreign, importJoin{From: table, To: b})
				last = id
			}
			f := &out.foreign[len(out.foreign)-1]
			f.Columns = append(f.Columns, a)
			f.Keys = append(f.Keys, d)
			out.Links = append(out.Links, fmt.Sprintf("%s -> %s.%s", a, b, d))
		}
		if e = keys.Err(); e != nil {
			return e
		}
		// A unique tuple can constrain the reverse link even though its
		// individual columns are not unique. Never infer this from a partial
		// index or from just the ordinary columns of an expression index.
		composite, e := c.QueryContext(ctx, `SELECT l.seq,x.name FROM pragma_index_list(?) l JOIN pragma_index_xinfo(l.name) x
			WHERE l."unique"=1 AND l.partial=0 AND x.key=1
			AND NOT EXISTS (SELECT 1 FROM pragma_index_xinfo(l.name) y WHERE y.key=1 AND (y.cid<0 OR y.coll<>'BINARY'))
			AND (SELECT count(*) FROM pragma_index_info(l.name))>1 ORDER BY l.seq,x.seqno`, table)
		if e != nil {
			return e
		}
		defer composite.Close()
		tuples := map[int][]string{}
		for composite.Next() {
			var seq int
			var name string
			if e = composite.Scan(&seq, &name); e != nil {
				return e
			}
			tuples[seq] = append(tuples[seq], name)
		}
		if e = composite.Err(); e != nil {
			return e
		}
		for i, fk := range out.foreign {
			for _, tuple := range tuples {
				if len(tuple) != len(fk.Columns) {
					continue
				}
				if !slices.ContainsFunc(tuple, func(name string) bool {
					return !slices.ContainsFunc(fk.Columns, func(col string) bool { return strings.EqualFold(col, name) })
				}) {
					out.foreign[i].uniqueTuple = true
					break
				}
			}
		}
		// Only unconditional single-column keys have equivalent native rules.
		unique := map[string]bool{}
		idx, e := c.QueryContext(ctx, `SELECT x.name FROM pragma_index_list(?) l JOIN pragma_index_xinfo(l.name) x
			WHERE l."unique"=1 AND l.partial=0 AND x.key=1 AND x.cid>=0 AND x.coll='BINARY'
			AND (SELECT count(*) FROM pragma_index_info(l.name))=1
			UNION SELECT name FROM pragma_table_info(?) WHERE pk=1 AND upper(type)='INTEGER' AND (SELECT count(*) FROM pragma_table_info(?) WHERE pk>0)=1`, table, table, table)
		if e != nil {
			return e
		}
		defer idx.Close()
		for idx.Next() {
			var name string
			if e = idx.Scan(&name); e != nil {
				return e
			}
			unique[name] = true
		}
		if e = idx.Err(); e != nil {
			return e
		}
		// Read expressions instead of declared DATE/BOOLEAN columns. The driver
		// otherwise coerces invalid dates to year one and nonzero integers to true.
		meta, e := c.QueryContext(ctx, `SELECT name,type FROM pragma_table_xinfo(?) WHERE hidden<>1 ORDER BY cid`, table)
		if e != nil {
			return e
		}
		defer meta.Close()
		var projection []string
		for meta.Next() {
			var name, declared string
			if e = meta.Scan(&name, &declared); e != nil {
				return e
			}
			col := `"` + strings.ReplaceAll(name, `"`, `""`) + `"`
			projection = append(projection, "+"+col+" AS "+col)
			out.sqlFields = append(out.sqlFields, sqliteField{name: name, declared: declared, unique: unique[name]})
		}
		if e = meta.Err(); e != nil {
			return e
		}
		if len(projection) == 0 || len(projection) > 256 {
			return errors.New("expected 1-256 SQLite columns")
		}
		r, e := c.QueryContext(ctx, `SELECT `+strings.Join(projection, ",")+` FROM `+sqliteImportTable(table)+` LIMIT 10001`)
		if e != nil {
			return e
		}
		defer r.Close()
		names, e := r.Columns()
		if e != nil {
			return e
		}
		rows = append(rows, names)
		total := 0
		for r.Next() {
			values := make([]any, len(names))
			dest := make([]any, len(names))
			for i := range dest {
				dest[i] = &values[i]
			}
			if e = r.Scan(dest...); e != nil {
				return e
			}
			row := make([]string, len(names))
			for i, v := range values {
				switch val := v.(type) {
				case nil:
				case []byte:
					row[i] = "base64:" + base64.StdEncoding.EncodeToString(val)
				case time.Time:
					row[i] = val.Format(time.RFC3339Nano)
				default:
					row[i] = fmt.Sprint(v)
				}
				total += len(row[i])
				if total > transferSize || !utf8.ValidString(row[i]) {
					return errors.New("invalid or oversized SQLite data")
				}
			}
			rows = append(rows, row)
			if len(rows)*len(names) > 500000+len(names) {
				return errors.New("too many SQLite cells")
			}
		}
		return r.Err()
	})
	return
}

// Both passes scan the same immutable table b-tree, not whichever covering
// index the planner prefers for the selected columns. This also works for
// WITHOUT ROWID tables and tables with a user-defined rowid column.
func sqliteImportTable(name string) string {
	return `main."` + strings.ReplaceAll(name, `"`, `""`) + `" NOT INDEXED`
}

func (g *importGroup) resolveSQLite(data string, tables []importTableInfo, joins []importJoin) error {
	raw, err := base64.StdEncoding.DecodeString(data)
	if err != nil {
		return err
	}
	return importedSQLite(raw, func(ctx context.Context, c *sql.Conn) error {
		for i, r := range joins {
			edge := &g.edges[i]
			if err := g.sqlitePairs(ctx, c, edge, tables, r); err != nil {
				return fmt.Errorf("%s -> %s: %w", r.From, r.To, err)
			}
		}
		return nil
	})
}

func (g *importGroup) sqlitePairs(ctx context.Context, c *sql.Conn, edge *groupEdge, tables []importTableInfo, r importJoin) error {
	project := func(table int, names []string) (string, error) {
		cols := []string{"row_number() OVER () - 1 AS pos"}
		for i, name := range names {
			fields := g.tables[table].sqlFields
			col := slices.IndexFunc(fields, func(f sqliteField) bool { return strings.EqualFold(f.name, name) })
			if col < 0 {
				return "", fmt.Errorf("unknown column %q", name)
			}
			cols = append(cols, fmt.Sprintf(`"%s" AS k%d`, strings.ReplaceAll(fields[col].name, `"`, `""`), i))
		}
		return "SELECT " + strings.Join(cols, ",") + " FROM " + sqliteImportTable(tables[table].Name), nil
	}
	child, err := project(edge.from, r.Columns)
	if err != nil {
		return err
	}
	parent, err := project(edge.to, r.Keys)
	if err != nil {
		return err
	}
	var match, present []string
	for i := range r.Keys {
		// SQLite foreign keys apply the parent's affinity and collation.
		// Unary plus removes child affinity without converting its value.
		match = append(match, fmt.Sprintf("p.k%d = +c.k%d", i, i))
		present = append(present, fmt.Sprintf("c.k%d IS NOT NULL", i))
	}
	query := `WITH child AS MATERIALIZED (` + child + `), parent AS MATERIALIZED (` + parent + `)
		SELECT c.pos,p.pos FROM child c LEFT JOIN parent p ON ` + strings.Join(match, " AND ") + `
		WHERE ` + strings.Join(present, " AND ") + ` ORDER BY c.pos LIMIT 10001`
	rows, err := c.QueryContext(ctx, query)
	if err != nil {
		return err
	}
	defer rows.Close()
	last := -1
	seen := map[int64]bool{}
	for rows.Next() {
		var from int
		var to sql.NullInt64
		if err = rows.Scan(&from, &to); err != nil {
			return err
		}
		if !to.Valid {
			return fmt.Errorf("unresolved key at row %d", from+2)
		}
		if from == last {
			return fmt.Errorf("ambiguous destination key at row %d", from+2)
		}
		// Parent affinity or collation can merge distinct child tuples.
		// Preserve valid many-to-one links rather than imposing a false cap.
		if seen[to.Int64] {
			edge.sharedTarget = true
		}
		seen[to.Int64] = true
		if from < 0 || from >= len(g.tables[edge.from].rows) || to.Int64 < 0 || to.Int64 >= int64(len(g.tables[edge.to].rows)) {
			return errors.New("SQLite row order changed")
		}
		edge.pairs = append(edge.pairs, [2]int{from, int(to.Int64)})
		last = from
	}
	return rows.Err()
}

type ImportLink struct {
	Column   int    `json:"column"`
	Database string `json:"database"`
	Field    string `json:"field"`
}

func (s *knowledgeState) importLinkTarget(box string, link ImportLink) (*kitTarget, error) {
	t, err := s.kitTarget(box, link.Database)
	if err != nil {
		return nil, err
	}
	if link.Field == "" {
		link.Field = t.primary
	}
	field, err := t.db.GetKey(link.Field)
	if err != nil || field.Formula != "" || !slices.Contains([]av.KeyType{av.KeyTypeBlock, av.KeyTypeText, av.KeyTypeNumber, av.KeyTypeEmail}, field.Type) {
		return nil, errors.New("match a stored title, text, email or number field")
	}
	return t, nil
}

// Keep the source column as well as the resolved IDs. Missing or ambiguous
// references stop the entire preview rather than silently creating bad edges.
func seedRelations(raw []byte, t *kitTarget, seed *DatabaseTransfer, links []ImportLink, targets []*kitTarget) ([]byte, error) {
	db, err := av.DecodeDatabaseForInspection(raw, t.id)
	if err != nil {
		return nil, err
	}
	rows, err := seed.parse()
	if err != nil {
		return nil, err
	}
	primary := db.GetBlockKeyValues()
	for i, link := range links {
		dst := targets[i]
		var key *av.KeyValues
		if dst == nil {
			key, err = db.GetKeyValues(t.ids[link.Field])
		} else if link.Field == "" {
			key = dst.db.GetBlockKeyValues()
		} else {
			key, err = dst.db.GetKeyValues(link.Field)
		}
		if err != nil || key == nil {
			return nil, errors.New("missing target field")
		}
		index := map[string]string{}
		for _, v := range key.Values {
			if v == nil {
				continue
			}
			var text string
			if v.Block != nil {
				text = v.Block.Content
			} else if value := batchValue(v); value != nil {
				text = fmt.Sprint(value)
			}
			if text == "" {
				continue
			}
			if _, ok := index[text]; ok {
				index[text] = ""
			} else {
				index[text] = v.BlockID
			}
		}
		col, err := db.GetKeyValues(t.ids[fmt.Sprintf("link%d", i)])
		if err != nil {
			return nil, err
		}
		for n, r := range rows[1:] {
			value := r[link.Column]
			if value == "" {
				continue
			}
			names := []string{value}
			if _, ok := index[value]; !ok && dst != nil {
				reader := csv.NewReader(strings.NewReader(value))
				reader.TrimLeadingSpace = true
				names, err = reader.Read()
				if err != nil {
					return nil, err
				}
				if _, e := reader.Read(); e != io.EOF {
					return nil, errors.New("expected a single list of linked values")
				}
			}
			ids := []string{}
			for _, name := range names {
				id := index[name]
				if id == "" {
					return nil, fmt.Errorf("missing or ambiguous link at row %d column %d", n+2, link.Column+1)
				}
				if !slices.Contains(ids, id) {
					ids = append(ids, id)
				}
			}
			col.Values = append(col.Values, &av.Value{ID: ast.NewNodeID(), BlockID: primary.Values[n].BlockID, KeyID: col.Key.ID, Type: av.KeyTypeRelation, IsDetached: true, Relation: &av.ValueRelation{BlockIDs: ids}})
		}
	}
	return json.Marshal(db)
}
