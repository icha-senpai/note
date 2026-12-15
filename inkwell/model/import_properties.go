// Scribli contributors. SPDX-License-Identifier: AGPL-3.0-or-later
package model

import (
	"bytes"
	"encoding/csv"
	"encoding/json"
	"strings"

	"gopkg.in/yaml.v3"
)

type propertyIndex struct {
	names   []string
	rows    []map[string]string
	scalar  map[string]bool
	text    map[string]bool
	size    int
	skipped int
}

// Read YAML nodes, not decoded Go numbers: identifiers like 0003 must stay
// intact. Do not expand aliases or instantiate custom YAML types.
func (p *propertyIndex) add(doc *obsidianDocPlan, data []byte) {
	data = bytes.TrimPrefix(data, []byte("\xef\xbb\xbf"))
	if !bytes.HasPrefix(data, []byte("---\n")) && !bytes.HasPrefix(data, []byte("---\r\n")) {
		return
	}
	p.skipped++
	head := strings.ReplaceAll(string(data[:min(len(data), 256<<10)]), "\r\n", "\n")
	body, _, ok := strings.Cut(head[4:]+"\n", "\n---\n")
	if !ok {
		return
	}
	var node yaml.Node
	if yaml.Unmarshal([]byte(body), &node) != nil || len(node.Content) != 1 || node.Content[0].Kind != yaml.MappingNode {
		return
	}
	if p.text == nil {
		p.text = map[string]bool{}
		p.scalar = map[string]bool{}
	}
	row := map[string]string{"Document": doc.Title, "Scribli page": "scribli://blocks/" + doc.ID}
	fields := node.Content[0].Content
	partial := false
	for i := 0; i < len(fields); i += 2 {
		name, val := strings.TrimSpace(fields[i].Value), fields[i+1]
		if name == "" || len(name) > 140 || snapshotHeader(name) || fields[i].Kind != yaml.ScalarNode {
			partial = true
			continue
		}
		if strings.EqualFold(name, "Document") || strings.EqualFold(name, "Scribli page") {
			name = "Property / " + name
		}
		if _, duplicate := row[name]; duplicate {
			partial = true
			continue
		}
		switch val.Kind {
		case yaml.ScalarNode:
			if val.Tag == "!!null" {
				continue
			}
			row[name] = val.Value
			p.scalar[name] = true
			if val.Tag == "!!str" {
				p.text[name] = true
			}
		case yaml.SequenceNode:
			values := []string{}
			for _, v := range val.Content {
				if v.Kind != yaml.ScalarNode {
					break
				}
				values = append(values, v.Value)
			}
			if len(values) != len(val.Content) {
				partial = true
				continue
			}
			raw, _ := json.Marshal(values)
			row[name] = string(raw)
		default:
			partial = true
			continue
		}
		if len(row[name]) > 65536 {
			delete(row, name)
			partial = true
			continue
		}
		p.size += len(row[name]) + len(name)
		if p.size > transferSize {
			return
		}
		found := false
		for _, key := range p.names {
			if key == name {
				found = true
				break
			}
		}
		if !found {
			if len(p.names) >= 127 {
				partial = true
				delete(row, name)
				continue
			}
			p.names = append(p.names, name)
		}
	}
	if len(row) > 2 {
		p.rows = append(p.rows, row)
	}
	if !partial {
		p.skipped--
	}
}

// Fall back for the entire field rather than collapsing repeated list
// entries, losing order-sensitive data or blocking the notebook import.
func (p *propertyIndex) selectable(name string) bool {
	if p.scalar[name] {
		return false
	}
	options := map[string]bool{}
	for _, row := range p.rows {
		if row[name] == "" {
			continue
		}
		var values []string
		if json.Unmarshal([]byte(row[name]), &values) != nil || len(values) == 0 {
			return false
		}
		seen := map[string]bool{}
		for _, value := range values {
			if strings.TrimSpace(value) == "" || len(value) > 160 || seen[value] {
				return false
			}
			seen[value], options[value] = true, true
			if len(options) > 256 {
				return false
			}
		}
	}
	return len(options) > 0
}

func (p *propertyIndex) plan(v *obsidianVaultContext) {
	if p.skipped > 0 {
		v.Analysis.Warnings = append(v.Analysis.Warnings, "Some frontmatter is preserved only in the original notes.")
	}
	if len(p.rows) == 0 {
		return
	}
	if p.size > transferSize || len(p.rows)*(len(p.names)+2) > 10000 {
		v.Analysis.Warnings = append(v.Analysis.Warnings, "Property index exceeds import limits; keeping frontmatter in notes.")
		return
	}
	headers := append([]string{"Document", "Scribli page"}, p.names...)
	var buf strings.Builder
	w := csv.NewWriter(&buf)
	w.Write(headers)
	for _, r := range p.rows {
		row := make([]string, len(headers))
		for i, key := range headers {
			row[i] = r[key]
		}
		w.Write(row)
	}
	w.Flush()
	q := &TableImport{Format: "csv", Data: buf.String(), Inspect: true, AllowDuplicate: true}
	s := &ImportSummary{}
	if _, _, err := q.prepare("", s); err != nil {
		v.Analysis.Warnings = append(v.Analysis.Warnings, err.Error())
		return
	}
	for i, c := range s.Columns {
		if i == 0 {
			s.Columns[i].Type = "title"
		} else if i > 1 && p.selectable(headers[i]) {
			s.Columns[i].Type = "mSelect"
		} else if c.Type == "title" || p.text[headers[i]] {
			s.Columns[i].Type = "text"
		}
	}
	q.Inspect = false
	q.properties = true
	q.Columns = s.Columns
	v.Analysis.Properties = s.Columns
	v.Analysis.PropertyRows = len(p.rows)
	v.properties = q
}
