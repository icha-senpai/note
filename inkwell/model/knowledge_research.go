// Scribli - Refactor your thinking
// SPDX-License-Identifier: AGPL-3.0-or-later

package model

import (
	"errors"
	"regexp"
	"slices"
	"strings"
	"unicode"

	"github.com/icha-senpai/note/third_party/forks/lute/ast"
)

type ResearchSource struct {
	ID         string `json:"id"`
	Title      string `json:"title"`
	Author     string `json:"author"`
	Date       string `json:"date"`
	Identifier string `json:"identifier"`
}

type ResearchCitation struct {
	Source  string `json:"source"`
	Locator string `json:"locator"`
}

func (c ResearchCitation) suffix() string {
	if c.Locator == "" {
		return ""
	}
	return ", " + c.Locator
}

var researchKey = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$`)
var referenceMarkdown = strings.NewReplacer(`\`, `\\`, "<", "&lt;", ">", "&gt;", "[", `\[`, "]", `\]`, "*", `\*`, "_", `\_`, "`", "\\`").Replace

func (m *Manuscript) validateSources() error {
	if len(m.Sources) > 1000 {
		return errors.New("too many research sources")
	}
	seen := map[string]bool{}
	for _, src := range m.Sources {
		if !researchKey.MatchString(src.ID) || seen[src.ID] || strings.TrimSpace(src.Title) == "" || len(src.Title) > 1024 || len(src.Author) > 512 || len(src.Date) > 128 || len(src.Identifier) > 2048 || strings.IndexFunc(src.Title+src.Author+src.Date+src.Identifier, unicode.IsControl) >= 0 {
			return errors.New("invalid or duplicate research source")
		}
		seen[src.ID] = true
	}
	return nil
}

func (m *Manuscript) validateCitations(cites []ResearchCitation) error {
	if len(cites) > 64 {
		return errors.New("too many citations")
	}
	seen := map[ResearchCitation]bool{}
	for _, cite := range cites {
		if seen[cite] || len(cite.Locator) > 512 || strings.IndexFunc(cite.Locator, unicode.IsControl) >= 0 || !slices.ContainsFunc(m.Sources, func(s ResearchSource) bool { return s.ID == cite.Source }) {
			return errors.New("unknown source, duplicate citation or invalid locator")
		}
		seen[cite] = true
	}
	return nil
}

type bibliography struct {
	labels  map[string]string
	numbers map[string]int
	refs    []string
}

func (m Manuscript) bibliography() *bibliography {
	b := &bibliography{labels: map[string]string{}, numbers: map[string]int{}}
	for _, src := range m.Sources {
		parts := []string{src.Author, src.Title, src.Date, src.Identifier}
		b.labels[src.ID] = strings.Join(slices.DeleteFunc(parts, func(s string) bool { return s == "" }), ". ")
	}
	return b
}

func (b *bibliography) number(key string) int {
	if n := b.numbers[key]; n > 0 {
		return n
	}
	b.refs = append(b.refs, b.labels[key])
	b.numbers[key] = len(b.refs)
	return len(b.refs)
}

// A section-only restore must neither rewrite a shared source nor attribute
// the old passage to the current edition of a reference.
func (m *Manuscript) restoreCitations(old Manuscript, p ManuscriptSection) (ManuscriptSection, error) {
	m.Sources = slices.Clone(m.Sources)
	p.Citations = slices.Clone(p.Citations)
	remap := map[string]string{}
	for i, c := range p.Citations {
		if key := remap[c.Source]; key != "" {
			p.Citations[i].Source = key
			continue
		}
		match := func(s ResearchSource) bool { return s.ID == c.Source }
		from := slices.IndexFunc(old.Sources, match)
		if from < 0 {
			return p, errors.New("historical source unavailable")
		}
		src := old.Sources[from]
		if at := slices.IndexFunc(m.Sources, match); at >= 0 {
			if m.Sources[at] == src {
				continue
			}
			src.ID = ast.NewNodeID()
		}
		m.Sources = append(m.Sources, src)
		remap[c.Source] = src.ID
		p.Citations[i].Source = src.ID
	}
	return p, m.validateSources()
}
