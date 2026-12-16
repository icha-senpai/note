package model

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/icha-senpai/note/inkwell/cache"
	"github.com/icha-senpai/note/inkwell/conf"
	"github.com/icha-senpai/note/inkwell/filesys"
	"github.com/icha-senpai/note/inkwell/treenode"
	"github.com/icha-senpai/note/inkwell/util"
	"github.com/icha-senpai/note/third_party/forks/lute/ast"
)

func TestPublicationLayout(t *testing.T) {
	setupFileOperationTest(t)
	Conf.Sync, Conf.Editor = conf.NewSync(), conf.NewEditor()
	d := ManuscriptDraft{Complete: true, Manuscript: Manuscript{Title: "A & B", Layout: PublicationLayout{Byline: "Jane", Paper: "A5", Size: 11, Margin: 18, Contents: true, Breaks: true, References: true},
		Sections: []ManuscriptSection{
			{Heading: "One", Markdown: "**Published**\n\n![image](https://example.invalid/file.png)\n\n<script>bad()</script>", Notes: "private", Citation: "Book & page"},
			{Heading: "Two", Markdown: "Next", Citation: "Book & page"},
			{Heading: "Secret", Exclude: true, Markdown: "omitted"},
		}}}
	out := d.PublicationHTML()
	for _, part := range []string{"A &amp; B", "<strong>Published</strong>", "size:A5;margin:18mm", "break-before:page", "Jane", `href="#part-1"`} {
		if !strings.Contains(out, part) {
			t.Fatalf("missing %q in %s", part, out)
		}
	}
	for _, part := range []string{"<script", "example.invalid", "private", "Secret", "omitted"} {
		if strings.Contains(out, part) {
			t.Fatal("unexpected output", part)
		}
	}
	if strings.Count(out, "Book &amp; page") != 1 || strings.Count(out, `href="#ref-1"`) != 2 {
		t.Fatal("citation numbering", out)
	}
	d.Layout.Margin = 100
	if d.PublicationHTML() != "" {
		t.Fatal("invalid print settings accepted")
	}
}

func TestEditorialReviewConflicts(t *testing.T) {
	f := setupFileOperationTest(t)
	Conf.Sync = conf.NewSync()
	req := KnowledgeRequest{Notebook: f.box.ID, Revision: "initial", Capture: &NotebookCapture{Text: "\U0001f4da red red"}}
	run := func(action string) *KnowledgeResult {
		t.Helper()
		req.Action = action
		result, err := Knowledge(req, "mcp")
		if err != nil {
			t.Fatal(action, err)
		}
		req.Revision = result.Revision
		return result
	}
	id := run("capture").Objects[0].ID
	req.Manuscript = &Manuscript{Title: "Draft", Sections: []ManuscriptSection{{Object: id}}}
	d := run("save_manuscript").Draft
	req.ManuscriptID = d.ID
	part := d.Sections[0]
	r := &EditorialRequest{Operation: "suggest", Section: part.ID, Start: 2, Quote: "red", Hash: part.Hash, Text: "green"}
	req.Editorial = r
	change := run("editorial").Draft.Sections[0].Threads[0]
	r.Operation, r.Text = "comment", "review this"
	run("editorial")
	r.Start = 6
	run("editorial")
	req.Object = id
	req.Capture.Text = "Other red red"
	run("capture")
	req.Object = ""
	r.Operation, r.ID, r.Text = "accept", change.ID, ""
	req.Action = "editorial"
	if _, err := Knowledge(req, "mcp"); err == nil {
		t.Fatal("stale passage accepted")
	}
	part = run("manuscripts").Draft.Sections[0]
	r.Operation, r.Start, r.Hash = "reanchor", 6, part.Hash
	run("editorial")
	r.ID = part.Threads[1].ID
	run("editorial")
	r.ID, r.Start = part.Threads[2].ID, 10
	run("editorial")
	r.Operation, r.ID = "accept", change.ID
	accepted := run("editorial").Draft
	part = accepted.Sections[0]
	if !part.Pinned || part.Markdown != "Other green red" || !part.Threads[1].Stale || part.Threads[2].Stale || part.Threads[2].Start != 12 || strings.Contains(accepted.Markdown, "review this") {
		t.Fatal(part)
	}
	if _, err := Knowledge(req, "mcp"); err == nil {
		t.Fatal("accepted twice")
	}
	req.Object = id
	if run("get").Objects[0].Capture.Text != "Other red red" {
		t.Fatal("source changed")
	}
}

func TestResearchSectionRestore(t *testing.T) {
	f := setupFileOperationTest(t)
	Conf.Sync, Conf.Editor = conf.NewSync(), conf.NewEditor()
	req := KnowledgeRequest{Notebook: f.box.ID, Revision: "initial", Action: "save_manuscript", Manuscript: &Manuscript{Title: "Research", Layout: PublicationLayout{References: true},
		Sources:  []ResearchSource{{ID: "book", Title: "First edition"}, {ID: "hidden", Title: "Excluded material"}},
		Sections: []ManuscriptSection{{Object: f.sourceID, Citations: []ResearchCitation{{Source: "book", Locator: "p. 9"}}}, {Object: f.childID, Citations: []ResearchCitation{{Source: "book", Locator: "p. 31"}}}, {Object: f.sourceID, Exclude: true, Citations: []ResearchCitation{{Source: "hidden"}}}}}}
	save := func() *KnowledgeResult {
		t.Helper()
		res, err := Knowledge(req, "http")
		if err != nil {
			t.Fatal(err)
		}
		req.Revision = res.Revision
		return res
	}
	first := save()
	if strings.Contains(first.Draft.HTML+first.Draft.Markdown, "Excluded material") || strings.Count(first.Draft.HTML, "First edition") != 1 || strings.Count(first.Draft.Markdown, "First edition") != 1 {
		t.Fatal("references not deduplicated or private material leaked")
	}
	req.Manuscript = &first.Draft.Manuscript
	req.Manuscript.Sources = []ResearchSource{}
	if _, err := Knowledge(req, "http"); err == nil {
		t.Fatal("removed cited work")
	}
	req.Manuscript.Sources = nil
	req.Manuscript.Sections[0].Citations = nil
	legacy := save()
	if len(legacy.Draft.Sources) != 2 || len(legacy.Draft.Sections[0].Citations) != 1 {
		t.Fatal("old client lost citations")
	}
	req.Manuscript = &legacy.Draft.Manuscript
	req.Manuscript.Sources[0].Title = "Second edition"
	save()
	req.Manuscript = nil
	req.ManuscriptID = first.Draft.ID
	req.RestoreRevision = first.Revision
	req.RestoreSection = first.Draft.Sections[0].ID
	d := save().Draft
	if len(d.Sources) != 3 || d.Sections[0].Citations[0].Source == "book" || d.Sections[1].Citations[0].Source != "book" || !strings.Contains(d.Markdown, "1. First edition") || !strings.Contains(d.Markdown, "2. Second edition") {
		t.Fatal(d.Markdown)
	}
}

func TestManuscriptPinAndRestore(t *testing.T) {
	f := setupFileOperationTest(t)
	Conf.Sync, Conf.Editor = conf.NewSync(), conf.NewEditor()
	req := KnowledgeRequest{Notebook: f.box.ID, Revision: "initial", Action: "capture", Capture: &NotebookCapture{Text: "First two words"}}
	run := func(action string) *KnowledgeResult {
		t.Helper()
		req.Action = action
		result, err := Knowledge(req, "http")
		if err != nil {
			t.Fatal(action, err)
		}
		req.Revision = result.Revision
		return result
	}
	id := run("capture").Objects[0].ID
	req.Manuscript = &Manuscript{Title: "Research", Sections: []ManuscriptSection{{Object: id, Pinned: true, Notes: "private", Citation: "Paper 1"}, {Object: id, Folder: "Part one", Scene: true}, {Object: f.sourceID, Exclude: true}}}
	req.Manuscript.EditorialNotes = []EditorialNote{{Title: "private idea"}}
	req.Manuscript.Sections[0].EditorialNotes = []EditorialNote{{Title: "private chapter", Priority: "high", Quote: "First"}, {Title: "private second", Done: true}}
	first := run("save_manuscript")
	if first.Draft.Words != 6 || !first.Draft.Complete || strings.Contains(first.Draft.HTML, "private") || strings.Contains(first.Draft.Markdown, "private") || !strings.Contains(first.Draft.Markdown, "Paper 1") {
		t.Fatal(first.Draft)
	}
	req.ManuscriptID = first.Draft.ID
	req.Object = id
	req.Capture.Text = "Edited"
	run("capture")
	req.Object = ""
	changed := run("manuscripts")
	if len(changed.Manuscripts[0].EditorialNotes) != 0 || len(changed.Draft.EditorialNotes) != 1 || len(changed.Draft.Sections[0].EditorialNotes) != 2 || changed.Draft.Sections[0].EditorialNotes[0].ID == "" {
		t.Fatal("private notes missing from draft or exposed in summaries")
	}
	if !changed.Draft.Sections[1].Scene || changed.Draft.Sections[1].Folder != "Part one" || strings.Contains(changed.Draft.Markdown, "Part one") {
		t.Fatal("writing outline metadata lost or published")
	}
	if len(changed.Manuscripts) != 1 || changed.Manuscripts[0].SavedWords != 6 || changed.Manuscripts[0].Sections != nil {
		t.Fatalf("summary should count saved, included sections without returning their contents: %+v", changed.Manuscripts)
	}
	if changed.Draft.Words != 4 || changed.Draft.Sections[0].LiveMarkdown != "Edited" || changed.Draft.Sections[0].Markdown != "First two words" {
		t.Fatal(changed.Draft)
	}
	req.Action = "save_manuscript"
	req.Manuscript = &first.Draft.Manuscript
	if _, err := Knowledge(req, "http"); err == nil {
		t.Fatal("accepted stale live hash")
	}
	req.Manuscript = &changed.Draft.Manuscript
	req.Manuscript.Sections[0].Hash = changed.Draft.Sections[0].LiveHash
	req.Manuscript.Sections[0].Markdown = "client substitution"
	if updated := run("save_manuscript"); updated.Draft.Sections[0].Markdown != "Edited" {
		t.Fatal("untrusted pin")
	}
	req.Manuscript = nil
	req.RestoreRevision = first.Revision
	if restored := run("save_manuscript"); restored.Draft.Sections[0].Markdown != "First two words" || restored.Draft.Words != 4 || len(restored.History) != 3 {
		t.Fatal("failed to restore old pin")
	}
}

func TestEditorLayoutProjection(t *testing.T) {
	f := setupFileOperationTest(t)
	Conf.Sync = conf.NewSync()
	req := KnowledgeRequest{Notebook: f.box.ID, Action: "save_editor_layout", Revision: "initial", EditorLayout: &EditorLayout{Width: "wide", Font: "serif", Spacing: "double"}}
	first, err := Knowledge(req, "http")
	if err != nil {
		t.Fatal(err)
	}
	req.Object, req.Revision = f.sourceID, first.Revision
	req.EditorLayout = &EditorLayout{Font: "default"}
	doc, err := Knowledge(req, "mcp")
	if err != nil {
		t.Fatal(err)
	}
	req.Revision = doc.Revision
	req.EditorLayout = &EditorLayout{Width: "-1"}
	if _, err = Knowledge(req, "http"); err == nil {
		t.Fatal("accepted invalid width")
	}
	req.Action = "editor_layout"
	got, err := Knowledge(req, "http")
	if err != nil || got.Revision != doc.Revision || *got.EditorLayout != *doc.EditorLayout || got.EditorLayout.Effective != (EditorLayout{Width: "wide", Font: "default", Spacing: "double"}) {
		t.Fatal("layout projection disagrees with journal", err)
	}
	req.At = first.Revision
	got, err = Knowledge(req, "mcp")
	if err != nil || got.EditorLayout.Effective.Font != "serif" {
		t.Fatal("historical inheritance", err)
	}
	if _, err = Knowledge(KnowledgeRequest{Notebook: f.box.ID, Action: "access", Revision: doc.Revision, Access: &KnowledgeAccess{HTTP: "read", MCP: "off"}}, "local-ui"); err != nil {
		t.Fatal(err)
	}
	if _, err = Knowledge(req, "mcp"); err == nil {
		t.Fatal("historical layout bypassed revoked access")
	}
}

func TestNotebookWorkspaceRestore(t *testing.T) {
	f := setupFileOperationTest(t)
	Conf.Sync = conf.NewSync()
	req := KnowledgeRequest{Notebook: f.box.ID, Revision: "initial", Action: "save_workspace", Workspace: &NotebookWorkspace{Home: f.sourceID, Name: "Project", Accent: "teal", Shortcuts: []string{f.sourceID}}}
	first, err := Knowledge(req, "mcp")
	if err != nil {
		t.Fatal(err)
	}
	req.Revision = first.Revision
	req.Workspace = &NotebookWorkspace{Home: ast.NewNodeID()}
	if _, err = Knowledge(req, "http"); err == nil {
		t.Fatal("accepted missing home")
	}
	req.Workspace = &NotebookWorkspace{Home: f.sourceID, Paused: true, Compact: true}
	second, err := Knowledge(req, "http")
	if err != nil || len(second.History) != 2 {
		t.Fatal("version history", err)
	}
	req.Action = "home"
	if home, err := Knowledge(req, "http"); err != nil || !home.Workspace.Paused || len(home.Destinations) > 0 {
		t.Fatal("pause failed", err)
	}
	req.Action = "workspace"
	req.At = first.Revision
	preview, err := Knowledge(req, "http")
	if err != nil || preview.Workspace.Name != "Project" || len(preview.History) != 1 {
		t.Fatal("incorrect preview", err)
	}
	req.Action, req.At, req.Workspace = "save_workspace", "", &preview.Workspace
	if _, err = Knowledge(req, "http"); err == nil {
		t.Fatal("restored stale workspace")
	}
	req.Revision = second.Revision
	restored, err := Knowledge(req, "http")
	if err != nil || len(restored.History) != 3 || restored.History[1].Workspace.Paused != true || restored.Workspace.Accent != "teal" {
		t.Fatal("restore erased prior version", err)
	}
}

func TestInterruptedCaptureDocument(t *testing.T) {
	t.Run("root", func(t *testing.T) { interruptedCaptureDocument(t, false) })
	t.Run("child", func(t *testing.T) { interruptedCaptureDocument(t, true) })
}

func interruptedCaptureDocument(t *testing.T, nested bool) {
	f := setupFileOperationTest(t)
	Conf.Sync, Conf.Editor = conf.NewSync(), conf.NewEditor()
	req := KnowledgeRequest{Action: "capture", Notebook: f.box.ID, Revision: "initial", Capture: &NotebookCapture{Title: "Research & notes", Text: "**Literal**\n\n{{title}}\n", Origin: f.sourceID}}
	start, err := Knowledge(req, "http")
	if err != nil {
		t.Fatal(err)
	}
	req.Action, req.Object, req.Revision, req.Capture = "preview_capture", start.Objects[0].ID, start.Revision, nil
	if nested {
		req.CaptureParent = f.sourceID
	}
	preview, err := Knowledge(req, "mcp")
	if err != nil {
		t.Fatal(err)
	}
	// Simulate stopping after the document is published but before the inbox journal is advanced.
	tree := preview.CaptureDocument.tree(f.box.ID)
	if nested && tree.Path != "/"+f.sourceID+"/"+tree.ID+".sy" {
		t.Fatal("incorrect child destination", tree.Path)
	}
	if _, err = filesys.WriteTree(tree); err != nil {
		t.Fatal(err)
	}
	if nested && checkUnindexedCapture(f.box.ID, tree.ID) == nil {
		t.Fatal("missed an unindexed child document")
	}
	treenode.UpsertBlockTree(tree)
	t.Cleanup(func() { cache.RemoveTreeData(tree.ID); cache.RemoveDocIAL(tree.Path) })
	path := filepath.Join(util.DataDir, f.box.ID, tree.Path)
	before, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if nested {
		wrong := req
		wrong.CaptureParent = ""
		if _, err := Knowledge(wrong, "http"); err == nil {
			t.Fatal("resumed under a different parent")
		}
	}
	retry, err := Knowledge(req, "http")
	if err != nil || !retry.CaptureDocument.Resume {
		t.Fatal("failed to identify interrupted filing", err)
	}
	req.Action, req.Plan = "file_capture", retry.Plan
	filed, err := Knowledge(req, "mcp")
	if err != nil || filed.Objects[0].Document != tree.ID || filed.Objects[0].Capture.Origin != f.sourceID {
		t.Fatal("failed to resume filing", err)
	}
	if _, err = Knowledge(req, "http"); err == nil {
		t.Fatal("accepted duplicate request")
	}
	after, err := os.ReadFile(path)
	if err != nil || !bytes.Equal(before, after) {
		t.Fatal("resume rewrote document", err)
	}
}

func TestNotebookCaptureLifecycle(t *testing.T) {
	f := setupFileOperationTest(t)
	Conf.Sync = conf.NewSync()
	filename := filepath.Join(util.DataDir, f.box.ID, f.sourcePath)
	before, err := os.ReadFile(filename)
	if err != nil {
		t.Fatal(err)
	}
	req := KnowledgeRequest{Notebook: f.box.ID, Action: "capture", Revision: "initial", Capture: &NotebookCapture{Text: "A question\nMeasure tomorrow", Origin: f.sourceID}}
	first, err := Knowledge(req, "mcp")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = Knowledge(req, "mcp"); err == nil {
		t.Fatal("stale retry duplicated capture")
	}
	req.Object, req.Revision = first.Objects[0].ID, first.Revision
	req.Capture = &NotebookCapture{Text: "Measure today", State: "filed", FiledUnder: ast.NewNodeID()}
	if _, err = Knowledge(req, "http"); err == nil {
		t.Fatal("invalid filing destination")
	}
	req.Capture.FiledUnder = f.sourceID
	filed, err := Knowledge(req, "http")
	if err != nil {
		t.Fatal(err)
	}
	item := filed.Objects[0]
	if item.ID != req.Object || item.Capture.Origin != f.sourceID || item.Capture.Source != "mcp" || item.Document != f.sourceID {
		t.Fatal("lost source or identity")
	}
	req.Revision = filed.Revision
	req.Capture.State = "archived"
	archived, err := Knowledge(req, "http")
	if err != nil {
		t.Fatal(err)
	}
	q := KnowledgeRequest{Notebook: f.box.ID, Action: "query", Query: &KnowledgeQuery{Kind: "capture", CaptureState: "inbox", Search: "tomorrow"}}
	if live, err := Knowledge(q, "http"); err != nil || live.Total != 0 {
		t.Fatal("archived item in inbox", err)
	}
	q.At = first.Revision
	if old, err := Knowledge(q, "http"); err != nil || old.Total != 1 || old.Objects[0].Title != "A question" {
		t.Fatal("lost capture history", err)
	}
	req.Revision = archived.Revision
	req.Capture.State, req.Capture.FiledUnder = "inbox", ""
	if restored, err := Knowledge(req, "http"); err != nil || restored.Objects[0].ID != item.ID {
		t.Fatal("restore failed", err)
	}
	history := KnowledgeRequest{Action: "history", Notebook: f.box.ID, Object: item.ID, Kind: "capture", PageSize: 2, At: archived.Revision}
	page, err := Knowledge(history, "mcp")
	if err != nil || page.Total != 3 || page.NextPage != 2 || len(page.History) != 2 || page.History[0].Revision != archived.Revision || page.History[1].Revision != filed.Revision {
		t.Fatal("incorrect history prefix", err)
	}
	history.Page = page.NextPage
	page, err = Knowledge(history, "http")
	if err != nil || page.Total != 3 || page.NextPage != 0 || len(page.History) != 1 || page.History[0].Revision != first.Revision {
		t.Fatal("incorrect last page", err)
	}
	history.At = ""
	if _, err = Knowledge(history, "mcp"); err == nil {
		t.Fatal("missing snapshot accepted")
	}
	history.Page, history.PageSize = 1, 101
	if _, err = Knowledge(history, "http"); err == nil {
		t.Fatal("accepted oversized page")
	}
	history.Page, history.PageSize = 0, 0
	page, err = Knowledge(history, "http")
	if err != nil || page.Total != 1 || len(page.History) != 4 {
		t.Fatal("legacy history truncated", err)
	}
	if after, err := os.ReadFile(filename); err != nil || !bytes.Equal(before, after) {
		t.Fatal("filing edited native document")
	}
}

func TestKnowledgeAccessCurrentPolicy(t *testing.T) {
	f := setupFileOperationTest(t)
	Conf.Sync = conf.NewSync()
	req := KnowledgeRequest{Notebook: f.box.ID, Action: "access", Revision: "initial", Access: &KnowledgeAccess{HTTP: "edit", MCP: "off"}}
	if _, err := Knowledge(req, "http"); err == nil {
		t.Fatal("API changed policy")
	}
	data, err := Knowledge(req, "local-ui")
	if err != nil {
		t.Fatal(err)
	}
	req.Revision = data.Revision
	req.Action = "get"
	req.At = "initial"
	if _, err = Knowledge(req, "mcp"); err == nil {
		t.Fatal("historical read bypassed current access")
	}
	req.At = ""
	req.Action = "define"
	req.Field = KnowledgeField{Name: "Status", Type: "text"}
	if _, err = Knowledge(req, "http"); err == nil {
		t.Fatal("editor defined schema")
	}
	data, err = Knowledge(req, "local-ui")
	if err != nil {
		t.Fatal(err)
	}
	req.Revision = data.Revision
	req.Action = "set"
	req.Field = data.Fields[0]
	req.Value = "Draft"
	if _, err = Knowledge(req, "http"); err != nil {
		t.Fatal(err)
	}
}

func TestKnowledgeAutomation(t *testing.T) {
	f := setupFileOperationTest(t)
	Conf.Sync = conf.NewSync()
	req := KnowledgeRequest{Notebook: f.box.ID, Revision: "initial"}
	run := func(action string) *KnowledgeResult {
		t.Helper()
		req.Action = action
		data, err := Knowledge(req, "test")
		if err != nil {
			t.Fatalf("%s: %v", action, err)
		}
		req.Revision = data.Revision
		return data
	}
	req.Field = KnowledgeField{Name: "Status", Type: "text"}
	status := run("define").Fields[0]
	req.Field = KnowledgeField{Name: "Confirmed", Type: "boolean"}
	flag := run("define").Fields[0]
	req.Field = KnowledgeField{}
	req.Collection = &KnowledgeCollection{Name: "Documents", Query: KnowledgeQuery{Kind: "document"}}
	collection := run("collection").Collections[0]
	req.Rule = &KnowledgeRule{Name: "Mark", Trigger: "manual", Field: flag.ID, Value: false, CollectionID: collection.ID}
	req.RuleID = run("rule").Rules[0].ID
	preview := run("preview_run")
	if len(preview.Runs[0].Changes) != 2 {
		t.Fatal(preview.Runs)
	}
	req.Action = "run"
	if _, err := Knowledge(req, "test"); err == nil {
		t.Fatal("accepted missing preview")
	}
	req.Plan = preview.Plan
	retry := req
	done := run("run")
	if _, err := Knowledge(retry, "test"); err == nil {
		t.Fatal("accepted duplicate execution")
	}
	req.RunID, req.RuleID = done.Runs[0].ID, ""
	req.Plan = run("preview_run").Plan
	run("run")
	req.Object = f.sourceID
	if _, ok := run("get").Objects[0].Properties[flag.ID]; ok {
		t.Fatal("undo left an explicit value")
	}
	req.RunID = ""
	req.Rule = &KnowledgeRule{Name: "Review", Trigger: "change", Watch: status.ID, Field: flag.ID, Value: true, CollectionID: collection.ID}
	run("rule")
	req.Rule = &KnowledgeRule{Name: "Opposite", Trigger: "change", Watch: flag.ID, Field: status.ID, Value: "loop", CollectionID: collection.ID}
	run("rule")
	req.Field, req.Value = status, "Ready"
	triggered := run("set")
	if len(triggered.Runs) != 1 || triggered.Objects[0].Properties[flag.ID] != true || triggered.Objects[0].Properties[status.ID] != "Ready" {
		t.Fatal("trigger did not terminate after one hop")
	}
	req.Field, req.Value = flag, false
	run("set")
	req.Value = true
	run("set")
	req.RunID = triggered.Runs[0].ID
	req.Action = "preview_run"
	if _, err := Knowledge(req, "test"); err == nil {
		t.Fatal("undo overwrote later edits with matching final value")
	}
}

func TestHybridCollectionPermissions(t *testing.T) {
	f := setupFileOperationTest(t)
	Conf.Sync = conf.NewSync()
	req := KnowledgeRequest{Notebook: f.box.ID, Object: f.sourceID, Revision: "initial"}
	call := func(action, client string, allowed bool) *KnowledgeResult {
		t.Helper()
		req.Action = action
		res, err := Knowledge(req, client)
		if allowed != (err == nil) {
			t.Fatalf("%s %s allowed=%t: %v", action, client, allowed, err)
		}
		if err == nil {
			req.Revision = res.Revision
		}
		return res
	}
	req.Field = KnowledgeField{Name: "Approved", Type: "boolean"}
	field := call("define", "local-ui", true).Fields[0]
	req.Field = field
	req.Value = true
	call("set", "local-ui", true)
	req.Field = KnowledgeField{Name: "Decision", Type: "text", Formula: `choose(field("` + field.ID + `"),"yes","no")`}
	derived := call("define", "local-ui", true).Fields[1]
	req.Collection = &KnowledgeCollection{Name: "Review", Query: KnowledgeQuery{Kind: "document"}, LocalFields: []string{derived.ID}}
	call("collection", "local-ui", false)
	req.Collection.LocalFields = []string{field.ID}
	req.CollectionID = call("collection", "local-ui", true).Collections[0].ID
	req.Collection = nil
	req.Access = &KnowledgeAccess{MCP: "read", HTTP: "edit"}
	call("access", "local-ui", true)
	req.Access = nil
	req.Field = field
	req.Value = false
	call("set_local", "mcp", false)
	call("set", "http", false)
	req.Operation = "set_local"
	call("preview_change", "mcp", false)
	proposal := call("preview_change", "http", true)
	if len(proposal.Impact.Values) != 2 || proposal.Impact.Values[0].After.Origin != "collection:"+req.CollectionID && proposal.Impact.Values[1].After.Origin != "collection:"+req.CollectionID {
		t.Fatal("missing collection or computed change", proposal.Impact)
	}
	req.Plan = proposal.Plan
	call("apply_change", "mcp", false)
	call("apply_change", "http", true)
	req.Operation, req.Plan = "", ""
	if o := call("get", "mcp", true).Objects[0]; o.Properties[derived.ID] != "no" || o.Properties[field.ID] != false {
		t.Fatal("formula ignored false override")
	}
	call("clear_local", "mcp", false)
	trail := call("provenance", "mcp", true).Provenance
	if len(trail) != 2 || trail[0].After.Value != false || trail[0].After.Origin != "collection:"+req.CollectionID || trail[0].Before.Value != true {
		t.Fatalf("missing override history: %+v", trail)
	}
	req.CollectionID = ""
	if o := call("get", "http", true).Objects[0]; o.Properties[derived.ID] != "yes" || o.Properties[field.ID] != true {
		t.Fatal("source changed")
	}
}

func TestKnowledgeCollectionPages(t *testing.T) {
	f := setupFileOperationTest(t)
	Conf.Sync = conf.NewSync()
	req := KnowledgeRequest{Notebook: f.box.ID, Revision: "initial"}
	run := func(action string) *KnowledgeResult {
		t.Helper()
		req.Action = action
		data, err := Knowledge(req, "test")
		if err != nil {
			t.Fatalf("%s: %v", action, err)
		}
		req.Revision = data.Revision
		return data
	}
	req.Field = KnowledgeField{Name: "Cost", Type: "number", Inherit: true}
	cost := run("define").Fields[0].ID
	req.Field = KnowledgeField{ID: cost}
	req.Value = float64(3)
	run("set")
	req.Field = KnowledgeField{Name: "Done", Type: "boolean"}
	done := run("define").Fields[1].ID
	req.Object = f.sourceID
	req.Field = KnowledgeField{ID: done}
	req.Value = false
	run("set")
	req.Field = KnowledgeField{ID: cost}
	req.Value = float64(0)
	run("set")
	req.Field = KnowledgeField{}
	req.Value = nil
	for range 100 {
		id := ast.NewNodeID()
		tree := treenode.NewTree(f.box.ID, "/"+id+".sy", "/Extra", "Extra")
		treenode.UpsertBlockTree(tree)
	}
	q := KnowledgeQuery{Kind: "document", Order: cost, Group: done, Measure: cost, Filters: []KnowledgeFilter{{cost, "gte", float64(0)}}}
	req.Collection = &KnowledgeCollection{Name: "Budget", Query: q}
	saved := run("collection")
	req.CollectionID = saved.Collections[0].ID
	req.Collection = nil
	first := run("query")
	if first.Total != 102 || len(first.Objects) != 100 || first.Objects[0].ID != f.sourceID || first.Summary.Sum != 303 || len(first.Groups) != 2 || first.Groups[0].Key != false {
		t.Fatalf("wrong totals: %d %+v %+v", first.Total, first.Summary, first.Groups)
	}
	req.Page = 2
	second := run("query")
	if len(second.Objects) != 2 || second.Summary.Sum != 303 {
		t.Fatal("paging lost totals")
	}
	req.Page = 1
	req.Drill = &KnowledgeFilter{done, "eq", false}
	if r := run("query"); r.Total != 1 || r.Summary.Values != 1 || r.Summary.Sum != 0 {
		t.Fatal("zero or false lost")
	}
	req.Drill = nil
	req.Field = KnowledgeField{ID: cost}
	req.Value = float64(-1)
	run("set")
	req.Field, req.Value = KnowledgeField{}, nil
	if run("query").Total != 101 {
		t.Fatal("collection not live")
	}
	req.At = saved.Revision
	if run("query").Total != 102 {
		t.Fatal("historical collection mismatch")
	}
	req.At, req.CollectionID = "", ""
	q.Filters = append(q.Filters, KnowledgeFilter{done, "eq", false})
	q.MatchAny = true
	req.Query = &q
	if run("query").Total != 102 {
		t.Fatal("OR filter failed")
	}
	q.Filters[0].Value = "0"
	if _, err := Knowledge(req, "test"); err == nil {
		t.Fatal("invalid numeric filter accepted")
	}
}

func TestPropertyHistoryPinnedPaging(t *testing.T) {
	f := setupFileOperationTest(t)
	Conf.Sync = conf.NewSync()
	req := KnowledgeRequest{Notebook: f.box.ID, Object: f.sourceID, Revision: "initial", Action: "define", Field: KnowledgeField{Name: "Hours", Type: "number"}}
	call := func() *KnowledgeResult {
		t.Helper()
		r, err := Knowledge(req, "http")
		if err != nil {
			t.Fatal(err)
		}
		req.Revision = r.Revision
		return r
	}
	req.Field = call().Fields[0]
	req.Action = "set"
	for _, n := range []float64{0, 1, 1, 2} {
		req.Value = n
		call()
	}
	req.Action, req.PageSize = "provenance", 2
	first := call()
	if first.Total != 3 || first.NextPage != 2 || first.Provenance[0].After.Value != float64(2) {
		t.Fatal("wrong first page", first)
	}
	req.Action, req.Value = "set", float64(4)
	call()
	req.Action, req.At, req.Page = "provenance", first.Revision, first.NextPage
	last := call()
	if last.Total != 3 || last.NextPage != 0 || len(last.Provenance) != 1 || last.Provenance[0].Before.Value != nil || last.Provenance[0].After.Value != float64(0) {
		t.Fatal("page drift or zero lost", last)
	}
}

func TestKnowledgeComputedHistory(t *testing.T) {
	f := setupFileOperationTest(t)
	Conf.Sync = conf.NewSync()
	req := KnowledgeRequest{Notebook: f.box.ID, Object: f.sourceID, Revision: "initial"}
	run := func(action string, field KnowledgeField) *KnowledgeResult {
		t.Helper()
		req.Action, req.Field = action, field
		data, err := Knowledge(req, "test")
		if err != nil {
			t.Fatalf("%s: %v", action, err)
		}
		req.Revision = data.Revision
		return data
	}
	input := run("define", KnowledgeField{Name: "Cost", Type: "number"}).Fields[0]
	ratio := KnowledgeField{Name: "Rate", Type: "number", Formula: `10 / coalesce(field("` + input.ID + `"), 2)`}
	preview := run("preview_formula", ratio)
	if preview.Objects[0].Properties[preview.PreviewID] != float64(5) || len(run("get", input).Fields) != 1 {
		t.Fatal("preview modified live fields")
	}
	ratio = run("define", ratio).Fields[1]
	old := req.Revision
	derived := KnowledgeField{Name: "Total", Type: "number", Formula: `round(field("` + ratio.ID + `") * 3)`}
	derived = run("define", derived).Fields[2]
	req.Value = float64(0)
	if got := run("set", input).Objects[0]; got.Errors[derived.ID] != "division by zero" {
		t.Fatal(got)
	}
	input.Name = "Amount"
	run("define", input)
	req.Value = float64(3)
	if got := run("set", input).Objects[0]; got.Properties[derived.ID] != float64(10) {
		t.Fatal(got)
	}
	trail := run("provenance", derived).Provenance
	if len(trail) != 3 || trail[0].After.Value != float64(10) || trail[0].Before.Error != "division by zero" || trail[1].Before.Value != float64(15) || trail[1].Field != input.ID {
		t.Fatalf("unexpected formula history: %+v", trail)
	}
	req.Explain = true
	steps := run("provenance", derived).Calculation
	if len(steps) != 3 || steps[0].State.Value != float64(10) || steps[0].Inputs[0] != ratio.ID || steps[1].Inputs[0] != input.ID || steps[2].Name != "Amount" || steps[2].State.Value != float64(3) {
		t.Fatalf("wrong calculation: %+v", steps)
	}
	tip := req.Revision
	req.At = trail[1].Revision
	steps = run("provenance", derived).Calculation
	if len(steps) != 3 || steps[0].State.Error != "division by zero" || steps[2].Name != "Cost" || steps[2].State.Value != float64(0) {
		t.Fatalf("lost historical formula error: %+v", steps)
	}
	req.At, req.Revision, req.Explain = "", tip, false
	var choice KnowledgeField
	for _, field := range run("define", KnowledgeField{Name: "Branch", Type: "number", Formula: `choose(true, field("` + input.ID + `"), field("` + derived.ID + `"))`}).Fields {
		if field.Name == "Branch" {
			choice = field
		}
	}
	req.Explain = true
	steps = run("provenance", choice).Calculation
	if len(steps) != 2 || steps[1].Field != input.ID {
		t.Fatal("reported unused formula branch", steps)
	}
	req.Explain = false
	for _, expr := range []string{`field("` + derived.ID + `")`, `abs("x")`, `os.Getenv("HOME")`, `field("bad")`, `1 + false`, `func(){}()`} {
		req.Field = ratio
		req.Field.Formula = expr
		req.Action = "define"
		if _, err := Knowledge(req, "test"); err == nil {
			t.Fatal("accepted", expr)
		}
	}
	req.Action, req.Field = "set", ratio
	if _, err := Knowledge(req, "test"); err == nil {
		t.Fatal("accepted computed override")
	}
	req.At = old
	if got := run("get", input).Objects[0]; got.Properties[ratio.ID] != float64(5) {
		t.Fatal(got)
	}
}

func TestKnowledgeTypeTemplates(t *testing.T) {
	f := setupFileOperationTest(t)
	Conf.Sync = conf.NewSync()
	req := KnowledgeRequest{Notebook: f.box.ID, Object: f.sourceID, Revision: "initial"}
	run := func(action string) *KnowledgeResult {
		t.Helper()
		req.Action = action
		data, err := Knowledge(req, "test")
		if err != nil {
			t.Fatalf("%s: %v", action, err)
		}
		req.Revision = data.Revision
		return data
	}
	req.Field = KnowledgeField{Name: "Reviewed", Type: "boolean"}
	field := run("define").Fields[0]
	req.Schema = &KnowledgeSchema{Name: "Note", Layout: "grid", Role: "research", Fields: []KnowledgeSlot{{field.ID, false}}}
	base := run("schema").Schemas[0]
	req.Schema = &KnowledgeSchema{Name: "Source", Parent: base.ID, Fields: []KnowledgeSlot{{field.ID, true}}}
	child := run("schema").Schemas[1]
	req.TypeID = child.ID
	preview := run("preview_type").Objects[0]
	if preview.Role != "research" || preview.Layout != "grid" || len(preview.FieldOrder) != 1 || preview.Properties[field.ID] != true {
		t.Fatal(preview)
	}
	if run("get").Objects[0].TypeID != "" {
		t.Fatal("preview wrote assignment")
	}
	at := run("assign").Revision
	req.TypeID = base.ID
	if run("query").Total != 1 {
		t.Fatal("parent filter missed subtype")
	}
	req.Field = field
	req.Value = false
	run("set")
	req.Schema = &KnowledgeSchema{ID: base.ID, Name: "Note", Parent: child.ID}
	req.Action = "schema"
	if _, err := Knowledge(req, "test"); err == nil {
		t.Fatal("accepted cycle")
	}
	req.Schema = &KnowledgeSchema{ID: child.ID, Name: "Source", Parent: base.ID}
	if run("schema").Objects[0].Origins[field.ID] != f.sourceID {
		t.Fatal("template replaced explicit false")
	}
	if run("clear").Objects[0].Origins[field.ID] != base.ID {
		t.Fatal("parent default missing")
	}
	req.At = at
	if run("get").Objects[0].Properties[field.ID] != true {
		t.Fatal("history used latest template")
	}
}

func TestKnowledgeMetadataLifecycle(t *testing.T) {
	f := setupFileOperationTest(t)
	Conf.Editor = conf.NewEditor()
	Conf.Sync = conf.NewSync()
	path := filepath.Join(util.DataDir, f.box.ID, f.sourcePath)
	before, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	req := KnowledgeRequest{Notebook: f.box.ID}
	run := func(action string) *KnowledgeResult {
		t.Helper()
		req.Action = action
		data, err := Knowledge(req, "test")
		if err != nil {
			t.Fatalf("%s: %v", action, err)
		}
		req.Revision = data.Revision
		return data
	}
	run("get")
	req.Field = KnowledgeField{Name: "Estimate", Type: "number", Inherit: true}
	req.Field = run("define").Fields[0]
	req.Value = float64(5)
	run("set")
	req.Object = f.sourceID
	req.Value = float64(0)
	stale := req
	run("set")
	stale.Action = "set"
	if _, err = Knowledge(stale, "test"); err == nil {
		t.Fatal("stale write accepted")
	}
	req.Object = f.childID
	child := run("get").Objects[0]
	if child.Properties[req.Field.ID] != float64(0) || child.Origins[req.Field.ID] != f.sourceID {
		t.Fatalf("lost inherited zero: %+v", child)
	}
	req.Value = "5"
	req.Action = "set"
	if _, err = Knowledge(req, "test"); err == nil {
		t.Fatal("wrong field type accepted")
	}
	req.Value = float64(3)
	run("set")
	version := req.Revision
	req.Kind = "block"
	if r := run("query"); r.Total != 1 || r.Objects[0].ID != f.childID {
		t.Fatal("typed query missed block")
	}
	req.Operation = "clear"
	proposed := run("preview_change")
	if len(proposed.Impact.Values) != 1 || proposed.Impact.Values[0].After != (PropertyState{Value: float64(0), Origin: f.sourceID}) {
		t.Fatal("clear did not expose inherited zero", proposed.Impact)
	}
	req.Plan = proposed.Plan
	run("apply_change")
	req.Operation, req.Plan = "", ""
	current := req.Revision
	req.At = version
	if run("get").Objects[0].Properties[req.Field.ID] != float64(3) {
		t.Fatal("incorrect historical value")
	}
	req.At, req.Revision = "", current
	req.Field = KnowledgeField{Name: "Supports", Type: "relation"}
	defined := run("define")
	req.Field = defined.Fields[1]
	req.Target = ast.NewNodeID()
	req.Action = "link"
	if _, err = Knowledge(req, "test"); err == nil {
		t.Fatal("missing endpoint accepted")
	}
	req.Target = f.sourceID
	req.Operation = "link"
	proposed = run("preview_change")
	if proposed.Impact.Target != f.sourceID || len(run("get").Objects[0].Links) != 0 {
		t.Fatal("relationship preview altered links")
	}
	req.Plan = proposed.Plan
	link := run("apply_change").Objects[0].Links[0]
	req.Operation, req.Plan = "", ""
	relation := req.Field
	req.Object = f.sourceID
	if links := run("get").Objects[0].Links; len(links) != 1 || links[0].From != f.childID || links[0].ID != link.ID {
		t.Fatal("missing incoming link")
	}
	req.Object = link.ID
	req.Field = defined.Fields[0]
	req.Value = float64(42)
	annotated := run("set")
	req.Query = &KnowledgeQuery{Kind: "relationship", Relation: relation.ID, From: f.childID, To: f.sourceID, Measure: req.Field.ID}
	if result := run("query"); result.Total != 1 || result.Summary.Sum != 42 || result.Objects[0].Relationship.To != f.sourceID {
		t.Fatal("relationship filter or summary failed")
	}
	req.Query = nil
	req.Field = relation
	req.Value = nil
	req.Object = f.childID
	run("unlink")
	if run("history").History[0].Action != "unlink" {
		t.Fatal("relationship history missing")
	}
	second := run("link").Objects[0].Links[0]
	if second.ID == link.ID {
		t.Fatal("recreated relationship inherited previous identity")
	}
	req.Object = second.ID
	if run("get").Objects[0].Properties[defined.Fields[0].ID] == float64(42) {
		t.Fatal("old annotation resurrected")
	}
	req.Object = link.ID
	if _, err = Knowledge(req, "test"); err == nil {
		t.Fatal("removed relationship still active")
	}
	req.At = annotated.Revision
	if run("history").Objects[0].Properties[defined.Fields[0].ID] != float64(42) {
		t.Fatal("annotation lost on unlink")
	}
	after, err := os.ReadFile(path)
	if err != nil || !bytes.Equal(before, after) {
		t.Fatal("metadata edited document bytes")
	}
}
