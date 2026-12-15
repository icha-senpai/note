// Scribli contributors. SPDX-License-Identifier: AGPL-3.0-or-later
package model

import (
	"encoding/csv"
	"encoding/json"
	"fmt"
	"net/url"
	"path"
	"regexp"
	"strconv"
	"strings"
)

// A companion CSV records membership, not the filter expression. Match
// projected columns exactly; identical records are safe only as a full set.
func notionMembership(full, visible [][]string) ([]bool, error) {
	if len(full) < 2 || len(visible) == 0 || len(visible[0]) == 0 {
		return nil, fmt.Errorf("missing headers")
	}
	headers := map[string]int{}
	for i, name := range full[0] {
		if _, ok := headers[name]; ok || name == "" {
			return nil, fmt.Errorf("ambiguous full-table header")
		}
		headers[name] = i
	}
	projection := make([]int, len(visible[0]))
	for j, name := range visible[0] {
		i, ok := headers[name]
		if !ok {
			return nil, fmt.Errorf("unknown or repeated view header %q", name)
		}
		projection[j] = i
		delete(headers, name)
	}
	selected := map[string]int{}
	for _, row := range visible[1:] {
		key, _ := json.Marshal(row)
		selected[string(key)]++
	}
	indices := map[string][]int{}
	for i, row := range full[1:] {
		values := make([]string, len(projection))
		for j, col := range projection {
			values[j] = row[col]
		}
		key, _ := json.Marshal(values)
		if selected[string(key)] > 0 {
			indices[string(key)] = append(indices[string(key)], i)
		}
	}
	flags := make([]bool, len(full)-1)
	for key, n := range selected {
		if len(indices[key]) != n {
			return nil, fmt.Errorf("view rows are missing or ambiguous")
		}
		for _, i := range indices[key] {
			flags[i] = true
		}
	}
	return flags, nil
}

func (v *obsidianVaultContext) planNotionView(t *archiveTable, full [][]string, original []byte) error {
	stem, ok := strings.CutSuffix(t.parent, "_all.csv")
	if !ok || notionID(path.Base(stem)) == "" {
		return nil
	}
	asset := v.Assets[stem+".csv"]
	if asset == nil {
		return nil
	}
	if asset.Source.Size > transferSize || len(t.columns) >= 127 || (len(full)-1)*(len(t.columns)+2) > 10000 {
		return fmt.Errorf("view exceeds import limits")
	}
	raw, err := readStableObsidianFile(asset.Source)
	if err != nil {
		return err
	}
	visible, err := (&TableImport{Format: "csv", Data: string(raw)}).read(&ImportSummary{})
	if err != nil {
		return err
	}
	// Use the original header row: auto-disambiguated duplicate labels
	// cannot establish identity for a projected companion CSV.
	full[0], err = csv.NewReader(strings.NewReader(strings.TrimPrefix(string(original), "\ufeff"))).Read()
	if err != nil {
		return err
	}
	flags, err := notionMembership(full, visible)
	if err != nil {
		return err
	}
	field := "In exported view"
	used := map[string]bool{}
	for _, h := range t.headers {
		used[strings.ToLower(h)] = true
	}
	for n := 2; used[strings.ToLower(field)]; n++ {
		field = fmt.Sprintf("In exported view (%d)", n)
	}
	full[0] = append(full[0], field)
	for i, flag := range flags {
		full[i+1] = append(full[i+1], strconv.FormatBool(flag))
	}
	var buf strings.Builder
	if err = csv.NewWriter(&buf).WriteAll(full); err != nil {
		return err
	}
	if buf.Len() > transferSize {
		return fmt.Errorf("normalized view exceeds 8 MiB")
	}
	t.viewData = buf.String()
	t.view = &notionProjection{field: fmt.Sprintf("col%d", len(t.columns))}
	for _, header := range visible[0] {
		for i, h := range full[0][:len(t.columns)] {
			if h != header || t.columns[i].Type == "title" {
				continue
			}
			t.view.columns = append(t.view.columns, fmt.Sprintf("col%d", i))
		}
	}
	t.headers = append(t.headers, field)
	t.columns = append(t.columns, ImportColumn{Name: field, Type: "checkbox"})
	v.Analysis.Tables = append(v.Analysis.Tables, fmt.Sprintf("%s / Exported view: %d of %d records (editable membership, not the original rule)", t.name, len(visible)-1, len(flags)))
	return nil
}

var notionSuffix = regexp.MustCompile(`(?i)(?:^|[ -])([a-f0-9]{8}-?[a-f0-9]{4}-?[a-f0-9]{4}-?[a-f0-9]{4}-?[a-f0-9]{12})$`)
var notionURLs = regexp.MustCompile(`https://[a-zA-Z0-9.-]+/[^\s),]+`)

func notionID(name string) string {
	if m := notionSuffix.FindStringSubmatch(name); m != nil {
		return strings.ToLower(strings.ReplaceAll(m[1], "-", ""))
	}
	return ""
}

func notionLinkID(s string) string {
	if !strings.HasPrefix(s, "https://") {
		return ""
	}
	u, e := url.Parse(s)
	if e != nil || u.User != nil || u.Port() != "" {
		return ""
	}
	host := strings.ToLower(u.Hostname())
	if host != "notion.so" && !strings.HasSuffix(host, ".notion.so") && !strings.HasSuffix(host, ".notion.site") {
		return ""
	}
	if id := notionID(u.Query().Get("p")); id != "" {
		return id
	}
	return notionID(path.Base(u.Path))
}

func (v *obsidianVaultContext) indexNotionPages() {
	v.notionPages = map[string]*obsidianDocPlan{}
	for _, doc := range v.Docs {
		if doc.Synthetic {
			continue
		}
		id := notionID(strings.TrimSuffix(path.Base(doc.RelPath), ".csv"))
		if id == "" {
			continue
		}
		if _, exists := v.notionPages[id]; exists {
			v.notionPages[id] = nil
		} else {
			v.notionPages[id] = doc
		}
	}
}

// A Notion row export has a page in the directory named after its CSV.
// Match only unique page titles within that directory; never guess from a
// workspace-wide title or follow a remote URL.
func (v *obsidianVaultContext) planNotionTables() error {
	tables := v.Export.tables
	if len(v.notionPages) == 0 || len(tables) == 0 || len(tables) > 12 {
		return nil
	}
	q := &TableImport{AllTables: true, Format: "csv", AllowDuplicate: true}
	rows := make([][][]string, len(tables))
	owner := map[string]int{}
	total := 0
	for i, t := range tables {
		src := v.Assets[t.parent].Source
		total += int(src.Size)
		if total > transferSize {
			v.Analysis.Warnings = append(v.Analysis.Warnings, "Linked tables exceed 8 MiB; importing separately")
			return nil
		}
		raw, err := readStableObsidianFile(src)
		if err != nil {
			return err
		}
		data, err := (&TableImport{Format: "csv", Data: t.sourceData(raw)}).read(&ImportSummary{})
		if err != nil {
			return err
		}
		head := append([]string{}, t.headers...)
		for _, h := range head {
			if strings.EqualFold(h, "Notion page ID") || strings.EqualFold(h, "Scribli page") {
				return nil
			}
		}
		data[0] = append(head, "Notion page ID", "Scribli page")
		dir := strings.TrimSuffix(strings.TrimSuffix(t.parent, ".csv"), "_all")
		// Some Notion exports put the database UUID on the CSV only.
		shortDir := obsidianPathKey(path.Join(path.Dir(dir), strings.TrimSpace(notionSuffix.ReplaceAllString(path.Base(dir), ""))))
		if shortDir != dir {
			for _, other := range tables {
				if other.parent == t.parent {
					continue
				}
				otherDir := strings.TrimSuffix(strings.TrimSuffix(other.parent, ".csv"), "_all")
				if obsidianPathKey(path.Join(path.Dir(otherDir), strings.TrimSpace(notionSuffix.ReplaceAllString(path.Base(otherDir), "")))) == shortDir {
					shortDir = dir
					break
				}
			}
		}
		pages := map[string]string{}
		for id, doc := range v.notionPages {
			if doc == nil || strings.HasSuffix(strings.ToLower(doc.RelPath), ".csv") {
				continue
			}
			parent := obsidianPathKey(path.Dir(doc.RelPath))
			if parent != dir && (shortDir == "" || parent != shortDir) {
				continue
			}
			title := strings.TrimSpace(notionSuffix.ReplaceAllString(path.Base(doc.RelPath), ""))
			if _, ok := pages[title]; ok {
				pages[title] = ""
			} else {
				pages[title] = id
			}
		}
		titleCol := 0
		for j, h := range t.headers {
			if strings.EqualFold(h, "Name") || strings.EqualFold(h, "Title") {
				titleCol = j
				break
			}
		}
		counts := map[string]int{}
		for _, r := range data[1:] {
			counts[r[titleCol]]++
		}
		for j, r := range data[1:] {
			id, link := "", ""
			if candidate := pages[r[titleCol]]; candidate != "" && counts[r[titleCol]] == 1 {
				if _, exists := owner[candidate]; exists {
					return nil
				}
				id = candidate
				owner[id] = i
				link = "scribli://blocks/" + v.notionPages[id].ID
			}
			data[j+1] = append(r, id, link)
		}
		rows[i] = data
	}
	if len(owner) == 0 {
		return nil
	}
	for i, t := range tables {
		data := rows[i]
		for col, h := range t.headers {
			if t.viewData != "" && col == len(t.headers)-1 {
				continue
			}
			target := -1
			valid := true
			values := make([]string, len(data))
			for j, r := range data[1:] {
				if r[col] == "" {
					continue
				}
				links := notionURLs.FindAllString(r[col], -1)
				if len(links) == 0 {
					valid = false
					break
				}
				var ids []string
				for _, link := range links {
					id := notionLinkID(link)
					dst, ok := owner[id]
					if !ok || target >= 0 && target != dst {
						valid = false
						break
					}
					target = dst
					ids = append(ids, id)
				}
				values[j+1] = strings.Join(ids, ",")
			}
			if !valid || target < 0 {
				continue
			}
			key := h + " / Page IDs"
			for _, existing := range data[0] {
				if strings.EqualFold(existing, key) {
					valid = false
				}
			}
			if !valid {
				continue
			}
			values[0] = key
			for j := range data {
				data[j] = append(data[j], values[j])
			}
			q.Relations = append(q.Relations, importJoin{From: t.name, Columns: []string{key}, To: tables[target].name, Keys: []string{"Notion page ID"}, Multiple: true})
		}
		var buf strings.Builder
		if err := csv.NewWriter(&buf).WriteAll(data); err != nil {
			return err
		}
		columns := append([]ImportColumn(nil), t.columns...)
		for _, header := range data[0][len(t.columns):] {
			columns = append(columns, ImportColumn{Name: header, Type: "text"})
		}
		q.Tables = append(q.Tables, importSource{Name: t.name, Data: buf.String(), Columns: columns, notionView: t.view})
	}
	kit, _, err := q.prepareGroup("Linked tables", &ImportSummary{})
	if err == nil {
		for _, d := range kit.Databases {
			if len(d.Fields) > 128 {
				err = fmt.Errorf("too many fields in %s", d.Name)
			}
		}
	}
	if err != nil {
		v.Analysis.Warnings = append(v.Analysis.Warnings, "Keeping separate tables: "+err.Error())
		return nil
	}
	v.Export.linked = q
	v.Analysis.Tables = append(v.Analysis.Tables, fmt.Sprintf("Linked tables: %d pages, %d reciprocal relations", len(owner), len(q.Relations)))
	return nil
}
