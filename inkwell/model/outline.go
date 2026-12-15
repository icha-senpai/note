// Scribli - Refactor your thinking
// Copyright (c) 2020-present, Scribli
//
// This program is free software: you can redistribute it and/or modify
// it under the terms of the GNU Affero General Public License as published by
// the Free Software Foundation, either version 3 of the License, or
// (at your option) any later version.
//
// This program is distributed in the hope that it will be useful,
// but WITHOUT ANY WARRANTY; without even the implied warranty of
// MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
// GNU Affero General Public License for more details.
//
// You should have received a copy of the GNU Affero General Public License
// along with this program.  If not, see <https://www.gnu.org/licenses/>.

package model

import (
	"strconv"
	"strings"

	"github.com/emirpasic/gods/stacks/linkedliststack"
	"github.com/icha-senpai/note/inkwell/treenode"
	"github.com/icha-senpai/note/third_party/forks/gulu"
	"github.com/icha-senpai/note/third_party/forks/lute/ast"
	"github.com/icha-senpai/note/third_party/forks/lute/html"
	"github.com/icha-senpai/note/third_party/forks/lute/parse"
)

// Compare structure only: edits to paragraph text do not invalidate a drag.
func outlineStructure(root *ast.Node) string {
	var structure strings.Builder
	ast.Walk(root, func(n *ast.Node, entering bool) ast.WalkStatus {
		if entering && n.Type == ast.NodeHeading && !n.ParentIs(ast.NodeBlockquote) && !n.ParentIs(ast.NodeCallout) {
			structure.WriteString(n.ID)
			structure.WriteString(":h")
			structure.WriteString(strconv.Itoa(n.HeadingLevel))
			structure.WriteByte(';')
			return ast.WalkSkipChildren
		}
		return ast.WalkContinue
	})
	return structure.String()
}

func (tx *Transaction) doMoveOutlineHeading(operation *Operation) (ret *TxErr) {
	headingID := operation.ID
	previousID := operation.PreviousID
	parentID := operation.ParentID

	tree, err := tx.loadTree(headingID)
	if err != nil {
		return &TxErr{code: TxErrCodeBlockNotFound, id: headingID}
	}
	operation.RetData = tree.Root.ID
	before := outlineStructure(tree.Root)
	expected, _ := operation.Context["outlineStructure"].(string)
	if tx.isReplay {
		expected = operation.outlineBefore
	}
	if expected != "" && expected != before || operation.RootID != "" && operation.RootID != tree.Root.ID {
		return &TxErr{code: TxErrCodePushMsg, msg: Conf.language(352)}
	}

	if headingID == parentID || headingID == previousID {
		return &TxErr{code: TxErrCodePushMsg, msg: Conf.language(241)}
	}

	heading := treenode.GetNodeInTree(tree, headingID)
	if nil == heading {
		return &TxErr{code: TxErrCodeBlockNotFound, id: headingID}
	}

	if heading.Type != ast.NodeHeading || !heading.ParentIs(ast.NodeDocument) {
		return &TxErr{code: TxErrCodePushMsg, msg: Conf.language(240)}
	}

	headingChildren := treenode.HeadingChildren(heading)
	originalLevel := heading.HeadingLevel
	destinationLevel := func(level int) int {
		if tx.isReplay && operation.outlineLevel > 0 {
			return operation.outlineLevel
		}
		return level
	}
	validLevel := func(level int) bool {
		level = destinationLevel(level)
		if level > 6 {
			return false
		}
		for _, child := range headingChildren {
			if child.Type == ast.NodeHeading && child.HeadingLevel+level-heading.HeadingLevel > 6 {
				return false
			}
		}
		return true
	}

	if "" != previousID {
		previousHeading := treenode.GetNodeInTree(tree, previousID)
		if nil == previousHeading {
			return &TxErr{code: TxErrCodeBlockNotFound, id: previousID}
		}

		if previousHeading.Type != ast.NodeHeading || !previousHeading.ParentIs(ast.NodeDocument) {
			return &TxErr{code: TxErrCodePushMsg, msg: Conf.language(248)}
		}
		if !validLevel(previousHeading.HeadingLevel) {
			return &TxErr{code: TxErrCodePushMsg, msg: Conf.language(353)}
		}

		for _, h := range headingChildren {
			if h.ID == previousID {

				return &TxErr{code: TxErrCodePushMsg, msg: Conf.language(241)}
			}
		}

		generateOpTypeHistory(tree, HistoryOpOutline)

		targetNode := previousHeading
		previousHeadingChildren := treenode.HeadingChildren(previousHeading)
		if 0 < len(previousHeadingChildren) {
			targetNode = previousHeadingChildren[len(previousHeadingChildren)-1]
		}

		for _, h := range headingChildren {
			if h.ID == targetNode.ID {
				targetNode = heading.Previous
			}
		}
		if targetNode.ID == heading.ID {
			targetNode = heading.Previous
		}

		heading.HeadingLevel = destinationLevel(previousHeading.HeadingLevel)
		diffLevel := originalLevel - heading.HeadingLevel

		for i := len(headingChildren) - 1; i >= 0; i-- {
			child := headingChildren[i]
			if ast.NodeHeading == child.Type {
				child.HeadingLevel -= diffLevel
				if 6 < child.HeadingLevel {
					child.HeadingLevel = 6
				}
			}
			targetNode.InsertAfter(child)
		}
		targetNode.InsertAfter(heading)
	} else if "" != parentID {
		parentHeading := treenode.GetNodeInTree(tree, parentID)
		if nil == parentHeading {
			return &TxErr{code: TxErrCodeBlockNotFound, id: parentID}
		}

		if parentHeading.Type != ast.NodeHeading || !parentHeading.ParentIs(ast.NodeDocument) {
			return &TxErr{code: TxErrCodePushMsg, msg: Conf.language(248)}
		}

		for _, h := range headingChildren {
			if h.ID == parentID {

				return &TxErr{code: TxErrCodePushMsg, msg: Conf.language(241)}
			}
		}

		targetNode := parentHeading
		level := parentHeading.HeadingLevel + 1
		for _, child := range treenode.HeadingChildren(parentHeading) {
			if ast.NodeHeading == child.Type {
				// A skipped level must not turn the existing first child into a grandchild.
				level = child.HeadingLevel
				break
			}
			targetNode = child
		}
		if !validLevel(level) {
			return &TxErr{code: TxErrCodePushMsg, msg: Conf.language(353)}
		}
		generateOpTypeHistory(tree, HistoryOpOutline)
		heading.HeadingLevel = destinationLevel(level)
		diffLevel := originalLevel - heading.HeadingLevel

		for i := len(headingChildren) - 1; i >= 0; i-- {
			child := headingChildren[i]
			if ast.NodeHeading == child.Type {
				child.HeadingLevel -= diffLevel
				if 6 < child.HeadingLevel {
					child.HeadingLevel = 6
				}
			}
			targetNode.InsertAfter(child)
		}
		targetNode.InsertAfter(heading)
	} else {
		var firstHeading *ast.Node
		for n := tree.Root.FirstChild; nil != n; n = n.Next {
			if ast.NodeHeading == n.Type {
				firstHeading = n
				break
			}
		}
		if nil == firstHeading || firstHeading.ID == heading.ID {
			return
		}
		if !validLevel(firstHeading.HeadingLevel) {
			return &TxErr{code: TxErrCodePushMsg, msg: Conf.language(353)}
		}
		generateOpTypeHistory(tree, HistoryOpOutline)

		heading.HeadingLevel = destinationLevel(firstHeading.HeadingLevel)
		diffLevel := originalLevel - heading.HeadingLevel

		firstHeading.InsertBefore(heading)
		for i := range headingChildren {
			child := headingChildren[i]
			if ast.NodeHeading == child.Type {
				child.HeadingLevel -= diffLevel
				if 6 < child.HeadingLevel {
					child.HeadingLevel = 6
				}
			}
			firstHeading.InsertBefore(child)
		}
	}

	if !tx.isReplay {
		operation.outlineBefore = before
		operation.outlineLevel = heading.HeadingLevel
		for _, undo := range tx.UndoOperations {
			if undo.Action == operation.Action && undo.ID == headingID {
				undo.outlineLevel = originalLevel
				undo.outlineBefore = outlineStructure(tree.Root)
			}
		}
	}
	tx.writeTree(tree)
	return
}

func Outline(rootID string, preview bool) (ret []*Path, err error) {
	return OutlineInBox(rootID, preview, "")
}

func OutlineInBox(rootID string, preview bool, boxID string) (ret []*Path, err error) {
	FlushTxQueue()

	ret = []*Path{}
	tree, _ := loadTreeByBlockIDInBox(rootID, boxID)
	if nil == tree {
		return
	}

	if preview && Conf.Export.AddTitle {
		if root, _ := getBlock(tree.ID, tree); nil != root {
			root.IAL["type"] = "doc"
			title := &ast.Node{ID: root.ID, Type: ast.NodeHeading, HeadingLevel: 1}
			for k, v := range root.IAL {
				if "type" == k {
					continue
				}
				title.SetIALAttr(k, v)
			}
			title.InsertAfter(&ast.Node{Type: ast.NodeKramdownBlockIAL, Tokens: parse.IAL2Tokens(title.KramdownIAL)})

			content := html.UnescapeString(root.Content)
			title.AppendChild(&ast.Node{Type: ast.NodeText, Tokens: []byte(content)})
			tree.Root.PrependChild(title)
		}
	}

	ret = outline(tree)

	storage, _ := GetOutlineStorage(rootID)
	if nil == storage || 0 == len(storage) {

		for _, p := range ret {
			p.Folded = false
			for _, b := range p.Blocks {
				b.Folded = false
				for _, c := range b.Children {
					walkChildren(c, []string{"expandAll"})
				}
			}
		}
	}

	if nil != storage["expandIds"] {

		for _, p := range ret {
			p.Folded = true
			for _, b := range p.Blocks {
				b.Folded = true
				for _, c := range b.Children {
					walkChildren(c, []string{"expandNone"})
				}
			}
		}

		expandIDsArg := storage["expandIds"].([]any)
		var expandIDs []string
		for _, id := range expandIDsArg {
			expandIDs = append(expandIDs, id.(string))
		}

		for _, p := range ret {
			p.Folded = !gulu.Str.Contains(p.ID, expandIDs)
			for _, b := range p.Blocks {
				b.Folded = !gulu.Str.Contains(b.ID, expandIDs)
				for _, c := range b.Children {
					walkChildren(c, expandIDs)
				}
			}
		}
	}
	return
}

func walkChildren(b *Block, expandIDs []string) {
	if 1 == len(expandIDs) {
		if "expandAll" == expandIDs[0] {
			b.Folded = false
		} else if "expandNone" == expandIDs[0] {
			b.Folded = true
		} else {
			b.Folded = !gulu.Str.Contains(b.ID, expandIDs)
		}
	} else {
		b.Folded = !gulu.Str.Contains(b.ID, expandIDs)
	}

	for _, c := range b.Children {
		walkChildren(c, expandIDs)
	}
}

func outline(tree *parse.Tree) (ret []*Path) {
	luteEngine := NewLute()
	var headings []*Block
	ast.Walk(tree.Root, func(n *ast.Node, entering bool) ast.WalkStatus {
		if entering && ast.NodeHeading == n.Type && !n.ParentIs(ast.NodeBlockquote) && !n.ParentIs(ast.NodeCallout) {
			n.Box, n.Path = tree.Box, tree.Path
			block := &Block{
				RootID:  tree.Root.ID,
				Depth:   n.HeadingLevel,
				Box:     n.Box,
				Path:    n.Path,
				ID:      n.ID,
				Content: renderOutline(n, luteEngine),
				Type:    n.Type.String(),
				SubType: treenode.SubTypeAbbr(n),
				Folded:  true,
			}
			headings = append(headings, block)
			return ast.WalkSkipChildren
		}
		return ast.WalkContinue
	})

	if 1 > len(headings) {
		return
	}

	var blocks []*Block
	stack := linkedliststack.New()
	for _, h := range headings {
	L:
		for ; ; stack.Pop() {
			cur, ok := stack.Peek()
			if !ok {
				blocks = append(blocks, h)
				stack.Push(h)
				break L
			}

			tip := cur.(*Block)
			if tip.Depth < h.Depth {
				tip.Children = append(tip.Children, h)
				stack.Push(h)
				break L
			}
			tip.Count = len(tip.Children)
		}
	}

	ret = toFlatTree(blocks, 0, "outline", tree)
	if 0 < len(ret) {
		children := ret[0].Blocks
		ret = nil
		for _, b := range children {
			resetDepth(b, 0)
			ret = append(ret, &Path{
				ID:       b.ID,
				Box:      b.Box,
				Name:     b.Content,
				NodeType: b.Type,
				Type:     "outline",
				SubType:  b.SubType,
				Blocks:   b.Children,
				Depth:    0,
				Count:    b.Count,
				Folded:   true,
			})
		}
	}
	return
}

func resetDepth(b *Block, depth int) {
	b.Depth = depth
	b.Count = len(b.Children)
	for _, c := range b.Children {
		resetDepth(c, depth+1)
	}
}
