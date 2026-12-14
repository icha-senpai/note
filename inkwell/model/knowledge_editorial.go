package model

import (
	"errors"
	"slices"
	"strings"
	"time"

	"github.com/icha-senpai/note/third_party/forks/lute/ast"
)

type EditorialRequest struct {
	Section   string `json:"section"`
	Operation string `json:"operation"`
	ID        string `json:"id"`
	Hash      string `json:"hash"`
	Start     int    `json:"start"`
	Quote     string `json:"quote"`
	Text      string `json:"text"`
}

type EditorialMessage struct {
	Operation string    `json:"operation"`
	Source    string    `json:"source"`
	Time      time.Time `json:"time"`
	Text      string    `json:"text"`
}

type EditorialThread struct {
	ID          string             `json:"id"`
	Kind        string             `json:"kind"`
	State       string             `json:"state"`
	Hash        string             `json:"hash"`
	Start       int                `json:"start"`
	Quote       string             `json:"quote"`
	Replacement string             `json:"replacement"`
	Messages    []EditorialMessage `json:"messages"`
	Stale       bool               `json:"stale,omitempty"`
}

func editorialRange(md string, t EditorialThread) (int, int, bool) {
	if t.Start < 0 || t.Hash != resourceHash([]byte(md)) {
		return 0, 0, false
	}
	// Protocol positions count Unicode code points, not UTF-16 units or bytes.
	pos, n := len(md), 0
	for i := range md {
		if n == t.Start {
			pos = i
			break
		}
		n++
	}
	if n != t.Start || !strings.HasPrefix(md[pos:], t.Quote) {
		return 0, 0, false
	}
	return pos, pos + len(t.Quote), true
}

func (s *knowledgeState) editorialChange(req KnowledgeRequest, event KnowledgeEvent) (*Manuscript, error) {
	m, ok := s.manuscripts[req.ManuscriptID]
	r := req.Editorial
	if !ok || r == nil || m.Archived || len(r.Text) > 65536 || len(r.Quote) > 65536 {
		return nil, errors.New("invalid manuscript review request")
	}
	m.Sections = slices.Clone(m.Sections)
	i := slices.IndexFunc(m.Sections, func(p ManuscriptSection) bool { return p.ID == r.Section })
	if i < 0 {
		return nil, errors.New("unknown manuscript section")
	}
	p := &m.Sections[i]
	p.Threads = slices.Clone(p.Threads)
	msg := EditorialMessage{Time: event.Time, Source: event.Source, Text: r.Text, Operation: r.Operation}
	md := p.Markdown
	if !p.Pinned && slices.Contains([]string{"comment", "suggest", "accept", "reanchor"}, r.Operation) {
		var err error
		md, _, err = s.sectionSource(req.Notebook, p.Object)
		if err != nil {
			return nil, err
		}
	}
	conflict := errors.New("selected text changed; review and select the passage again")
	if r.Operation == "comment" || r.Operation == "suggest" {
		if r.ID != "" || r.Operation == "comment" && strings.TrimSpace(r.Text) == "" || r.Operation == "suggest" && r.Text == r.Quote {
			return nil, errors.New("empty or invalid editorial change")
		}
		t := EditorialThread{ID: ast.NewNodeID(), Kind: r.Operation, State: "open", Hash: r.Hash, Start: r.Start, Quote: r.Quote}
		if _, _, ok := editorialRange(md, t); !ok {
			return nil, conflict
		}
		if r.Operation == "suggest" {
			t.Replacement = r.Text
			msg.Text = ""
		}
		t.Messages = []EditorialMessage{msg}
		p.Threads = append(p.Threads, t)
		return &m, nil
	}
	j := slices.IndexFunc(p.Threads, func(t EditorialThread) bool { return t.ID == r.ID })
	if j < 0 {
		return nil, errors.New("unknown editorial thread")
	}
	t := &p.Threads[j]
	if t.State != "open" && r.Operation != "reopen" {
		return nil, errors.New("thread closed")
	}
	switch r.Operation {
	case "reply":
		if strings.TrimSpace(r.Text) == "" {
			return nil, errors.New("reply required")
		}
	case "resolve", "reject":
		if (r.Operation == "resolve") != (t.Kind == "comment") {
			return nil, errors.New("invalid decision for thread")
		}
		if r.Operation == "resolve" {
			t.State = "resolved"
		} else {
			t.State = "rejected"
		}
	case "reopen":
		if t.State != "resolved" && t.State != "rejected" {
			return nil, errors.New("only resolved or rejected threads can reopen")
		}
		t.State = "open"
	case "reanchor":
		if t.Kind == "suggest" && r.Quote != t.Quote {
			return nil, errors.New("reselect the original passage or create a new suggestion")
		}
		t.Hash, t.Start, t.Quote = r.Hash, r.Start, r.Quote
		if _, _, ok := editorialRange(md, *t); !ok {
			return nil, conflict
		}
	case "accept":
		if t.Kind != "suggest" {
			return nil, errors.New("not a suggestion")
		}
		start, end, valid := editorialRange(md, *t)
		if !valid {
			return nil, conflict
		}
		p.Markdown = md[:start] + t.Replacement + md[end:]
		p.Pinned = true
		p.Hash = resourceHash([]byte(p.Markdown))
		p.Words = manuscriptWords(p.Markdown)
		t.State = "accepted"
		// Shift only disjoint anchors that still describe this exact version.
		for k, other := range p.Threads {
			if k == j || other.State != "open" || other.Hash != t.Hash {
				continue
			}
			a, b, ok := editorialRange(md, other)
			if !ok || a < end && b > start || a == start && (a == b || start == end) {
				continue
			}
			if a >= end {
				p.Threads[k].Start += len([]rune(t.Replacement)) - len([]rune(t.Quote))
			}
			p.Threads[k].Hash = p.Hash
		}
	default:
		return nil, errors.New("invalid editorial operation")
	}
	t.Messages = append(slices.Clone(t.Messages), msg)
	return &m, nil
}
