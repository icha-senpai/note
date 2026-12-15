// Scribli contributors. SPDX-License-Identifier: AGPL-3.0-or-later
package model

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"regexp"
	"strconv"
	"strings"

	"google.golang.org/protobuf/encoding/protowire"
)

type ankiField struct {
	Name string
	Ord  int
}

type ankiTemplate struct {
	ankiField
	QFmt, AFmt string
}

type ankiModel struct {
	Name  string
	Flds  []ankiField
	Tmpls []ankiTemplate
}

func ankiModels(ctx context.Context, c *sql.Conn) (map[string]*ankiModel, error) {
	var legacy, modern bool
	if err := c.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM pragma_table_info('col') WHERE name='models'), EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='templates')`).Scan(&legacy, &modern); err != nil {
		return nil, err
	}
	models := map[string]*ankiModel{}
	if !modern {
		if legacy {
			var raw string
			if err := c.QueryRowContext(ctx, `SELECT coalesce(models,'') FROM col LIMIT 1`).Scan(&raw); err != nil {
				return nil, err
			}
			if raw != "" {
				if err := json.Unmarshal([]byte(raw), &models); err != nil {
					return nil, err
				}
			}
		}
		return models, nil
	}
	fields, err := c.QueryContext(ctx, `SELECT n.id,n.name,f.ord,f.name FROM notetypes n JOIN fields f ON f.ntid=n.id ORDER BY n.id,f.ord`)
	if err != nil {
		return nil, err
	}
	defer fields.Close()
	for fields.Next() {
		var id, name string
		var f ankiField
		if err = fields.Scan(&id, &name, &f.Ord, &f.Name); err != nil {
			return nil, err
		}
		if models[id] == nil {
			models[id] = &ankiModel{Name: name}
		}
		models[id].Flds = append(models[id].Flds, f)
	}
	if err = fields.Err(); err != nil {
		return nil, err
	}
	rows, err := c.QueryContext(ctx, `SELECT ntid,ord,name,config FROM templates ORDER BY ntid,ord`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id string
		var t ankiTemplate
		var data []byte
		if err = rows.Scan(&id, &t.Ord, &t.Name, &data); err != nil {
			return nil, err
		}
		if models[id] == nil {
			return nil, errors.New("missing Anki field definitions")
		}
		for len(data) > 0 {
			num, typ, n := protowire.ConsumeTag(data)
			if n < 0 {
				return nil, protowire.ParseError(n)
			}
			data = data[n:]
			size := protowire.ConsumeFieldValue(num, typ, data)
			if size < 0 {
				return nil, protowire.ParseError(size)
			}
			if typ == protowire.BytesType && (num == 1 || num == 2) {
				v, _ := protowire.ConsumeString(data)
				if num == 1 {
					t.QFmt = v
				} else {
					t.AFmt = v
				}
			}
			data = data[size:]
		}
		models[id].Tmpls = append(models[id].Tmpls, t)
	}
	return models, rows.Err()
}

var clozeStart = regexp.MustCompile(`^\{\{c([0-9]+)::`)
var clozeToken = regexp.MustCompile(`\{\{c[0-9]+::|::|\}\}`)

func renderCloze(text string, ord int, answer bool) (string, error) {
	return renderAnkiCloze(text, ord, answer, nil)
}

func renderAnkiCloze(text string, ord int, answer bool, targets *[]string) (string, error) {
	type frame struct {
		active, hint   bool
		content, label strings.Builder
	}
	stack := []*frame{{}}
	matched := false
	for len(text) > 0 {
		top := stack[len(stack)-1]
		dst := &top.content
		if top.hint {
			dst = &top.label
		}
		pos := clozeToken.FindStringIndex(text)
		if pos == nil {
			dst.WriteString(text)
			break
		}
		dst.WriteString(text[:pos[0]])
		token := text[pos[0]:pos[1]]
		text = text[pos[1]:]
		switch {
		case strings.HasPrefix(token, "{{"):
			if len(stack) > 32 {
				return "", errors.New("Anki cloze nesting exceeds 32 levels")
			}
			active := clozeStart.FindStringSubmatch(token)[1] == strconv.Itoa(ord+1)
			matched = matched || active
			stack = append(stack, &frame{active: active})
		case len(stack) == 1:
			dst.WriteString(token)
		case token == "::" && !top.hint:
			top.hint = true
		case token == "}}":
			stack = stack[:len(stack)-1]
			parent := stack[len(stack)-1]
			value := top.content.String()
			if top.active {
				if targets != nil {
					*targets = append(*targets, ankiPlain(value))
				}
				if answer {
					value = "<b>" + value + "</b>"
				} else {
					label := top.label.String()
					if label == "" {
						label = "..."
					}
					value = "[" + label + "]"
				}
			}
			if parent.hint {
				parent.label.WriteString(value)
			} else {
				parent.content.WriteString(value)
			}
		default:
			dst.WriteString(token)
		}
	}
	if !matched || len(stack) != 1 {
		return "", errors.New("missing or malformed Anki cloze")
	}
	return stack[0].content.String(), nil
}

var templateTag = regexp.MustCompile(`\{\{([^{}]+)\}\}`)
var ankiTag = regexp.MustCompile(`<[^>]*>`)
var activeCardMarkup = regexp.MustCompile(`(?i)<\s*(script|iframe|object|embed|style)\b`)

type ankiPrompt = StudyPrompt

var ankiBreak = regexp.MustCompile(`(?i)<(?:br\s*/?|/p|/div)>`)

func ankiPlain(value string) string {
	text := ankiTag.ReplaceAllString(ankiBreak.ReplaceAllString(ankiSound.ReplaceAllString(value, ""), " "), "")
	return strings.Join(strings.Fields(html.UnescapeString(text)), " ")
}

func (m *ankiModel) render(parts []string, ord int, deck, tags string, prompt *ankiPrompt) ([]string, error) {
	subdeck := deck
	if i := strings.LastIndex(deck, "::"); i >= 0 {
		subdeck = deck[i+2:]
	}
	values := map[string]string{"Tags": html.EscapeString(tags), "Deck": html.EscapeString(deck), "Subdeck": html.EscapeString(subdeck), "Type": html.EscapeString(m.Name)}
	for _, f := range m.Flds {
		if f.Ord < 0 || f.Ord >= len(parts) {
			return nil, errors.New("invalid Anki field order")
		}
		values[f.Name] = parts[f.Ord]
	}
	for _, t := range m.Tmpls {
		if t.Ord != ord && !(t.Ord == 0 && strings.Contains(t.QFmt, "cloze:")) {
			continue
		}
		values["Card"] = html.EscapeString(t.Name)
		result := []string{}
		for side, source := range []string{t.QFmt, t.AFmt} {
			if len(source) > 256<<10 || source == "" || activeCardMarkup.MatchString(source) {
				return nil, errors.New("unsupported active or empty Anki template")
			}
			var buf strings.Builder
			var sections []string
			skip := 0
			for len(source) > 0 {
				loc := templateTag.FindStringSubmatchIndex(source)
				if loc == nil {
					if skip == 0 {
						buf.WriteString(source)
					}
					break
				}
				if skip == 0 {
					buf.WriteString(source[:loc[0]])
				}
				name := strings.TrimSpace(source[loc[2]:loc[3]])
				source = source[loc[1]:]
				if name == "" {
					return nil, errors.New("empty Anki field")
				}
				if name[0] == '/' {
					if len(sections) == 0 || sections[len(sections)-1] != name[1:] {
						return nil, errors.New("invalid Anki section")
					}
					sections = sections[:len(sections)-1]
					if skip > 0 {
						skip--
					}
					continue
				}
				if name[0] == '#' || name[0] == '^' {
					sections = append(sections, name[1:])
					if skip > 0 || (strings.TrimSpace(values[name[1:]]) == "") == (name[0] == '#') {
						skip++
					}
					continue
				}
				if skip > 0 {
					continue
				}
				if strings.HasPrefix(name, "!") {
					continue
				}
				filter, key, ok := strings.Cut(name, ":")
				if !ok {
					filter, key = "", name
				}
				typedCloze := filter == "type" && strings.HasPrefix(key, "cloze:")
				if typedCloze {
					key = strings.TrimPrefix(key, "cloze:")
				}
				value, found := values[key]
				if !found {
					return nil, fmt.Errorf("unknown Anki field %q", key)
				}
				switch filter {
				case "":
				case "text":
					value = ankiTag.ReplaceAllString(value, "")
				case "hint":
					if side == 0 {
						if hint := ankiPlain(value); hint != "" {
							if len(prompt.Hints) >= 32 || len(hint) > 4096 {
								return nil, errors.New("Anki hint exceeds review limits")
							}
							prompt.Hints = append(prompt.Hints, hint)
						}
						value = ""
					}
				case "type":
					expected := ankiPlain(value)
					if typedCloze {
						var targets []string
						if _, err := renderAnkiCloze(value, ord, true, &targets); err != nil {
							return nil, err
						}
						expected = strings.Join(targets, ", ")
					}
					if side == 0 {
						if expected == "" || len(expected) > 4096 || prompt.Answer != "" && prompt.Answer != expected {
							return nil, errors.New("expected one nonempty Anki typing target up to 4096 bytes")
						}
						prompt.Answer = expected
						value = ""
					} else {
						value = html.EscapeString(expected)
					}
				case "cloze":
					var err error
					value, err = renderCloze(value, ord, side == 1)
					if err != nil {
						return nil, err
					}
				default:
					return nil, fmt.Errorf("unsupported Anki filter %q", filter)
				}
				if buf.Len()+len(value) > 8<<20 {
					return nil, errors.New("rendered Anki card exceeds limit")
				}
				buf.WriteString(value)
			}
			if len(sections) > 0 {
				return nil, errors.New("unclosed Anki section")
			}
			result = append(result, buf.String())
			values["FrontSide"] = result[0]
		}
		return result, nil
	}
	return nil, errors.New("missing Anki card template")
}
