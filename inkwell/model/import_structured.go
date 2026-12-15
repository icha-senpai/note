// Scribli contributors. SPDX-License-Identifier: AGPL-3.0-or-later
package model

import (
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

func readTrello(data string) ([][]string, error) {
	var b struct {
		Lists []struct{ ID, Name string }
		Cards []struct {
			ID, Name, IDList, Desc, Due, URL string
			Closed, DueComplete              bool
			Labels                           []struct{ Name, Color string }
			IDMembers                        []string
			Attachments                      []struct{ URL string }
		}
		Members    []struct{ ID, FullName string }
		Checklists []struct {
			IDCard, Name string
			CheckItems   []struct{ Name, State string }
		}
	}
	if err := json.Unmarshal([]byte(data), &b); err != nil || len(b.Cards) == 0 {
		return nil, errors.New("expected Trello board JSON with cards")
	}
	lists, members := map[string]string{}, map[string]string{}
	for _, l := range b.Lists {
		lists[l.ID] = l.Name
	}
	for _, m := range b.Members {
		members[m.ID] = m.FullName
	}
	rows := [][]string{{"Title", "List", "Description", "Due", "Completed", "Labels", "Members", "Source ID", "Source URL", "Archived", "Parent", "Checklist", "Attachments"}}
	for _, c := range b.Cards {
		if lists[c.IDList] == "" || c.ID == "" {
			return nil, errors.New("missing Trello list or card ID")
		}
		labels, people, links := []string{}, []string{}, []string{}
		for _, l := range c.Labels {
			name := l.Name
			if name == "" {
				name = l.Color
			}
			if name != "" && !slices.Contains(labels, name) {
				labels = append(labels, name)
			}
		}
		for _, m := range c.IDMembers {
			if members[m] != "" {
				m = members[m]
			}
			people = append(people, m)
		}
		for _, a := range c.Attachments {
			links = append(links, a.URL)
		}
		tag := ""
		if len(labels) > 0 {
			encoded, _ := json.Marshal(labels)
			tag = string(encoded)
		}
		due := ""
		if c.Due != "" {
			d, err := time.Parse(time.RFC3339, c.Due)
			if err != nil {
				return nil, err
			}
			due = fmt.Sprintf(`{"start":%d}`, d.UnixMilli())
		}
		rows = append(rows, []string{c.Name, lists[c.IDList], c.Desc, due, strconv.FormatBool(c.DueComplete), tag, strings.Join(people, ", "), c.ID, c.URL, strconv.FormatBool(c.Closed), "", "", strings.Join(links, "\n")})
	}
	for _, l := range b.Checklists {
		for _, item := range l.CheckItems {
			rows = append(rows, []string{item.Name, "Checklist", "", "", strconv.FormatBool(item.State == "complete"), "", "", "", "", "false", l.IDCard, l.Name, ""})
		}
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
		keys, e := c.QueryContext(ctx, `SELECT "from","table",coalesce("to",'') FROM pragma_foreign_key_list(?)`, table)
		if e != nil {
			return e
		}
		defer keys.Close()
		for keys.Next() {
			var a, b, d string
			if e = keys.Scan(&a, &b, &d); e != nil {
				return e
			}
			out.Links = append(out.Links, fmt.Sprintf("%s -> %s.%s", a, b, d))
		}
		if e = keys.Err(); e != nil {
			return e
		}
		r, e := c.QueryContext(ctx, `SELECT * FROM "`+strings.ReplaceAll(table, `"`, `""`)+`" LIMIT 10001`)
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
