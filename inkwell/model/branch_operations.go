package model

import (
	"errors"
	"slices"
	"time"

	"github.com/icha-senpai/note/inkwell/treenode"
	"github.com/icha-senpai/note/third_party/forks/lute/ast"
	"github.com/icha-senpai/note/third_party/forks/lute/parse"
)

// Validate the entire selection before mutating the first block. Anchors must
// survive the merge; moving a folded heading would silently move extra blocks.
func branchSelection(b *documentBranch, tree *parse.Tree, ids []string) ([]BranchReview, error) {
	wanted := map[string]bool{}
	for _, id := range ids {
		wanted[id] = true
	}
	if len(ids) == 0 || len(wanted) != len(ids) {
		return nil, errors.New("select distinct pending changes")
	}
	var rows []BranchReview
	structural := map[string]bool{}
	destinations := map[string]bool{}
	for _, r := range reviewBranch(b, tree) {
		if !wanted[r.ID] || r.State != "pending" {
			continue
		}
		rows = append(rows, r)
		if r.Action != "" {
			structural[r.ID] = true
		}
		if r.Action == "move" || r.Action == "insert" {
			if r.Target == "" {
				r.Target = tree.Root.ID
			}
			rows[len(rows)-1].Target = r.Target
			position := r.Target + ":" + r.After
			if destinations[position] {
				return nil, errors.New("two changes target the same position; select them separately")
			}
			destinations[position] = true
		}
	}
	if len(rows) != len(ids) {
		return nil, errors.New("selection changed; review the current document again")
	}
	remaining := map[*ast.Node]int{}
	inserted := map[string]string{}
	adjust := func(parent *ast.Node, delta int) {
		if _, ok := remaining[parent]; !ok {
			for child := parent.FirstChild; child != nil; child = child.Next {
				if child.IsBlock() && child.Type != ast.NodeKramdownBlockIAL {
					remaining[parent]++
				}
			}
		}
		remaining[parent] += delta
	}
	for _, r := range rows {
		n := treenode.GetNodeInTree(tree, r.ID)
		if r.Action == "insert" {
			if n != nil || treenode.GetBlockTreeInBox(r.ID, tree.Box) != nil {
				return nil, errors.New("insertion ID already exists")
			}
		} else {
			if n == nil {
				return nil, ErrBlockNotFound
			}
			if r.Action == "" && r.Parent != "" && n.Parent.ID != r.Parent {
				return nil, errors.New("block moved out of its original container")
			}
			for p := n.Parent; p != nil; p = p.Parent {
				if structural[p.ID] {
					return nil, errors.New("review container and child changes separately")
				}
			}
			if r.Action == "delete" || r.Action == "move" {
				adjust(n.Parent, -1)
			}
			if r.Action != "" && n.Type == ast.NodeHeading && n.IALAttr("fold") == "1" {
				return nil, errors.New("unfold headings before changing their position")
			}
		}
		if r.Action != "move" && r.Action != "insert" {
			continue
		}
		parent := treenode.GetNodeInTree(tree, r.Target)
		if parent == nil || !parent.IsContainerBlock() {
			return nil, errors.New("destination is not a container in this document")
		}
		for p := parent; p != nil; p = p.Parent {
			if structural[p.ID] {
				return nil, errors.New("cannot place a block inside itself or another selected subtree")
			}
		}
		kind := ast.NodeParagraph
		if n != nil {
			kind = n.Type
		}
		if parent.Type == ast.NodeSuperBlock {
			if kind == ast.NodeListItem {
				return nil, errors.New("list items require a list")
			}
		} else if !parent.CanContain(kind) {
			return nil, errors.New("incompatible block and destination")
		}
		if kind == ast.NodeListItem && (parent.ListData == nil || n.Parent.ListData == nil || parent.ListData.Typ != n.Parent.ListData.Typ) {
			return nil, errors.New("choose a list of the same type")
		}
		adjust(parent, 1)
		if r.After != "" {
			if r.Action == "insert" && inserted[r.After] == r.Target {
				inserted[r.ID] = r.Target
				continue
			}
			anchor := treenode.GetNodeInTree(tree, r.After)
			if anchor == nil || anchor.Parent != parent || structural[r.After] || anchor.IALAttr("fold") == "1" {
				return nil, errors.New("choose an unchanged position anchor")
			}
		}
		if r.Action == "insert" {
			inserted[r.ID] = r.Target
		}
	}
	for _, count := range remaining {
		if count < 1 {
			return nil, errors.New("keep at least one block in each container or remove the whole container")
		}
	}
	return rows, nil
}

func (tx *Transaction) branchDOM(n *ast.Node, r BranchReview) (string, error) {
	var replacement *ast.Node
	if r.Format == "markdown" {
		parsed, err := parseBranchMarkdown(tx.luteEngine, r.Proposed)
		if err != nil {
			return "", err
		}
		replacement = parsed
	} else {
		if n != nil && n.Type != ast.NodeParagraph && n.Type != ast.NodeHeading {
			return "", errors.New("use Markdown for this block")
		}
		replacement = treenode.NewParagraph(r.ID)
		if n != nil {
			replacement = cloneDocTextNode(n)
		}
		if r.Proposed != "" {
			replacement.AppendChild(&ast.Node{Type: ast.NodeText, Tokens: []byte(r.Proposed)})
		}
	}
	replacement.ID = r.ID
	replacement.KramdownIAL = nil
	if n != nil {
		if n.IsContainerBlock() {
			return "", errors.New("cannot replace a container with a leaf block")
		}
		replacement.KramdownIAL = cloneDocTextNode(n).KramdownIAL
		replacement.Parent = n.Parent
	}
	replacement.SetIALAttr("id", r.ID)
	replacement.SetIALAttr("updated", time.Now().Format("20060102150405"))
	dom := tx.luteEngine.RenderNodeBlockDOM(replacement)
	check := tx.luteEngine.BlockDOM2Tree(dom).Root.FirstChild
	if check == nil || check.ID != r.ID || (check.Next != nil && check.Next.Type != ast.NodeKramdownBlockIAL) || branchKind(check) != branchKind(replacement) {
		return "", errors.New("proposed content changes block structure unexpectedly")
	}
	if r.Format != "markdown" {
		if text, ok := branchText(check); !ok || text != r.Proposed {
			return "", errors.New("plain text could not be preserved")
		}
	}
	for _, attr := range replacement.KramdownIAL {
		if len(attr) == 2 && check.IALAttr(attr[0]) != attr[1] {
			return "", errors.New("proposed content would lose block attributes")
		}
	}
	return dom, nil
}

func (tx *Transaction) branchOperations(tree *parse.Tree, rows []BranchReview) error {
	tx.DoOperations = nil
	var deletes, undoDeletes []*Operation
	for _, r := range rows {
		n := treenode.GetNodeInTree(tree, r.ID)
		op := &Operation{ID: r.ID, Action: r.Action}
		undo := &Operation{ID: r.ID}
		switch r.Action {
		case "resource":
			if n == nil || len(r.copies) == 0 {
				return errors.New("resource reference changed")
			}
			updated := n
			for _, fork := range r.copies {
				if !slices.Contains(branchReferences(updated), fork.BranchResourceRef) {
					return errors.New("resource reference changed")
				}
				updated = fork.replace(updated)
			}
			dom := tx.luteEngine.RenderNodeBlockDOM(updated)
			check := tx.luteEngine.BlockDOM2Tree(dom).Root.FirstChild
			if check == nil || check.ID != r.ID || !slices.Equal(branchReferences(check), branchReferences(updated)) {
				return errors.New("resource reference could not be preserved")
			}
			op.Action, op.Data = "update", dom
			undo.Action, undo.Data = "update", tx.luteEngine.RenderNodeBlockDOM(n)
		case "move":
			op.ParentID, op.PreviousID = r.Target, r.After
			undo.Action, undo.ParentID, undo.PreviousID = "move", r.CurrentParent, r.CurrentPrevious
		case "delete":
			op.Data = map[string]any{"createEmptyParagraph": false}
			undo.Action, undo.ParentID, undo.PreviousID = "insert", r.CurrentParent, r.CurrentPrevious
			undo.Data = tx.luteEngine.RenderNodeBlockDOM(n)
			deletes = append(deletes, op)
			undoDeletes = append(undoDeletes, undo)
			continue
		case "insert", "":
			data, err := tx.branchDOM(n, r)
			if err != nil {
				return err
			}
			op.Data = data
			if n == nil {
				op.ParentID, op.PreviousID = r.Target, r.After
				undo.Action = "delete"
				undo.Data = map[string]any{"createEmptyParagraph": false}
			} else {
				op.Action, undo.Action = "update", "update"
				undo.Data = tx.luteEngine.RenderNodeBlockDOM(n)
			}
		default:
			return errors.New("invalid branch operation")
		}
		tx.DoOperations = append(tx.DoOperations, op)
		tx.UndoOperations = append(tx.UndoOperations, undo)
	}
	slices.Reverse(deletes)
	slices.Reverse(tx.UndoOperations)
	tx.DoOperations = append(tx.DoOperations, deletes...)
	tx.UndoOperations = append(undoDeletes, tx.UndoOperations...)
	return nil
}
