package model

import (
	"crypto/sha256"
	"errors"
	"fmt"
	"slices"
	"strings"

	"github.com/icha-senpai/note/inkwell/treenode"
	"github.com/icha-senpai/note/inkwell/util"
	"github.com/icha-senpai/note/third_party/forks/lute"
	"github.com/icha-senpai/note/third_party/forks/lute/ast"
	"github.com/icha-senpai/note/third_party/forks/lute/parse"
)

func captureBranch(tree *parse.Tree) (blocks []branchBlock) {
	engine := util.NewLute()
	engine.RenderOptions.KramdownBlockIAL = false
	ast.Walk(tree.Root, func(n *ast.Node, entering bool) ast.WalkStatus {
		if !entering || n == tree.Root || n.Type == ast.NodeKramdownBlockIAL || !n.IsBlock() || !ast.IsNodeIDPattern(n.ID) {
			return ast.WalkContinue
		}
		text, plain := branchText(n)
		format := ""
		if !plain {
			var err error
			text, err = lute.ProtyleExportMdNodeSync(n, engine.ParseOptions, engine.RenderOptions)
			if err != nil {
				return ast.WalkContinue
			}
			format = "markdown"
			if !branchMarkdownType(n.Type) || n.IsContainerBlock() {
				format = "native"
			}
		}
		prev := ""
		for p := n.Previous; p != nil; p = p.Previous {
			if p.IsBlock() && p.ID != "" {
				prev = p.ID
				break
			}
		}
		digest := sha256.New()
		ast.Walk(n, func(child *ast.Node, start bool) ast.WalkStatus {
			if start && child.IsBlock() {
				fmt.Fprintf(digest, "%q:%q;", child.ID, docDiffBlockSignature(child))
			}
			return ast.WalkContinue
		})
		blocks = append(blocks, branchBlock{ID: n.ID, Base: text, Proposed: text, Kind: branchKind(n), Parent: n.Parent.ID, Previous: prev, Format: format, BaseFormat: format, Signature: fmt.Sprintf("%x", digest.Sum(nil))})
		return ast.WalkContinue
	})
	return
}

func matchesProposal(block, live branchBlock) bool {
	if block.Format != "markdown" || (block.Proposed == block.Base && block.Format == block.BaseFormat) {
		return block.Proposed == live.Base && block.Format == live.Format
	}
	engine := util.NewLute()
	n, err := parseBranchMarkdown(engine, block.Proposed)
	if err != nil || branchKind(n) != live.Kind {
		return false
	}
	if plain, ok := branchText(n); ok {
		return live.BaseFormat == "" && plain == live.Base
	}
	// Generated child IDs belong to the live tree, not the proposed Markdown.
	engine.RenderOptions.KramdownBlockIAL = false
	md, err := lute.ProtyleExportMdNodeSync(n, engine.ParseOptions, engine.RenderOptions)
	return err == nil && live.BaseFormat != "" && md == live.Base
}

func setBranchText(block *branchBlock, text *string, format string) error {
	if text == nil || strings.ContainsRune(*text, 0) || len(*text) > 256*1024 {
		return errors.New("expected text up to 256 KiB")
	}
	if block.BaseFormat == "native" {
		return errors.New("edit a native container through its individual blocks")
	}
	if format == "" {
		format = block.BaseFormat
	}
	if format == "text" {
		format = ""
	}
	if format == "markdown" {
		if _, err := parseBranchMarkdown(util.NewLute(), *text); err != nil {
			return err
		}
	} else if format != "" || strings.ContainsAny(*text, "\r\n") {
		return errors.New("use Markdown for multiline content")
	}
	block.Proposed, block.Format = *text, format
	return nil
}

func branchMarkdownType(t ast.NodeType) bool {
	switch t {
	case ast.NodeParagraph, ast.NodeHeading, ast.NodeMathBlock, ast.NodeCodeBlock, ast.NodeTable, ast.NodeThematicBreak,
		ast.NodeList, ast.NodeBlockquote, ast.NodeCallout, ast.NodeYamlFrontMatter:
		return true
	}
	return false
}

func parseBranchMarkdown(engine *lute.Lute, text string) (*ast.Node, error) {
	dom, _ := engine.Md2BlockDOMTree(text, true)
	tree := engine.BlockDOM2Tree(dom)
	if tree == nil || tree.Root == nil || tree.Root.FirstChild == nil {
		return nil, errors.New("expected one Markdown block")
	}
	n := tree.Root.FirstChild
	for other := n.Next; other != nil; other = other.Next {
		if other.Type != ast.NodeKramdownBlockIAL {
			return nil, errors.New("submit separate insertions for additional blocks")
		}
	}
	if !branchMarkdownType(n.Type) {
		return nil, errors.New("unsupported Markdown block; edit individual child blocks instead")
	}
	var invalid bool
	ast.Walk(n, func(child *ast.Node, start bool) ast.WalkStatus {
		if !start || child == n || !child.IsBlock() || child.Type == ast.NodeKramdownBlockIAL {
			return ast.WalkContinue
		}
		if !branchMarkdownType(child.Type) && child.Type != ast.NodeListItem {
			invalid = true
			return ast.WalkStop
		}
		// New descendants must not claim existing block IDs via pasted attributes.
		child.KramdownIAL = nil
		treenode.ResetNodeID(child)
		return ast.WalkContinue
	})
	if invalid {
		return nil, errors.New("unsupported embedded block in Markdown")
	}
	return n, nil
}

// Adopt live ordering and unedited content. Retain the old baseline for every
// outstanding proposal, including missing blocks, so conflicts stay visible.
func rebaseBranch(b *documentBranch, tree *parse.Tree) {
	outstanding := map[string]branchBlock{}
	for _, row := range reviewBranch(b, tree) {
		if row.State != "applied" && (row.Action != "" || row.Base != row.Proposed || row.BaseFormat != row.Format) {
			outstanding[row.ID] = row.branchBlock
		} else {
			delete(b.Resources, row.ID)
		}
	}
	next := captureBranch(tree)
	for i, live := range next {
		if draft, ok := outstanding[live.ID]; ok {
			next[i] = draft
			delete(outstanding, live.ID)
		}
	}
	for _, draft := range b.Blocks {
		if _, ok := outstanding[draft.ID]; ok {
			next = append(next, draft)
		} else if len(b.Threads[draft.ID]) > 0 && !slices.ContainsFunc(next, func(row branchBlock) bool { return row.ID == draft.ID }) {
			// Keep discussion on a removed source, never recreate it on rebase.
			draft.Action, draft.Proposed, draft.Format = "", draft.Base, draft.BaseFormat
			next = append(next, draft)
		}
	}
	b.Blocks = next
}

func resolveBranch(b *documentBranch, tree *parse.Tree, resolutions []BranchResolution) error {
	if len(resolutions) == 0 {
		return errors.New("select conflicts to resolve")
	}
	current := map[string]branchBlock{}
	for _, row := range captureBranch(tree) {
		current[row.ID] = row
	}
	index := map[string]int{}
	for i, row := range b.Blocks {
		index[row.ID] = i
	}
	for _, r := range resolutions {
		i, ok := index[r.ID]
		live, exists := current[r.ID]
		if !ok || r.Current == nil || *r.Current != live.Base || r.Signature != live.Signature {
			return errors.New("current block changed; review again")
		}
		delete(index, r.ID)
		old := b.Blocks[i]
		if old.Action == "resource" && r.Choice != "proposed" {
			if r.Choice != "current" {
				return errors.New("review the resource copy or keep the current block")
			}
			delete(b.Resources, r.ID)
		}
		if !exists {
			if r.Choice == "current" {
				b.Blocks[i].ID = ""
				continue
			}
			if r.Choice != "restore" || old.BaseFormat == "native" {
				return errors.New("missing block; choose current or restore as a new block")
			}
			old.ID, old.Action, old.After, old.Base, old.Signature = ast.NewNodeID(), "insert", r.After, "", ""
			b.Blocks[i] = old
			continue
		}
		switch r.Choice {
		case "current":
		case "base":
			if old.BaseFormat == "native" || old.Action == "insert" || live.Kind != old.Kind {
				return errors.New("cannot recover the original block without changing structure")
			}
			live.Proposed, live.Format = old.Base, old.BaseFormat
		case "proposed":
			live.Target = old.Target
			live.Proposed, live.Format, live.Action, live.After = old.Proposed, old.Format, old.Action, old.After
		case "custom":
			if err := setBranchText(&live, r.Text, r.Format); err != nil {
				return err
			}
		default:
			return errors.New("invalid resolution")
		}
		b.Blocks[i] = live
	}
	kept := b.Blocks[:0]
	for _, block := range b.Blocks {
		if block.ID != "" {
			kept = append(kept, block)
		}
	}
	b.Blocks = kept
	return nil
}
