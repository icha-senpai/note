package model

import (
	"errors"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/icha-senpai/note/third_party/forks/lute/ast"
)

type NotebookCapture struct {
	Title      string    `json:"title"`
	Text       string    `json:"text"`
	Origin     string    `json:"origin,omitempty"`
	State      string    `json:"state"`
	FiledUnder string    `json:"filedUnder,omitempty"`
	Created    time.Time `json:"created"`
	Updated    time.Time `json:"updated"`
	Source     string    `json:"source"`
}

func (c NotebookCapture) valid() bool {
	return strings.TrimSpace(c.Title) != "" && utf8.RuneCountInString(c.Title) <= 160 &&
		strings.TrimSpace(c.Text) != "" && len(c.Text) <= 65536 &&
		(c.Origin == "" || knowledgeID(c.Origin)) &&
		slices.Contains([]string{"inbox", "filed", "archived"}, c.State) &&
		(c.FiledUnder == "" && c.State != "filed" || ast.IsNodeIDPattern(c.FiledUnder) && c.State != "inbox")
}

func (s *knowledgeState) captureChange(req KnowledgeRequest, event *KnowledgeEvent) error {
	if req.Capture == nil {
		return errors.New("capture required")
	}
	c := *req.Capture
	c.Title = strings.TrimSpace(c.Title)
	if c.Title == "" {
		line, _, _ := strings.Cut(strings.TrimSpace(c.Text), "\n")
		title := []rune(strings.TrimSpace(line))
		c.Title = string(title[:min(80, len(title))])
	}
	if c.State == "" {
		c.State = "inbox"
	}
	if !c.valid() {
		return errors.New("invalid capture: check title, text, state and filing document")
	}
	if req.Object == req.Notebook {
		if c.Origin != "" {
			if _, err := s.identity(req.Notebook, c.Origin); err != nil {
				return err
			}
		}
		event.Object = "capture:" + ast.NewNodeID()
		c.Created, c.Source = event.Time, event.Source
	} else {
		old := s.captures[req.Object]
		if old == nil {
			return errors.New("select a capture to edit")
		}
		if c.Origin != "" && c.Origin != old.Origin {
			return errors.New("capture source cannot change")
		}
		c.Origin, c.Created, c.Source = old.Origin, old.Created, old.Source
	}
	if c.FiledUnder != "" {
		doc, err := knowledgeIdentity(req.Notebook, c.FiledUnder)
		if err != nil || doc.Kind != "document" {
			return errors.New("select a filing document in this notebook")
		}
	}
	c.Updated = event.Time
	event.Capture = &c
	event.Field = KnowledgeField{}
	return nil
}

func (s *knowledgeState) captureObject(id string) KnowledgeObject {
	c := s.captures[id]
	return KnowledgeObject{ID: id, Kind: "capture", Title: c.Title, Document: c.FiledUnder, Capture: c}
}

func (s *knowledgeState) scanCaptures(box string, q KnowledgeQuery, visit func(KnowledgeObject)) {
	ids := make([]string, 0, len(s.captures))
	for id := range s.captures {
		ids = append(ids, id)
	}
	slices.SortFunc(ids, func(a, b string) int {
		if cmp := s.captures[b].Updated.Compare(s.captures[a].Updated); cmp != 0 {
			return cmp
		}
		return strings.Compare(a, b)
	})
	for _, id := range ids {
		o := s.captureObject(id)
		if !s.inScope(q, o) {
			continue
		}
		o = s.projectLocal(box, o, q.LocalCollectionID)
		if q.matches(o) {
			visit(o)
		}
	}
}
