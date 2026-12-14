package model

import (
	"errors"
	"slices"
	"strings"

	"github.com/icha-senpai/note/third_party/forks/lute/ast"
)

type NotebookWorkspace struct {
	Widgets   []DashboardWidget `json:"widgets"`
	Name      string            `json:"name,omitempty"`
	Accent    string            `json:"accent,omitempty"`
	Compact   bool              `json:"compact,omitempty"`
	Paused    bool              `json:"paused,omitempty"`
	Home      string            `json:"home"`
	Layout    string            `json:"layout"`
	Shortcuts []string          `json:"shortcuts"`
	Panels    []string          `json:"panels"`
}

type WorkspaceDestination struct {
	ID          string `json:"id"`
	Kind        string `json:"kind"`
	Title       string `json:"title"`
	Document    string `json:"document,omitempty"`
	Block       string `json:"block,omitempty"`
	Unavailable bool   `json:"unavailable,omitempty"`
}

// A returned workspace must be valid input to save_workspace, including
// empty lists from older journals.
func (w *NotebookWorkspace) normalizeLists() {
	if w.Panels == nil {
		w.Panels = []string{}
	}
	if w.Shortcuts == nil {
		w.Shortcuts = []string{}
	}
	if w.Widgets == nil {
		w.Widgets = []DashboardWidget{}
	}
}

func (w NotebookWorkspace) targets() []string {
	ids := slices.Clone(w.Shortcuts)
	if w.Home != "" && w.Home != "dashboard" && !slices.Contains(ids, w.Home) {
		ids = append(ids, w.Home)
	}
	for _, panel := range w.Panels {
		id := "collection:" + panel
		if !slices.Contains(ids, id) {
			ids = append(ids, id)
		}
	}
	return ids
}

func (w NotebookWorkspace) validate() error {
	if err := validateWidgets(w.Widgets); err != nil {
		return err
	}
	if len(w.Name) > 160 || strings.ContainsAny(w.Name, "\r\n\x00") {
		return errors.New("invalid workspace version name")
	}
	if !slices.Contains([]string{"", "teal", "amber", "blue", "rose"}, w.Accent) {
		return errors.New("invalid workspace accent")
	}
	if w.Layout != "" && w.Layout != "grid" && w.Layout != "list" {
		return errors.New("invalid workspace layout")
	}
	if len(w.Shortcuts) > 100 || len(w.Panels) > 12 {
		return errors.New("workspace supports 100 shortcuts and 12 panels")
	}
	for _, list := range [][]string{w.Shortcuts, w.Panels} {
		for i, id := range list {
			if id == "" || slices.Contains(list[:i], id) {
				return errors.New("empty or duplicate workspace entry")
			}
		}
	}
	for _, id := range w.targets() {
		if source, ok := strings.CutPrefix(id, "collection:"); ok && ast.IsNodeIDPattern(source) {
			continue
		}
		if source, ok := strings.CutPrefix(id, "branch:"); ok {
			doc, branch, _ := strings.Cut(source, ":")
			if ast.IsNodeIDPattern(doc) && ast.IsNodeIDPattern(branch) {
				continue
			}
		}
		if !knowledgeID(id) {
			return errors.New("invalid workspace destination")
		}
	}
	return nil
}

func (s *knowledgeState) destination(box, id string) WorkspaceDestination {
	d := WorkspaceDestination{ID: id, Unavailable: true}
	if source, ok := strings.CutPrefix(id, "collection:"); ok {
		c, exists := s.collections[source]
		d.Kind, d.Title, d.Unavailable = "collection", c.Name, !exists || c.Archived
		return d
	}
	if source, ok := strings.CutPrefix(id, "branch:"); ok {
		doc, branch, _ := strings.Cut(source, ":")
		d.Kind, d.Document = "branch", doc
		o, err := knowledgeIdentity(box, doc)
		if err != nil || o.Kind != "document" {
			return d
		}
		// Only the IDs are synchronized. Drafts and their names stay local.
		store, err := (BranchRequest{Notebook: box, Document: doc}).readBranches()
		if err == nil && store[branch] != nil {
			d.Title, d.Unavailable = store[branch].Name, false
		}
		return d
	}
	o, err := s.identity(box, id)
	if err != nil {
		return d
	}
	d.Kind, d.Title, d.Document, d.Unavailable = o.Kind, o.Title, o.Document, o.Unavailable
	if len(o.Anchors) > 0 {
		d.Document, d.Block = o.Anchors[0].Document, o.Anchors[0].Block
	} else if o.Kind == "block" || o.Kind == "document" {
		d.Block = o.ID
	}
	return d
}

func (s *knowledgeState) workspaceChange(req KnowledgeRequest) (*NotebookWorkspace, error) {
	if req.Workspace == nil {
		return nil, errors.New("workspace required")
	}
	w := *req.Workspace
	if w.Widgets == nil {
		w.Widgets = s.workspace.Widgets
	}
	for i := range w.Widgets {
		if w.Widgets[i].ID == "" {
			w.Widgets[i].ID = ast.NewNodeID()
		}
	}
	w.Name = strings.TrimSpace(w.Name)
	if err := w.validate(); err != nil {
		return nil, err
	}
	for _, widget := range w.Widgets {
		if widget.sameSource(s.workspace.Widgets) {
			continue
		}
		result, err := s.readWidget(req.Notebook, widget, DashboardControls{}, false, nil)
		if err != nil {
			return nil, err
		}
		if result.ComparisonUnavailable {
			return nil, errors.New("comparison unavailable")
		}
	}
	old := s.workspace.targets()
	for _, id := range w.targets() {
		if slices.Contains(old, id) && (id != w.Home || id == s.workspace.Home) {
			continue
		}
		if s.destination(req.Notebook, id).Unavailable {
			return nil, errors.New("unavailable workspace destination: " + id)
		}
	}
	return &w, nil
}
