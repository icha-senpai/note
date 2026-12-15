// Scribli contributors. SPDX-License-Identifier: AGPL-3.0-or-later
package model

import (
	"crypto/rand"
	"encoding/csv"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/icha-senpai/note/inkwell/av"
	"github.com/icha-senpai/note/inkwell/util"
	"github.com/icha-senpai/note/third_party/forks/lute/ast"
)

func (s *knowledgeState) rollbackGroup(req KnowledgeRequest, source, path string, j *knowledgeJournal, res *KnowledgeResult) (*KnowledgeResult, error) {
	q := req.Kit
	doc := q.RollbackImport
	if !ast.IsNodeIDPattern(doc) || req.Action == "export_kit" || q.Import != nil || q.ImportHistory || q.NewDocument != "" || q.Definition != "" || q.Starter != "" || len(q.Databases) > 0 {
		return nil, errors.New("review a single grouped import")
	}
	p := kitIntent{Box: req.Notebook, Revision: s.revision}
	ids := map[string]bool{}
	dir := filepath.Join(util.DataDir, req.Notebook, "storage", "database-recovery")
	// A completed rollback changes the tables, so check its receipt before comparing revisions.
	for _, e := range j.Events {
		if e.Action == "rollback_import" && e.Object == doc {
			return nil, errors.New("import already rolled back")
		}
	}
	for _, e := range j.Events {
		r := e.ImportReceipt
		if r == nil || !r.Group || r.Document != doc {
			continue
		}
		t, err := s.kitTarget(req.Notebook, r.Database)
		if err != nil {
			return nil, err
		}
		if !validCheckpointHash(r.Revision) || resourceHash(t.raw) != r.Revision {
			return nil, av.ErrDatabaseChanged
		}
		file := filepath.Join(dir, r.Revision+".json")
		if util.IsSymlinkPath(dir) || util.IsSymlinkPath(file) {
			return nil, errors.New("invalid recovery path")
		}
		data, err := os.ReadFile(file)
		if err != nil {
			return nil, err
		}
		data, err = knowledgeCrypt(req.Notebook, data, false)
		if err != nil {
			return nil, err
		}
		var prior databaseRecovery
		if json.Unmarshal(data, &prior) != nil || !prior.Import || prior.Database != t.id || prior.Revision != r.Revision || resourceHash(prior.Original) != prior.OriginalRevision {
			return nil, errors.New("invalid import recovery")
		}
		ids[t.id] = true
		if r.Revision != prior.OriginalRevision {
			p.Files = append(p.Files, kitFile{ID: t.id, Before: r.Revision, After: prior.OriginalRevision, Data: prior.Original})
		}
		res.Kit.Impact = append(res.Kit.Impact, KitImpact{Database: t.id, Name: r.Name, Records: t.rows})
	}
	if len(ids) == 0 {
		return nil, errors.New("unknown grouped import")
	}
	if len(p.Files) == 0 {
		return nil, errors.New("no records to roll back")
	}
	links, err := nativeDatabaseLinks(req.Notebook)
	if err != nil {
		return nil, err
	}
	for _, l := range links {
		from, _, _ := strings.Cut(strings.TrimPrefix(l.From, "record:"), ":")
		to, _, _ := strings.Cut(strings.TrimPrefix(l.To, "record:"), ":")
		if ids[to] != ids[from] {
			return nil, errors.New("another database references these imported rows")
		}
	}
	raw, _ := json.Marshal([]any{"rollback-import", util.WorkspaceEpoch(), source, doc, p})
	res.Kit.Plan = resourceHash(raw)
	if req.Action == "preview_kit" {
		return res, nil
	}
	if req.Plan != res.Kit.Plan || req.Revision != s.revision {
		return nil, errors.New("review the grouped rollback again")
	}
	p.Events = []KnowledgeEvent{{Action: "rollback_import", Object: doc, Source: source, Time: time.Now().UTC(), Revision: rand.Text()}}
	if err = p.commit(path, j); err != nil {
		return nil, err
	}
	res.Revision = p.Events[0].Revision
	res.Kit.Applied = true
	return res, nil
}

type importSource struct {
	notionView *notionProjection
	Name       string         `json:"name"`
	Data       string         `json:"data"`
	Columns    []ImportColumn `json:"columns,omitempty"`
}
type importJoin struct {
	uniqueTuple bool
	From        string   `json:"from"`
	Columns     []string `json:"columns"`
	To          string   `json:"to"`
	Keys        []string `json:"keys"`
	Multiple    bool     `json:"multiple,omitempty"`
}
type importTableInfo struct {
	Formulas      []importFormula `json:"formulas,omitempty"`
	CachedColumns []int           `json:"cachedColumns,omitempty"`
	Columns       []ImportColumn  `json:"columns,omitempty"`
	Sample        [][]string      `json:"sample,omitempty"`
	Name          string          `json:"name"`
	Headers       []string        `json:"headers"`
	Rows          int             `json:"rows"`
}
type groupTable struct {
	sqlFields []sqliteField
	columns   []ImportColumn
	seed      *DatabaseTransfer
	rows      [][]string
	receipt   *ImportReceipt
}
type groupEdge struct {
	sharedTarget bool
	from, to     int
	field, back  string
	pairs        [][2]int
}
type importGroup struct {
	tables []groupTable
	edges  []groupEdge
}

func (q *TableImport) prepareGroup(name string, out *ImportSummary) (WorkspaceKit, *importGroup, error) {
	kit := WorkspaceKit{Version: 1, Name: name}
	g := &importGroup{}
	if q.LiveFormulas && q.Format != "xlsx" || q.GenerateTitles || q.NoHeader || q.Sheet != "" || q.ListSheets || len(q.Columns)+len(q.Links) > 0 || q.Profile != "" && q.Format != "csv" {
		return kit, nil, errors.New("review grouped tables separately from individual mappings")
	}
	sources := q.Tables
	switch q.Format {
	case "sqlite", "xlsx":
		if len(sources)+len(q.Relations) != 0 {
			return kit, nil, errors.New("use only the selected workbook or database")
		}
		list := &TableImport{Format: q.Format, Data: q.Data, ListSheets: true}
		if _, err := list.read(out); err != nil {
			return kit, nil, err
		}
		for _, s := range out.Sheets {
			sources = append(sources, importSource{Name: s})
		}
	case "csv":
		if q.Data != "" {
			return kit, nil, errors.New("supply named CSV tables only")
		}
		out.Relations = slices.Clone(q.Relations)
	default:
		return kit, nil, errors.New("choose Excel, SQLite or named CSV tables")
	}
	if len(sources) < 1 || len(sources) > 12 {
		return kit, nil, errors.New("choose 1 to 12 tables")
	}
	index := map[string]int{}
	total, cells := 0, 0
	for i, src := range sources {
		key := strings.ToLower(src.Name)
		if _, ok := index[key]; ok || strings.TrimSpace(key) == "" || len(key) > 160 {
			return kit, nil, errors.New("choose distinct table names")
		}
		index[key] = i
		input := TableImport{Format: q.Format, Data: src.Data, Inspect: true}
		if q.Format == "sqlite" || q.Format == "xlsx" {
			input.Data = q.Data
			input.Sheet = src.Name
		}
		s := &ImportSummary{}
		raw, err := input.read(s)
		if err != nil {
			return kit, nil, fmt.Errorf("%s: %w", src.Name, err)
		}
		if len(raw) == 0 && q.Format == "xlsx" {
			out.Links = append(out.Links, src.Name+" (empty)")
			continue
		}
		empty := len(raw) == 1
		if empty {
			// Use an empty placeholder only for schema inference, never for seeding.
			raw = append(raw, make([]string, len(raw[0])))
			raw[1][0] = "placeholder"
			if q.Format == "sqlite" {
				raw[1][0] = "1"
			}
		}
		if _, _, err = input.prepareRows(src.Name, s, raw); err != nil {
			return kit, nil, fmt.Errorf("%s: %w", src.Name, err)
		}
		if empty {
			s.Rows = 0
			if q.Format == "sqlite" {
				s.mapSQLiteFields(raw[:1], true)
			}
		}
		total += len(s.CSV)
		cells += s.Rows * (len(s.Columns) + 1)
		if total > transferSize || cells > 100000 {
			return kit, nil, errors.New("group exceeds 8 MiB normalized or 100000 cells")
		}
		out.Rows += s.Rows
		out.Duplicates += s.Duplicates
		info := importTableInfo{Name: src.Name, Headers: s.Headers, Rows: s.Rows, Formulas: s.Formulas, CachedColumns: s.CachedColumns}
		out.Relations = append(out.Relations, s.foreign...)
		// Use natural titles only when every record supplies one.
		quick := TableImport{Format: "csv", Data: s.CSV, GenerateTitles: true, notionView: src.notionView}
		for col, c := range s.Columns {
			if c.Type == "title" && !empty {
				quick.GenerateTitles = false
			} else if q.Format == "sqlite" {
				c.Type = s.sqlFields[col].kind
			} else {
				c.Type = "text"
			}
			quick.Columns = append(quick.Columns, c)
		}
		if q.Format == "csv" {
			if src.Columns != nil {
				if len(src.Columns) != len(s.Headers) {
					return kit, nil, fmt.Errorf("%s: map every column", src.Name)
				}
				titles := 0
				for _, column := range src.Columns {
					if column.Type == "title" {
						titles++
					}
				}
				if titles > 1 {
					return kit, nil, fmt.Errorf("%s: choose only one title column", src.Name)
				}
				quick.Columns = src.Columns
				quick.GenerateTitles = titles == 0
				if !empty {
					body, err := mappedGroupCSV(raw, src.Columns)
					if err != nil {
						return kit, nil, fmt.Errorf("%s: %w", src.Name, err)
					}
					quick.Data = body
				}
			}
			info.Columns = quick.Columns
			if q.Inspect && src.Columns == nil && !empty {
				info.Columns = s.Columns
				info.Sample = s.Sample
			}
		}
		out.Tables = append(out.Tables, info)
		if q.Format == "xlsx" && !empty {
			quick = input
			quick.Inspect = false
			quick.LiveFormulas = q.LiveFormulas && len(s.Formulas) > 0
			quick.GenerateTitles = !slices.ContainsFunc(s.Columns, func(c ImportColumn) bool { return c.Type == "title" })
			for _, f := range s.Formulas {
				out.Links = append(out.Links, src.Name+" / "+s.Headers[f.Column]+" = "+f.Expression)
			}
			for col, c := range s.Columns {
				if format := s.NumberFormats[col]; format != "" && c.Type == "number" {
					out.Links = append(out.Links, src.Name+" / "+s.Headers[col]+": "+string(format))
				}
			}
		}
		mapped := &ImportSummary{}
		var k WorkspaceKit
		var seed *DatabaseTransfer
		if empty {
			k, seed, err = quick.prepareRows(src.Name, mapped, [][]string{s.Headers, make([]string, len(s.Headers))})
		} else {
			k, seed, err = quick.prepare(src.Name, mapped)
		}
		if err != nil {
			return kit, nil, err
		}
		db := k.Databases[0]
		if q.Format == "sqlite" {
			for j := range db.Fields {
				f := &db.Fields[j]
				col := slices.Index(seed.Fields, f.ID)
				if col < 0 {
					continue
				}
				sql := s.sqlFields[col]
				f.Type = av.KeyType(sql.kind)
				f.Validation = sql.validation(sql.kind)
				label := src.Name + "." + f.Name + ": " + sql.kind
				if sql.integer {
					label += " (integer)"
				}
				if sql.unique {
					label += " (unique)"
				}
				out.Links = append(out.Links, label)
			}
		}
		db.ID = fmt.Sprintf("table%d", i)
		kit.Databases = append(kit.Databases, db)
		// Joins use source values, never generated titles or converted options.
		g.tables = append(g.tables, groupTable{columns: mapped.Columns, seed: seed, rows: raw[1 : 1+s.Rows], sqlFields: s.sqlFields})
	}
	if len(kit.Databases) == 0 {
		return kit, nil, errors.New("no populated worksheets")
	}
	if q.LiveFormulas && !slices.ContainsFunc(out.Tables, func(t importTableInfo) bool { return len(t.Formulas) > 0 }) {
		return kit, nil, errors.New("no supported worksheet formulas to translate")
	}
	if len(out.Relations) > 64 {
		return kit, nil, errors.New("at most 64 table relationships")
	}
	for i, r := range out.Relations {
		a, ok := index[strings.ToLower(r.From)]
		b, found := index[strings.ToLower(r.To)]
		if !ok || !found || len(r.Columns) == 0 || len(r.Columns) != len(r.Keys) || r.Multiple && len(r.Keys) != 1 {
			return kit, nil, errors.New("invalid linked table or key list")
		}
		edge := groupEdge{from: a, to: b, field: fmt.Sprintf("ref%d", i), back: fmt.Sprintf("back%d", i)}
		if q.Format != "sqlite" {
			if err := g.resolve(&edge, r, out.Tables); err != nil {
				return kit, nil, fmt.Errorf("%s -> %s: %w", r.From, r.To, err)
			}
		}
		g.edges = append(g.edges, edge)
		left, right := &kit.Databases[a], &kit.Databases[b]
		pair := func(db, dst *KitDatabase, id, back, label string) {
			db.Fields = append(db.Fields, KitField{ID: id, Name: label, Type: av.KeyTypeRelation, Relation: &av.Relation{AvID: dst.ID, IsTwoWay: true, BackKeyID: back}})
		}
		pair(left, right, edge.field, edge.back, fmt.Sprintf("%s / Link %d", r.Columns[0], i+1))
		if q.Format == "sqlite" {
			left.Fields[len(left.Fields)-1].Validation = &av.FieldValidation{MaxLinks: 1}
		}
		pair(right, left, edge.back, edge.field, fmt.Sprintf("%s / Back %d", r.From, i+1))
	}
	if q.Format == "sqlite" && len(g.edges) > 0 {
		if err := g.resolveSQLite(q.Data, out.Tables, out.Relations); err != nil {
			return kit, nil, err
		}
		for i, edge := range g.edges {
			r := out.Relations[i]
			unique := r.uniqueTuple
			if len(r.Columns) == 1 {
				unique = slices.ContainsFunc(g.tables[edge.from].sqlFields, func(f sqliteField) bool { return f.unique && strings.EqualFold(f.name, r.Columns[0]) })
			}
			if !unique || edge.sharedTarget {
				continue
			}
			for j, f := range kit.Databases[edge.to].Fields {
				if f.ID == edge.back {
					kit.Databases[edge.to].Fields[j].Validation = &av.FieldValidation{MaxLinks: 1}
					out.Links = append(out.Links, fmt.Sprintf("%s.%s -> %s (one-to-one)", r.From, strings.Join(r.Columns, ", "), r.To))
				}
			}
		}
	}
	return kit, g, nil
}

func mappedGroupCSV(raw [][]string, columns []ImportColumn) (string, error) {
	var buf strings.Builder
	w := csv.NewWriter(&buf)
	for i, source := range raw {
		row := slices.Clone(source)
		if i > 0 {
			for j, c := range columns {
				v := row[j]
				if c.Type != "mSelect" || v == "" || strings.HasPrefix(v, "[") {
					continue
				}
				reader := csv.NewReader(strings.NewReader(v))
				reader.TrimLeadingSpace = true
				list, err := reader.ReadAll()
				if err != nil || len(list) != 1 {
					return "", fmt.Errorf("invalid option list at row %d, column %d", i+1, j+1)
				}
				data, _ := json.Marshal(list[0])
				row[j] = string(data)
			}
		}
		if err := w.Write(row); err != nil {
			return "", err
		}
	}
	w.Flush()
	return buf.String(), w.Error()
}

func (g *importGroup) resolve(e *groupEdge, r importJoin, tables []importTableInfo) error {
	keys := func(table int, names []string) ([]string, error) {
		t := g.tables[table]
		values := make([][]string, len(t.rows))
		missing := make([]bool, len(t.rows))
		for _, name := range names {
			col := slices.IndexFunc(tables[table].Headers, func(h string) bool { return strings.EqualFold(h, name) })
			if col < 0 {
				return nil, fmt.Errorf("unknown column %q", name)
			}
			for i, row := range t.rows {
				if row[col] == "" {
					missing[i] = true
				}
				values[i] = append(values[i], row[col])
			}
		}
		result := make([]string, len(values))
		for i, v := range values {
			if missing[i] {
				continue
			}
			if r.Multiple {
				result[i] = v[0]
			} else {
				raw, _ := json.Marshal(v)
				result[i] = string(raw)
			}
		}
		return result, nil
	}
	to, err := keys(e.to, r.Keys)
	if err != nil {
		return err
	}
	from, err := keys(e.from, r.Columns)
	if err != nil {
		return err
	}
	idx := map[string]int{}
	for i, v := range to {
		if v == "" {
			continue
		}
		if _, ok := idx[v]; ok {
			return errors.New("ambiguous destination key")
		}
		idx[v] = i
	}
	for i, v := range from {
		if v == "" {
			continue
		}
		names := []string{v}
		if _, ok := idx[v]; !ok && r.Multiple {
			reader := csv.NewReader(strings.NewReader(v))
			reader.TrimLeadingSpace = true
			rows, err := reader.ReadAll()
			if err != nil || len(rows) != 1 {
				return fmt.Errorf("invalid list at row %d", i+2)
			}
			names = rows[0]
		}
		seen := map[int]bool{}
		for _, s := range names {
			j, ok := idx[s]
			if !ok {
				return fmt.Errorf("unresolved key at row %d", i+2)
			}
			if !seen[j] {
				e.pairs = append(e.pairs, [2]int{i, j})
				seen[j] = true
			}
			if len(e.pairs) > 10000 {
				return errors.New("more than 10000 links")
			}
		}
	}
	return nil
}

// Resolve both ends after all native record IDs exist, including circular references.
func (g *importGroup) connect(files []kitFile, kit WorkspaceKit, targets map[string]*kitTarget) error {
	dbs := make([]*av.AttributeView, len(files))
	for i, f := range files {
		db, err := av.DecodeDatabaseForInspection(f.Data, f.ID)
		if err != nil {
			return err
		}
		if len(db.GetBlockKeyValues().Values) != len(g.tables[i].rows) {
			return errors.New("unexpected imported row count")
		}
		dbs[i] = db
	}
	for _, edge := range g.edges {
		a, b := edge.from, edge.to
		left, err := dbs[a].GetKeyValues(targets[kit.Databases[a].ID].ids[edge.field])
		if err != nil {
			return err
		}
		right, err := dbs[b].GetKeyValues(targets[kit.Databases[b].ID].ids[edge.back])
		if err != nil {
			return err
		}
		add := func(col *av.KeyValues) func(string, string, string) {
			cells := map[string]*av.ValueRelation{}
			return func(id, target, token string) {
				c := cells[id]
				if c == nil {
					c = &av.ValueRelation{EdgeIDs: map[string]string{}}
					cells[id] = c
					col.Values = append(col.Values, &av.Value{ID: ast.NewNodeID(), BlockID: id, KeyID: col.Key.ID, Type: av.KeyTypeRelation, IsDetached: true, Relation: c})
				}
				c.BlockIDs = append(c.BlockIDs, target)
				c.EdgeIDs[target] = token
			}
		}
		fwd, rev := add(left), add(right)
		for _, pair := range edge.pairs {
			x, y := dbs[a].GetBlockKeyValues().Values[pair[0]].BlockID, dbs[b].GetBlockKeyValues().Values[pair[1]].BlockID
			token := ast.NewNodeID()
			fwd(x, y, token)
			rev(y, x, token)
		}
	}
	for i, db := range dbs {
		raw, err := json.Marshal(db)
		if err != nil {
			return err
		}
		f := &files[i]
		f.Data, f.After = raw, resourceHash(raw)
		f.Recovery.Revision = f.After
		g.tables[i].receipt.Revision = f.After
	}
	return nil
}
