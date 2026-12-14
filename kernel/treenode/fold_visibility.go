// SiYuan - https://github.com/siyuan-note/siyuan
// Copyright (c) 2020-present, b3log.org
// SPDX-License-Identifier: AGPL-3.0-or-later

package treenode

import "github.com/icha-senpai/note/third_party/forks/lute/ast"

// A folded list item or quote still shows its first block.
func IsHiddenByFold(node *ast.Node) bool {
	if node == nil || node.Type == ast.NodeDocument {
		return false
	}
	if IsInFoldedHeading(node, nil) {
		return true
	}
	for child, parent := node, node.Parent; parent != nil && parent.Type != ast.NodeDocument; child, parent = parent, parent.Parent {
		if parent.IALAttr("fold") != "1" {
			continue
		}
		if parent.Type == ast.NodeListItem || parent.Type == ast.NodeBlockquote {
			var first *ast.Node
			for first = parent.FirstChild; first != nil; first = first.Next {
				if first.IsBlock() && first.Type != ast.NodeKramdownBlockIAL {
					break
				}
			}
			if child == first && node == child {
				continue
			}
		}
		return true
	}
	return false
}
