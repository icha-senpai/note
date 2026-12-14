// Scribli - Refactor your thinking
// SPDX-License-Identifier: AGPL-3.0-or-later

package model

import (
	"encoding/json"
	"errors"
	"os"
	"slices"

	"github.com/icha-senpai/note/third_party/forks/lute/ast"
)

// Empty values inherit independently. "default" explicitly selects the app
// preference even when the notebook has a non-default setting.
type EditorLayout struct {
	Width   string `json:"width"`
	Font    string `json:"font"`
	Spacing string `json:"spacing"`
}

func (l EditorLayout) valid() bool {
	return slices.Contains([]string{"", "default", "narrow", "standard", "wide"}, l.Width) &&
		slices.Contains([]string{"", "default", "serif", "sans", "mono"}, l.Font) &&
		slices.Contains([]string{"", "default", "compact", "relaxed", "double"}, l.Spacing)
}

type EditorLayoutResult struct {
	Object    string       `json:"object"`
	Local     EditorLayout `json:"local"`
	Notebook  EditorLayout `json:"notebook"`
	Effective EditorLayout `json:"effective"`
}

// This runs on every editor open. Decode only layout and access metadata;
// never hydrate unrelated manuscript revisions, automations or dashboards.
func readEditorLayout(path string, req KnowledgeRequest, source string) (*KnowledgeResult, error) {
	box, id := req.Notebook, req.Object
	if id == "" {
		id = box
	}
	if !ast.IsNodeIDPattern(id) {
		return nil, ErrInvalidID
	}
	var projection struct {
		Version  int
		Notebook string
		Events   []struct {
			Action, Source, Revision, Object string
			Access                           *KnowledgeAccess
			EditorLayout                     *EditorLayout
		}
	}
	raw, err := readKnowledgeData(path, box)
	if err == nil {
		defer clear(raw)
		if json.Unmarshal(raw, &projection) != nil || projection.Version != 1 || projection.Notebook != box || len(projection.Events) == 0 {
			return nil, errors.New("invalid or unsupported knowledge journal")
		}
	} else if !os.IsNotExist(err) {
		return nil, err
	}
	// Historical layouts must still use the latest access policy.
	var policy knowledgeJournal
	for i := len(projection.Events) - 1; i >= 0; i-- {
		e := projection.Events[i]
		if e.Action == "access" {
			policy.Events = []KnowledgeEvent{{Action: e.Action, Source: e.Source, Access: e.Access}}
			break
		}
	}
	access, err := policy.access()
	if err != nil {
		return nil, err
	}
	if !access.allows(source, req.Action) {
		return nil, errors.New("notebook knowledge access denied")
	}
	if id != box {
		o, err := knowledgeIdentity(box, id)
		if err != nil || o.Kind != "document" {
			return nil, errors.New("choose a document or notebook for the editor layout")
		}
	}
	s := knowledgeState{revision: "initial"}
	for _, e := range projection.Events {
		if req.At != "" && s.revision == req.At {
			break
		}
		if e.Action == "save_editor_layout" && (e.Object == box || e.Object == id) {
			if err := s.apply(KnowledgeEvent{Action: e.Action, Object: e.Object, Revision: e.Revision, EditorLayout: e.EditorLayout}); err != nil {
				return nil, err
			}
		}
		s.revision = e.Revision
	}
	if req.At != "" && req.At != s.revision {
		return nil, errors.New("unknown knowledge revision")
	}
	return &KnowledgeResult{Notebook: box, Client: source, Access: access, Revision: s.revision, EditorLayout: s.editorLayout(box, id)}, nil
}

func (s *knowledgeState) editorLayout(box, id string) *EditorLayoutResult {
	local, parent := s.editorLayouts[id], s.editorLayouts[box]
	return &EditorLayoutResult{Object: id, Local: local, Notebook: parent, Effective: EditorLayout{
		Width:   editorSetting(local.Width, parent.Width),
		Font:    editorSetting(local.Font, parent.Font),
		Spacing: editorSetting(local.Spacing, parent.Spacing),
	}}
}

func editorSetting(value, parent string) string {
	if value != "" {
		return value
	}
	if parent != "" {
		return parent
	}
	return "default"
}
