// Scribli - Refactor your thinking
// SPDX-License-Identifier: AGPL-3.0-or-later

package model

import (
	"errors"
	"strconv"
	"strings"

	"github.com/icha-senpai/note/inkwell/util"
)

// Rebuild the proposal from both documents. The client selects identities,
// never replacement content or attributes taken from a rendered diff.
func (req BranchRequest) historyProposal(current *loadedDocVersion, preview bool) (*documentBranch, string, error) {
	ref := req.Version
	if ref == nil || (ref.Type != docVersionHistory && ref.Type != docVersionSnapshot) || (ref.Notebook != "" && ref.Notebook != req.Notebook) {
		return nil, "", errors.New("select file history or a repository snapshot")
	}
	old, err := loadDocVersion(ref)
	if err != nil || old.tree == nil || old.boxID != req.Notebook || old.rootID != req.Document || old.tree.Root.ID != req.Document {
		return nil, "", errors.New("version unavailable for this document")
	}
	hash := resourceHash([]byte(req.Notebook + req.Document + resourceHash(old.raw) + resourceHash(current.raw)))
	if !preview && (req.Revision != hash || len(req.Selected) == 0) {
		return nil, "", errors.New("select changes from a fresh history preview")
	}
	want := map[string]bool{}
	for _, id := range req.Selected {
		if want[id] {
			return nil, "", errors.New("duplicate history selection")
		}
		want[id] = true
	}
	b := &documentBranch{Blocks: captureBranch(current.tree)}
	live := make(map[string]*branchBlock, len(b.Blocks))
	for i := range b.Blocks {
		live[b.Blocks[i].ID] = &b.Blocks[i]
	}
	var edits []BranchEdit
	anchors := map[string]string{}
	for _, prior := range captureBranch(old.tree) {
		now := live[prior.ID]
		after := anchors[prior.Parent]
		if now != nil && now.Parent == prior.Parent {
			anchors[prior.Parent] = now.ID
		}
		if (!preview && !want[prior.ID]) || prior.BaseFormat == "native" {
			continue
		}
		text, format := prior.Base, prior.BaseFormat
		if format == "" {
			format = "text"
		}
		edit := BranchEdit{ID: prior.ID, Text: &text, Format: format}
		if now == nil {
			// Recover a deleted leaf only into a surviving container. Never
			// reclaim an old ID: it may now belong to a different document.
			if prior.Parent != req.Document && (live[prior.Parent] == nil || live[prior.Parent].BaseFormat != "native") {
				continue
			}
			if level, heading := strings.CutPrefix(prior.Kind, "NodeHeading:"); heading && format == "text" {
				depth, err := strconv.Atoi(level)
				if err != nil || depth < 1 || depth > 6 {
					continue
				}
				text = strings.Repeat("#", depth) + " " + text
				edit.Format = "markdown"
			}
			edit.ID, edit.ClientID, edit.Action, edit.Target, edit.After = "", "draft:"+prior.ID, "insert", prior.Parent, after
		} else if now.Kind != prior.Kind || now.BaseFormat == "native" || (now.Base == text && now.BaseFormat == prior.BaseFormat) {
			continue
		}
		if edit.Format == "markdown" {
			node, parseErr := parseBranchMarkdown(util.NewLute(), text)
			if parseErr != nil || branchKind(node) != prior.Kind {
				continue
			}
		}
		if now == nil {
			anchors[prior.Parent] = edit.ClientID
		}
		edits = append(edits, edit)
		delete(want, prior.ID)
	}
	if len(want) != 0 {
		return nil, "", errors.New("selection includes unsupported or unchanged blocks")
	}
	if len(edits) == 0 {
		return nil, "", errors.New("no restorable text differences")
	}
	if err = saveBranchEdits(current.tree, b, edits); err != nil {
		return nil, "", err
	}
	if preview {
		// The preview must expose the historical selection IDs, not the
		// temporary identities allocated for proposed insertions.
		ids := map[string]string{}
		for _, edit := range edits {
			if edit.Action == "insert" {
				ids[edit.ID] = strings.TrimPrefix(edit.ClientID, "draft:")
			}
		}
		for i := range b.Blocks {
			row := &b.Blocks[i]
			if id := ids[row.ID]; id != "" {
				row.ID = id
			}
			if id := ids[row.After]; id != "" {
				row.After = id
			}
		}
	} else {
		ids := make([]string, len(edits))
		for i := range edits {
			ids[i] = edits[i].ID
		}
		if _, err = branchSelection(b, current.tree, ids); err != nil {
			return nil, "", err
		}
	}
	return b, hash, nil
}
