// SiYuan - https://github.com/siyuan-note/siyuan
// Copyright (c) 2020-present, b3log.org
// SPDX-License-Identifier: AGPL-3.0-or-later

package model

import (
	"bytes"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"

	"github.com/icha-senpai/note/inkwell/conf"
	"github.com/icha-senpai/note/inkwell/treenode"
	"github.com/icha-senpai/note/inkwell/util"
	"github.com/icha-senpai/note/third_party/forks/lute/ast"
	"github.com/icha-senpai/note/third_party/forks/lute/parse"
	"github.com/icha-senpai/note/third_party/forks/lute/render"
)

func TestDocVersionLocalSources(t *testing.T) {
	f := setupFileOperationTest(t)
	oldWorkspace, oldHistory, oldRepo, oldTemp := util.WorkspaceDir, util.HistoryDir, util.RepoDir, util.TempDir
	t.Cleanup(func() {
		util.WorkspaceDir, util.HistoryDir, util.RepoDir, util.TempDir = oldWorkspace, oldHistory, oldRepo, oldTemp
	})
	root := filepath.Dir(util.DataDir)
	util.WorkspaceDir, util.HistoryDir = root, filepath.Join(root, "history")
	util.RepoDir, util.TempDir = filepath.Join(root, "repo"), filepath.Join(root, "temp")
	Conf.Editor, Conf.Repo, Conf.Sync = conf.NewEditor(), conf.NewRepo(), conf.NewSync()
	Conf.Repo.Key = bytes.Repeat([]byte{4}, 32)
	Conf.System = &conf.System{ID: "isolated", Name: "test", OS: "windows"}
	current := &DocVersionRef{Type: "current", ID: f.sourceID, Notebook: f.box.ID}
	source := filepath.Join(util.DataDir, f.box.ID, f.sourcePath)
	original, err := os.ReadFile(source)
	if err != nil {
		t.Fatal(err)
	}
	history := &DocVersionRef{Type: "history", Path: "/history/2026-07-20-120000-update/" + f.box.ID + f.sourcePath}
	location := filepath.Join(root, history.Path)
	if err = os.MkdirAll(filepath.Dir(location), 0755); err != nil {
		t.Fatal(err)
	}
	historical := bytes.ReplaceAll(original, []byte("Source"), []byte("Earlier"))
	if err = os.WriteFile(location, historical, 0600); err != nil {
		t.Fatal(err)
	}
	result, err := DiffDocVersions(history, current)
	if err != nil || !result.TitleModified || result.Left.Title != "Earlier" || result.Right.Title != "Source" || len(result.Differences) != 1 {
		t.Fatalf("expected just a title change: %+v, %v", result, err)
	}
	indexID, err := IndexRepo("document comparison")
	if err != nil {
		t.Fatal(err)
	}
	files, _, _, err := SearchRepoFile(f.sourceID, 1)
	if err != nil || len(files) != 1 || files[0].IndexID != indexID {
		t.Fatalf("document snapshot lookup: %+v, %v", files, err)
	}
	snapshot := &DocVersionRef{Type: "snapshot", ID: files[0].FileID, Snapshot: indexID}
	result, err = DiffDocVersions(snapshot, current)
	if err != nil || result.Fallback || len(result.Differences) != 0 {
		t.Fatalf("unchanged snapshot: %+v, %v", result, err)
	}
	if _, err = DiffDocVersions(snapshot, &DocVersionRef{Type: "current", ID: strings.TrimSuffix(filepath.Base(f.targetPath), ".sy")}); err == nil {
		t.Fatal("compared different documents")
	}
	if _, err = DiffDocVersions(&DocVersionRef{Type: "history", Path: "/data/" + f.box.ID + f.sourcePath}, current); err == nil {
		t.Fatal("accepted a live file as a history revision")
	}
	for name, want := range map[string][]byte{source: original, location: historical} {
		if got, readErr := os.ReadFile(name); readErr != nil || !bytes.Equal(got, want) {
			t.Fatalf("comparison changed %s", name)
		}
	}
	boxConf := f.box.GetConf()
	boxConf.Encrypted = true
	if err = f.box.SaveConf(boxConf); err != nil {
		t.Fatal(err)
	}
	if _, err = loadDocVersion(snapshot); err == nil {
		t.Fatal("accepted plaintext snapshot from an encrypted notebook")
	}
	encrypted, err := EncryptFile(f.box.ID, f.sourcePath, bytes.Repeat([]byte{5}, 32), historical)
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(location, encrypted, 0600); err != nil {
		t.Fatal(err)
	}
	if _, err = loadDocVersion(history); err == nil {
		t.Fatal("locked history must not be displayed as a raw fallback")
	}
}

func TestDocDiffLCSMatches(t *testing.T) {
	matches, ok := lcsMatches([]rune("abcde"), []rune("abXde"), docDiffMaxLCSCells)
	if !ok {
		t.Fatal("expected LCS calculation to succeed")
	}
	expected := [][2]int{{0, 0}, {1, 1}, {3, 3}, {4, 4}}
	if len(matches) != len(expected) {
		t.Fatalf("expected %d matches, got %d", len(expected), len(matches))
	}
	for i, match := range matches {
		if match != expected[i] {
			t.Fatalf("expected match %v, got %v", expected[i], match)
		}
	}
}

func TestDocDiffLCSBudget(t *testing.T) {
	left := make([]rune, 2000)
	right := make([]rune, 2000)
	for i := range left {
		left[i] = 'a'
		right[i] = 'b'
	}
	if _, ok := lcsMatches(left, right, docDiffMaxLCSCells); ok {
		t.Fatal("expected LCS calculation to exceed its budget")
	}
}

func TestDocDiffLCSCumulativeBudget(t *testing.T) {
	left := make([]int, 1000)
	right := make([]int, 1000)
	for i := range left {
		left[i] = i
		right[i] = i + len(left)
	}
	budget := &docDiffLCSBudget{remaining: 1_500_000}
	if _, ok := lcsMatchesWithBudget(left, right, docDiffMaxLCSCells, budget); !ok {
		t.Fatal("expected the first LCS calculation to fit the cumulative budget")
	}
	if _, ok := lcsMatchesWithBudget(left, right, docDiffMaxLCSCells, budget); ok {
		t.Fatal("expected the second LCS calculation to exceed the cumulative budget")
	}
}

func TestDocDiffLCSEqualFastPath(t *testing.T) {
	values := make([]rune, 3000)
	budget := &docDiffLCSBudget{remaining: 0}
	matches, ok := lcsMatchesWithBudget(values, values, docDiffMaxLCSCells, budget)
	if !ok || len(matches) != len(values) {
		t.Fatal("expected equal values to use the LCS fast path")
	}
}

func TestDecodeDocTextMarkContentPreservesEntities(t *testing.T) {
	node := &ast.Node{
		Type:                ast.NodeTextMark,
		TextMarkType:        "strong",
		TextMarkTextContent: "a&lt;b",
	}
	visible, stored := decodeDocTextMarkContent(node)
	if "a<b" != string(visible) {
		t.Fatalf("expected visible text [a<b], got [%s]", string(visible))
	}
	if "a" != stored[0] || "&lt;" != stored[1] || "b" != stored[2] {
		t.Fatalf("unexpected stored rune mapping: %v", stored)
	}
}

func TestDocDiffCustomBlockSignature(t *testing.T) {
	newCustomBlock := func(info, content string) *ast.Node {
		return &ast.Node{
			Type:            ast.NodeCustomBlock,
			CustomBlockInfo: info,
			Tokens:          []byte(content),
		}
	}

	base := docDiffBlockSignature(newCustomBlock("example-plugin/chart", "data"))
	if base == docDiffBlockSignature(newCustomBlock("example-plugin/table", "data")) {
		t.Fatal("custom block info must affect the history diff signature")
	}
	if base == docDiffBlockSignature(newCustomBlock("example-plugin/chart", "changed")) {
		t.Fatal("custom block content must affect the history diff signature")
	}
}

func TestMarkDocInlineDiff(t *testing.T) {
	left := &ast.Node{Type: ast.NodeParagraph, ID: "20260729000000-left01"}
	left.AppendChild(&ast.Node{Type: ast.NodeText, Tokens: []byte("before")})
	right := &ast.Node{Type: ast.NodeParagraph, ID: "20260729000000-right1"}
	right.AppendChild(&ast.Node{Type: ast.NodeText, Tokens: []byte("beXore")})

	markDocInlineDiff(left, right)

	if nil == left.FirstChild.Next || "inline" != left.FirstChild.Next.IALAttr("data-history-diff") {
		t.Fatal("expected changed text on the left to be marked")
	}
	if nil == right.FirstChild.Next || "inline" != right.FirstChild.Next.IALAttr("data-history-diff") {
		t.Fatal("expected changed text on the right to be marked")
	}
	if dom := util.NewLute().RenderNodeBlockDOM(left); !strings.Contains(dom, `data-history-diff="inline"`) {
		t.Fatalf("expected rendered block DOM to contain an inline diff marker, got [%s]", dom)
	}
}

func TestMarkDocInlineFormatDiff(t *testing.T) {
	left := &ast.Node{Type: ast.NodeParagraph, ID: "20260729000000-left01"}
	left.AppendChild(&ast.Node{Type: ast.NodeText, Tokens: []byte("same")})
	right := &ast.Node{Type: ast.NodeParagraph, ID: "20260729000000-right1"}
	right.AppendChild(&ast.Node{
		Type:                ast.NodeTextMark,
		TextMarkType:        "strong",
		TextMarkTextContent: "same",
	})

	markDocInlineDiff(left, right)

	if "inline" != left.FirstChild.IALAttr("data-history-diff") {
		t.Fatal("expected changed formatting on the left to be marked")
	}
	if "inline" != right.FirstChild.IALAttr("data-history-diff") {
		t.Fatal("expected changed formatting on the right to be marked")
	}
}

func TestMarkDocInlineMathDiff(t *testing.T) {
	left := &ast.Node{Type: ast.NodeParagraph, ID: "20260729000000-left01"}
	left.AppendChild(&ast.Node{
		Type:                      ast.NodeTextMark,
		TextMarkType:              "inline-math",
		TextMarkInlineMathContent: "a+b",
	})
	right := &ast.Node{Type: ast.NodeParagraph, ID: "20260729000000-right1"}
	right.AppendChild(&ast.Node{
		Type:                      ast.NodeTextMark,
		TextMarkType:              "inline-math",
		TextMarkInlineMathContent: "a-b",
	})

	markDocInlineDiff(left, right)

	if "inline" != left.FirstChild.IALAttr("data-history-diff") {
		t.Fatal("expected changed inline math on the left to be marked")
	}
	if "inline" != right.FirstChild.IALAttr("data-history-diff") {
		t.Fatal("expected changed inline math on the right to be marked")
	}
	if dom := util.NewLute().RenderNodeBlockDOM(left); !strings.Contains(dom, `data-history-diff="inline"`) {
		t.Fatalf("expected rendered inline math to contain a diff marker, got [%s]", dom)
	}
}

func TestMarkDocInlineMathMove(t *testing.T) {
	left := &ast.Node{Type: ast.NodeParagraph, ID: "20260729000000-left01"}
	left.AppendChild(&ast.Node{
		Type:                      ast.NodeTextMark,
		TextMarkType:              "inline-math",
		TextMarkInlineMathContent: "a+b",
	})
	left.AppendChild(&ast.Node{Type: ast.NodeText, Tokens: []byte("text")})
	right := &ast.Node{Type: ast.NodeParagraph, ID: "20260729000000-right1"}
	right.AppendChild(&ast.Node{Type: ast.NodeText, Tokens: []byte("text")})
	right.AppendChild(&ast.Node{
		Type:                      ast.NodeTextMark,
		TextMarkType:              "inline-math",
		TextMarkInlineMathContent: "a+b",
	})

	markDocInlineDiff(left, right)

	if "inline" != left.FirstChild.IALAttr("data-history-diff") {
		t.Fatal("expected the moved inline math on the left to be marked")
	}
	if "inline" != right.LastChild.IALAttr("data-history-diff") {
		t.Fatal("expected the moved inline math on the right to be marked")
	}
}

func TestMarkDocInlineTableCellBoundary(t *testing.T) {
	newTable := func(first, second string) *ast.Node {
		table := &ast.Node{Type: ast.NodeTable, ID: "20260729000000-table01"}
		row := &ast.Node{Type: ast.NodeTableRow}
		firstCell := &ast.Node{Type: ast.NodeTableCell}
		firstCell.AppendChild(&ast.Node{Type: ast.NodeText, Tokens: []byte(first)})
		secondCell := &ast.Node{Type: ast.NodeTableCell}
		secondCell.AppendChild(&ast.Node{Type: ast.NodeText, Tokens: []byte(second)})
		row.AppendChild(firstCell)
		row.AppendChild(secondCell)
		table.AppendChild(row)
		return table
	}
	left := newTable("ab", "c")
	right := newTable("a", "bc")

	markDocInlineDiff(left, right)

	if dom := util.NewLute().RenderNodeBlockDOM(left); !strings.Contains(dom, `data-history-diff="inline"`) {
		t.Fatalf("expected text moved across table cells to be marked, got [%s]", dom)
	}
	if dom := util.NewLute().RenderNodeBlockDOM(right); !strings.Contains(dom, `data-history-diff="inline"`) {
		t.Fatalf("expected text moved across table cells to be marked, got [%s]", dom)
	}
}

func TestRenderFallbackDocVersionUsesRawContent(t *testing.T) {
	version := &loadedDocVersion{
		tree:   &parse.Tree{Root: &ast.Node{Type: ast.NodeDocument, ID: "20260729000000-root001"}},
		title:  "Document",
		rootID: "20260729000000-root001",
		raw:    []byte(`{"ID":"20260729000000-root001"}`),
	}

	rendered := renderFallbackDocVersion(version)

	if string(version.raw) != rendered.Content {
		t.Fatalf("expected raw fallback content, got [%s]", rendered.Content)
	}
}

func TestParseDocVersionTreeNormalizesSpecAndRootID(t *testing.T) {
	oldConf := Conf
	Conf = NewAppConf()
	Conf.Editor = conf.NewEditor()
	Conf.Export = conf.NewExport()
	defer func() {
		Conf = oldConf
	}()
	luteEngine := NewLute()
	tree := parse.Parse("", []byte("content"), luteEngine.ParseOptions)
	tree.Root.ID = "20260729000000-oldroot"
	tree.Root.SetIALAttr("id", tree.Root.ID)
	tree.Root.Spec = ""
	data := render.NewJSONRenderer(tree, luteEngine.RenderOptions, luteEngine.ParseOptions).Render()

	normalized, err := parseDocVersionTree(data, "20260729000000-newroot")
	if err != nil {
		t.Fatalf("expected document version normalization to succeed: %s", err)
	}
	if treenode.CurrentSpec != normalized.Root.Spec {
		t.Fatalf("expected spec [%s], got [%s]", treenode.CurrentSpec, normalized.Root.Spec)
	}
	if "20260729000000-newroot" != normalized.Root.ID {
		t.Fatalf("expected normalized root ID, got [%s]", normalized.Root.ID)
	}
}

func TestDocDiffBlockSignatureIgnoresDescendantsAndDisplayAttrs(t *testing.T) {
	left := &ast.Node{
		Type: ast.NodeBlockquote,
		ID:   "20260729000000-left01",
		KramdownIAL: [][]string{
			{"updated", "20260729000000"},
			{"fold", "1"},
		},
	}
	leftChild := &ast.Node{Type: ast.NodeParagraph, ID: "20260729000000-child1"}
	leftChild.AppendChild(&ast.Node{Type: ast.NodeText, Tokens: []byte("before")})
	left.AppendChild(leftChild)

	right := &ast.Node{
		Type: ast.NodeBlockquote,
		ID:   "20260729000000-right1",
		KramdownIAL: [][]string{
			{"updated", "20260729000001"},
		},
	}
	rightChild := &ast.Node{Type: ast.NodeParagraph, ID: "20260729000000-child1"}
	rightChild.AppendChild(&ast.Node{Type: ast.NodeText, Tokens: []byte("after")})
	right.AppendChild(rightChild)

	if docDiffBlockSignature(left) != docDiffBlockSignature(right) {
		t.Fatal("expected descendant content and display attributes to be ignored")
	}
}

func TestDocDiffBlockSignatureIncludesAttributeViewContent(t *testing.T) {
	block := &ast.Node{
		Type:            ast.NodeAttributeView,
		ID:              "20260729000000-block01",
		AttributeViewID: "20260729000000-view001",
	}
	left := docDiffBlockSignatureWithAttributeViews(block, map[string]string{block.AttributeViewID: "left"})
	right := docDiffBlockSignatureWithAttributeViews(block, map[string]string{block.AttributeViewID: "right"})
	if left == right {
		t.Fatal("expected attribute view content to affect the block signature")
	}
}

func TestDocDiffAttributeViewSignatureNormalizesJSONObjects(t *testing.T) {
	left := []byte(`{
		"spec": 1,
		"id": "20260729000000-view001",
		"updatedAt": 1785342031853,
		"keyValues": [{"key": {"id": "key", "type": "block"}, "values": []}]
	}`)
	right := []byte(`{"keyValues":[{"values":[],"key":{"type":"block","id":"key"}}],"updatedAt":1785342031853,"id":"20260729000000-view001","spec":1}`)
	if docDiffAttributeViewSignature(left) != docDiffAttributeViewSignature(right) {
		t.Fatal("expected equivalent attribute view JSON objects to have the same signature")
	}
	changed := []byte(`{"keyValues":[],"updatedAt":1785342031853,"id":"20260729000000-view001","spec":1}`)
	if docDiffAttributeViewSignature(left) == docDiffAttributeViewSignature(changed) {
		t.Fatal("expected changed attribute view content to have a different signature")
	}
}

func TestMergeDocDiffBlockOrder(t *testing.T) {
	order := mergeDocDiffBlockOrder(
		[]string{"a", "deleted-before", "b", "deleted-after"},
		[]string{"a", "added", "b"},
	)
	expected := []string{"a", "added", "deleted-before", "b", "deleted-after"}
	if len(order) != len(expected) {
		t.Fatalf("expected %d block IDs, got %d", len(expected), len(order))
	}
	for i, id := range expected {
		if order[i] != id {
			t.Fatalf("expected block ID [%s] at index %d, got [%s]", id, i, order[i])
		}
	}
}

func TestDocDiffLargeReorder(t *testing.T) {
	var ids []string
	for i := 0; i < 2500; i++ {
		ids = append(ids, strconv.Itoa(i))
	}
	reordered := append([]string{"new"}, ids[1:]...)
	reordered = append(reordered, ids[0])
	moved := detectMovedDocBlocks(nil, nil, map[string][]string{"root": ids}, map[string][]string{"root": reordered})
	if len(moved) != 1 || !moved[ids[0]] {
		t.Fatalf("expected just the first block to move, got %d moves", len(moved))
	}
}

func TestDetectMovedDocBlocks(t *testing.T) {
	left := map[string]*docDiffBlock{
		"a": {parentID: "root"},
		"b": {parentID: "root"},
		"c": {parentID: "root"},
	}
	right := map[string]*docDiffBlock{
		"a": {parentID: "root"},
		"b": {parentID: "root"},
		"c": {parentID: "root"},
	}
	moved := detectMovedDocBlocks(left, right,
		map[string][]string{"root": {"a", "b", "c"}},
		map[string][]string{"root": {"b", "a", "c"}})
	if !moved["a"] && !moved["b"] {
		t.Fatal("expected a reordered block to be marked as moved")
	}
	if moved["c"] {
		t.Fatal("expected the stable block to remain unmoved")
	}
}
