package model

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"github.com/icha-senpai/note/inkwell/conf"
	"github.com/icha-senpai/note/inkwell/filesys"
	"github.com/icha-senpai/note/inkwell/treenode"
	"github.com/icha-senpai/note/inkwell/util"
	"github.com/icha-senpai/note/third_party/forks/lute/ast"
)

func TestBranchStorageAndMigration(t *testing.T) {
	f := setupFileOperationTest(t)
	previous := util.ConfDir
	util.ConfDir = t.TempDir()
	t.Cleanup(func() { util.ConfDir = previous })
	req := BranchRequest{Document: f.sourceID, Notebook: f.box.ID}
	key := ast.NewNodeID()
	old := branchStore{key: {ID: key, Name: "Legacy private draft", Revision: "old"}}
	data, err := json.Marshal(old)
	if err != nil {
		t.Fatal(err)
	}
	if err = os.MkdirAll(filepath.Dir(req.storePath()), 0700); err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(req.storePath(), data, 0600); err != nil {
		t.Fatal(err)
	}
	store, err := req.readBranches()
	if err != nil || store[key].Name != old[key].Name {
		t.Fatalf("legacy draft: %v", err)
	}
	migrateBranchStores("")
	sealed, err := os.ReadFile(req.storePath())
	if err != nil || bytes.Contains(sealed, []byte(old[key].Name)) {
		t.Fatal("plaintext persisted after write")
	}
	if _, err = req.readBranches(); err != nil {
		t.Fatal(err)
	}
	plain, err := req.crypt(sealed, false)
	if err != nil || !bytes.Equal(plain, data) {
		t.Fatal("migration changed original bytes")
	}
	migrateBranchStores("")
	if again, err := os.ReadFile(req.storePath()); err != nil || !bytes.Equal(again, sealed) {
		t.Fatal("migration re-encrypted unchanged data")
	}
	other := req
	other.Document = ast.NewNodeID()
	if _, err = other.crypt(sealed, false); err == nil {
		t.Fatal("accepted ciphertext from another document")
	}
	sealed[len(sealed)-1] ^= 1
	if _, err = req.crypt(sealed, false); err == nil {
		t.Fatal("accepted damaged branch data")
	}
}

func TestSelectedBranchSuggestions(t *testing.T) {
	f := setupFileOperationTest(t)
	Conf.Editor = conf.NewEditor()
	tree := treenode.NewTree(f.box.ID, f.sourcePath, "/Source", "Source")
	n := tree.Root.FirstChild
	n.AppendChild(&ast.Node{Type: ast.NodeText, Tokens: []byte("A \U0001F4D6 test and test")})
	b := &documentBranch{Blocks: captureBranch(tree), Requested: []string{n.ID}}
	req := BranchRequest{Source: "mcp", Block: n.ID}
	add := func(start int, quote, text string) string {
		t.Helper()
		req.Discussion = &EditorialRequest{Operation: "suggest", Hash: b.Blocks[0].Signature, Start: start, Quote: quote, Text: text}
		if err := discussBranch(b, tree, req); err != nil {
			t.Fatal(err)
		}
		return b.Threads[n.ID][len(b.Threads[n.ID])-1].ID
	}
	first := add(4, "test", "longer word")
	next := add(13, "test", "")
	overlap := add(5, "est", "abc")
	req.Discussion = &EditorialRequest{Operation: "stage_selected"}
	for _, ids := range [][]string{{first, overlap}, {first, first}, {first, ast.NewNodeID()}} {
		req.Selected = ids
		if discussBranch(b, tree, req) == nil || b.Threads[n.ID][0].State != "open" || len(b.Requested) != 1 || b.Blocks[0].Proposed != b.Blocks[0].Base {
			t.Fatal("invalid batch changed the branch")
		}
	}
	req.Selected = []string{next, first}
	if err := discussBranch(b, tree, req); err != nil {
		t.Fatal(err)
	}
	if b.Blocks[0].Proposed != "A \U0001F4D6 longer word and " || b.Threads[n.ID][2].State != "open" || len(b.Requested) != 0 || n.FirstChild.TokensStr() != b.Blocks[0].Base {
		t.Fatal("batch did not preserve original offsets or unselected review")
	}
}

func TestBranchDiscussionStaleSelection(t *testing.T) {
	f := setupFileOperationTest(t)
	Conf.Editor = conf.NewEditor()
	tree := treenode.NewTree(f.box.ID, f.sourcePath, "/Source", "Source")
	n := tree.Root.FirstChild
	n.AppendChild(&ast.Node{Type: ast.NodeText, Tokens: []byte("original")})
	b := &documentBranch{Blocks: captureBranch(tree)}
	r := &EditorialRequest{Operation: "suggest", Hash: b.Blocks[0].Signature, Quote: "original", Text: "new"}
	req := BranchRequest{Source: "mcp", Block: n.ID, Discussion: r}
	if err := discussBranch(b, tree, req); err != nil {
		t.Fatal(err)
	}
	n.FirstChild.Tokens = []byte("changed original")
	rebaseBranch(b, tree)
	row := reviewBranch(b, tree)[0]
	if !row.Threads[0].Stale {
		t.Fatal("rebase silently moved the selection")
	}
	r.ID = row.Threads[0].ID
	r.Operation = "stage"
	if err := discussBranch(b, tree, req); err == nil {
		t.Fatal("staged stale text")
	}
	r.Operation, r.Hash, r.Start, r.Text = "reanchor", row.CurrentSignature, 8, ""
	if err := discussBranch(b, tree, req); err != nil {
		t.Fatal(err)
	}
	r.Operation = "stage"
	if err := discussBranch(b, tree, req); err != nil {
		t.Fatal(err)
	}
	if b.Blocks[0].Proposed != "changed new" || n.FirstChild.TokensStr() != "changed original" {
		t.Fatal("incorrect proposal or source edit")
	}
}

func TestBranchRichReviewAndResolution(t *testing.T) {
	f := setupFileOperationTest(t)
	Conf.Editor = conf.NewEditor()
	tree := treenode.NewTree(f.box.ID, f.sourcePath, "/Source", "Source")
	n := tree.Root.FirstChild
	n.SetIALAttr("custom-review", "keep")
	n.AppendChild(&ast.Node{Type: ast.NodeText, Tokens: []byte("Base")})
	b := &documentBranch{Blocks: captureBranch(tree)}
	md := "**Bold** and [link](https://example.com)"
	if err := branchChanges(b, []BranchEdit{{ID: n.ID, Text: &md, Format: "markdown"}}); err != nil {
		t.Fatal(err)
	}
	rows, err := branchSelection(b, tree, []string{n.ID})
	if err != nil {
		t.Fatal(err)
	}
	tx := &Transaction{luteEngine: util.NewLute()}
	if err = tx.branchOperations(tree, rows); err != nil {
		t.Fatal(err)
	}
	changed := tx.luteEngine.BlockDOM2Tree(tx.DoOperations[0].Data.(string)).Root.FirstChild
	if changed.ID != n.ID || changed.IALAttr("custom-review") != "keep" || !changed.FirstChild.IsTextMarkType("strong") {
		t.Fatal("lost native ID, formatting or properties")
	}
	n.FirstChild.Tokens = []byte("Concurrent")
	conflict := reviewBranch(b, tree)[0]
	if conflict.State != "conflict" {
		t.Fatal("lost concurrent edit")
	}
	res := BranchResolution{ID: n.ID, Choice: "proposed", Current: &conflict.Current, Signature: conflict.CurrentSignature}
	n.SetIALAttr("custom-review", "newer")
	if err = resolveBranch(b, tree, []BranchResolution{res}); err == nil {
		t.Fatal("resolved stale metadata")
	}
	res.Signature = reviewBranch(b, tree)[0].CurrentSignature
	if err = resolveBranch(b, tree, []BranchResolution{res}); err != nil {
		t.Fatal(err)
	}
	if row := reviewBranch(b, tree)[0]; row.State != "pending" || row.Current != "Concurrent" || row.Proposed != md {
		t.Fatalf("resolution modified live content: %+v", row)
	}
}

func TestBranchMigrationDefersLockedAndReadonlyStores(t *testing.T) {
	f := setupFileOperationTest(t)
	previous, readonly := util.ConfDir, util.ReadOnly
	util.ConfDir = t.TempDir()
	t.Cleanup(func() { util.ConfDir, util.ReadOnly = previous, readonly })
	req := BranchRequest{Notebook: f.box.ID, Document: f.sourceID}
	if err := os.MkdirAll(filepath.Dir(req.storePath()), 0700); err != nil {
		t.Fatal(err)
	}
	key := ast.NewNodeID()
	original := []byte(`{"` + key + `":{"id":"` + key + `","revision":"old","future":{"preserve":true}}}`)
	if err := os.WriteFile(req.storePath(), original, 0600); err != nil {
		t.Fatal(err)
	}
	checkOriginal := func() {
		t.Helper()
		if data, err := os.ReadFile(req.storePath()); err != nil || !bytes.Equal(data, original) {
			t.Fatal("unexpected migration")
		}
	}
	util.ReadOnly = true
	migrateBranchStores("")
	checkOriginal()
	util.ReadOnly = false
	cfg := f.box.GetConf()
	cfg.Encrypted = true
	if err := f.box.SaveConf(cfg); err != nil {
		t.Fatal(err)
	}
	migrateBranchStores("")
	checkOriginal()
	if _, err := req.readBranches(); err == nil {
		t.Fatal("read plaintext in encrypted notebook")
	}
	cachedDEKsLock.Lock()
	old, existed := cachedDEKs[f.box.ID]
	cachedDEKs[f.box.ID] = bytes.Repeat([]byte{7}, 32)
	cachedDEKsLock.Unlock()
	t.Cleanup(func() {
		cachedDEKsLock.Lock()
		defer cachedDEKsLock.Unlock()
		if existed {
			cachedDEKs[f.box.ID] = old
		} else {
			delete(cachedDEKs, f.box.ID)
		}
	})
	migrateBranchStores(f.box.ID)
	cipher, err := os.ReadFile(req.storePath())
	if err != nil || !util.IsCiphertext(cipher) {
		t.Fatal("expected notebook encryption")
	}
	data, err := req.crypt(cipher, false)
	if err != nil || !bytes.Equal(data, original) {
		t.Fatal("migration lost unknown fields")
	}
}

func TestBranchStructuralSelection(t *testing.T) {
	f := setupFileOperationTest(t)
	Conf.Editor = conf.NewEditor()
	tree := treenode.NewTree(f.box.ID, f.sourcePath, "/Source", "Source")
	first := tree.Root.FirstChild
	last := treenode.NewParagraph(ast.NewNodeID())
	tree.Root.AppendChild(last)
	b := &documentBranch{Blocks: captureBranch(tree)}
	text := "**New**"
	if err := branchChanges(b, []BranchEdit{{ID: last.ID, Action: "delete"}, {Action: "insert", After: first.ID, Text: &text, Format: "markdown"}}); err != nil {
		t.Fatal(err)
	}
	insert := b.Blocks[2].ID
	rows, err := branchSelection(b, tree, []string{last.ID, insert})
	if err != nil {
		t.Fatal(err)
	}
	tx := &Transaction{luteEngine: util.NewLute()}
	if err = tx.branchOperations(tree, rows); err != nil {
		t.Fatal(err)
	}
	if tx.DoOperations[0].ID != insert || tx.DoOperations[1].Action != "delete" || tx.UndoOperations[0].ID != last.ID || tx.UndoOperations[1].Action != "delete" {
		t.Fatal("unexpected apply or undo order")
	}
	b.Blocks[2].After = last.ID
	if _, err = branchSelection(b, tree, []string{last.ID, insert}); err == nil {
		t.Fatal("accepted deleted insertion anchor")
	}
	if _, err = branchSelection(b, tree, []string{last.ID, last.ID}); err == nil {
		t.Fatal("accepted repeated operation")
	}
}

func TestBranchContainerInsertion(t *testing.T) {
	f := setupFileOperationTest(t)
	Conf.Editor = conf.NewEditor()
	tree := treenode.NewTree(f.box.ID, f.sourcePath, "/Source", "Source")
	draft := &documentBranch{Blocks: captureBranch(tree)}
	list := "- **First**\n- Next"
	if err := branchChanges(draft, []BranchEdit{{Action: "insert", Text: &list, Format: "markdown"}}); err != nil {
		t.Fatal(err)
	}
	id := draft.Blocks[1].ID
	rows, err := branchSelection(draft, tree, []string{id})
	if err != nil {
		t.Fatal(err)
	}
	tx := &Transaction{luteEngine: util.NewLute()}
	if err = tx.branchOperations(tree, rows); err != nil {
		t.Fatal(err)
	}
	inserted := tx.luteEngine.BlockDOM2Tree(tx.DoOperations[0].Data.(string)).Root.FirstChild
	if inserted.Type != ast.NodeList || inserted.ID != id || inserted.FirstChild.ID == inserted.LastChild.ID {
		t.Fatal("missing or duplicate list IDs")
	}
	tree.Root.PrependChild(inserted)
	if got := reviewBranch(draft, tree)[1]; got.State != "applied" {
		t.Fatalf("inserted list state: %+v", got)
	}
}

func TestBranchNestedPlacement(t *testing.T) {
	f := setupFileOperationTest(t)
	Conf.Editor = conf.NewEditor()
	tree := treenode.NewTree(f.box.ID, f.sourcePath, "/Source", "Source")
	first := tree.Root.FirstChild
	quote, err := parseBranchMarkdown(util.NewLute(), "> Inside")
	if err != nil {
		t.Fatal(err)
	}
	tree.Root.AppendChild(quote)
	b := &documentBranch{Blocks: captureBranch(tree)}
	var child string
	for _, row := range b.Blocks {
		if row.Parent == quote.ID {
			child = row.ID
		}
	}
	if child == "" {
		t.Fatal("missing nested block")
	}
	if err = branchChanges(b, []BranchEdit{{ID: first.ID, Action: "move", Target: quote.ID, After: child}}); err != nil {
		t.Fatal(err)
	}
	rows, err := branchSelection(b, tree, []string{first.ID})
	if err != nil {
		t.Fatal(err)
	}
	tx := &Transaction{luteEngine: util.NewLute()}
	if err = tx.branchOperations(tree, rows); err != nil {
		t.Fatal(err)
	}
	if tx.DoOperations[0].ParentID != quote.ID || tx.UndoOperations[0].ParentID != tree.Root.ID {
		t.Fatal("wrong move or undo parent")
	}
	if err = branchChanges(b, []BranchEdit{{ID: quote.ID, Action: "delete"}}); err != nil {
		t.Fatal(err)
	}
	if _, err = branchSelection(b, tree, []string{first.ID, quote.ID}); err == nil {
		t.Fatal("accepted disappearing parent")
	}
	if err = branchChanges(b, []BranchEdit{{ID: child, Action: "delete"}}); err != nil {
		t.Fatal(err)
	}
	if _, err = branchSelection(b, tree, []string{child}); err == nil {
		t.Fatal("accepted empty container")
	}
	treenode.GetNodeInTree(tree, child).InsertAfter(first)
	if got := reviewBranch(b, tree)[0]; got.State != "applied" {
		t.Fatalf("nested move: %+v", got)
	}
}

func TestBranchRebasePreservesConflictsAndNewBlocks(t *testing.T) {
	f := setupFileOperationTest(t)
	Conf.Editor = conf.NewEditor()
	tree := treenode.NewTree(f.box.ID, f.sourcePath, "/Source", "Source")
	first := tree.Root.FirstChild
	first.AppendChild(&ast.Node{Type: ast.NodeText, Tokens: []byte("Original")})
	b := &documentBranch{Blocks: captureBranch(tree)}
	proposal := "Suggestion"
	edits := []BranchEdit{{ID: first.ID, Text: &proposal}, {Action: "insert", Text: &proposal}}
	if err := branchChanges(b, edits); err != nil {
		t.Fatal(err)
	}
	b.record("save", BranchRequest{Source: "mcp", Edits: edits})
	if len(b.Activity[0].Blocks) != 2 || b.Activity[0].Blocks[1] != b.Blocks[1].ID {
		t.Fatal("missing insertion provenance")
	}
	first.FirstChild.Tokens = []byte("Other writer")
	newBlock := treenode.NewParagraph(ast.NewNodeID())
	tree.Root.PrependChild(newBlock)
	rebaseBranch(b, tree)
	rows := reviewBranch(b, tree)
	if len(rows) != 3 || rows[0].ID != newBlock.ID || rows[1].Base != "Original" || rows[1].State != "conflict" || rows[2].State != "pending" {
		t.Fatalf("unexpected rebase: %+v", rows)
	}
	if err := resolveBranch(b, tree, []BranchResolution{{ID: first.ID, Choice: "base", Current: &rows[1].Current, Signature: rows[1].CurrentSignature}}); err != nil {
		t.Fatal(err)
	}
	if r := reviewBranch(b, tree)[1]; r.Proposed != "Original" || r.Current != "Other writer" || r.State != "pending" {
		t.Fatalf("unexpected baseline resolution: %+v", r)
	}
}

func TestDocumentBranchIsolation(t *testing.T) {
	f := setupFileOperationTest(t)
	previous := util.ConfDir
	util.ConfDir = t.TempDir()
	t.Cleanup(func() { util.ConfDir = previous })
	Conf.Editor = conf.NewEditor()
	req := BranchRequest{Document: f.sourceID, Notebook: f.box.ID, Name: "Review"}
	path := filepath.Join(util.DataDir, f.box.ID, f.sourcePath)
	before, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	first, err := DocumentBranches("create", req)
	if err != nil {
		t.Fatal(err)
	}
	req.Name = "Other"
	second, err := DocumentBranches("create", req)
	if err != nil {
		t.Fatal(err)
	}
	proposal := "Proposed"
	req.Branch, req.Revision = first.Branch, first.Revision
	req.Edits = []BranchEdit{{ID: f.childID, Text: &proposal}}
	saved, err := DocumentBranches("save", req)
	if err != nil || saved.Blocks[0].State != "pending" {
		t.Fatalf("save: %+v, %v", saved, err)
	}
	if _, err = DocumentBranches("save", req); err == nil {
		t.Fatal("accepted a stale draft")
	}
	req.Selected = []string{f.childID}
	if _, err = DocumentBranches("merge", req); err == nil {
		t.Fatal("accepted an unreviewed draft revision")
	}
	req.Branch = second.Branch
	other, err := DocumentBranches("get", req)
	if err != nil || other.Blocks[0].State != "unchanged" {
		t.Fatalf("branch interference: %+v, %v", other, err)
	}
	if after, err := os.ReadFile(path); err != nil || !bytes.Equal(before, after) {
		t.Fatal("proposing changed the document")
	}

	tree := treenode.NewTree(f.box.ID, f.sourcePath, "/Source", "Source")
	tree.Root.FirstChild.ID = f.childID
	tree.Root.FirstChild.SetIALAttr("id", f.childID)
	tree.Root.FirstChild.AppendChild(&ast.Node{Type: ast.NodeText, Tokens: []byte("Concurrent edit")})
	if _, err = filesys.WriteTree(tree); err != nil {
		t.Fatal(err)
	}
	req.Branch, req.Revision = first.Branch, saved.Revision
	review, err := DocumentBranches("get", req)
	if err != nil || review.Blocks[0].State != "conflict" {
		t.Fatalf("expected conflict: %+v, %v", review, err)
	}
	if _, err = DocumentBranches("merge", req); err == nil {
		t.Fatal("overwrote a concurrent edit")
	}
	if after, err := os.ReadFile(path); err != nil || !bytes.Contains(after, []byte("Concurrent edit")) {
		t.Fatal("lost concurrent edit")
	}
	boxConf := f.box.GetConf()
	boxConf.Encrypted = true
	if err = f.box.SaveConf(boxConf); err != nil {
		t.Fatal(err)
	}
	if _, err = DocumentBranches("get", req); err == nil {
		t.Fatal("returned drafts for an encrypted notebook")
	}
}
