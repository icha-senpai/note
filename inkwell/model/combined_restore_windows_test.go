// SPDX-License-Identifier: AGPL-3.0-or-later

package model

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"testing"

	"github.com/icha-senpai/note/inkwell/av"
	"github.com/icha-senpai/note/inkwell/sql"
	"github.com/icha-senpai/note/inkwell/util"
	"github.com/icha-senpai/note/third_party/forks/dejavu"
	"github.com/icha-senpai/note/third_party/forks/lute/ast"
)

func TestCombinedPrivateCheckout(t *testing.T) {
	if os.Getenv("SCRIBLI_COMBINED_CHILD") != "1" {
		cmd := exec.Command(os.Args[0], "-test.run=^TestCombinedPrivateCheckout$", "-test.v")
		cmd.Env = append(os.Environ(), "SCRIBLI_COMBINED_CHILD=1")
		if output, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("isolated checkout: %v\n%s", err, output)
		}
		return
	}
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	f := setupPrivateSnapshot(t)
	root, box := util.WorkspaceDir, f.box.ID
	util.DBPath = filepath.Join(root, "main.db")
	util.HistoryDBPath = filepath.Join(root, "history.db")
	util.AssetContentDBPath = filepath.Join(root, "assets.db")
	util.QueueDir = filepath.Join(root, "queue")
	for _, dir := range []string{util.TempDir, util.ConfDir} {
		must(os.MkdirAll(dir, 0700))
	}
	sql.InitDatabase(true)
	sql.InitHistoryDatabase(false)
	sql.InitAssetContentDatabase(false)
	defer sql.CloseDatabase()
	key := bytes.Repeat([]byte{6}, 32)
	read := func(path string) []byte {
		t.Helper()
		data, err := os.ReadFile(path)
		must(err)
		return data
	}
	sealed := func(path string, data []byte) bool {
		if filepath.Ext(path) != ".dashboard" {
			return util.IsCiphertext(data)
		}
		if len(data) < 4 {
			return false
		}
		end := 4 + int(binary.BigEndian.Uint32(data))
		return end < len(data) && util.IsCiphertext(data[4:end]) && util.IsCiphertext(data[end:])
	}
	write := func(path string, data []byte) {
		t.Helper()
		if !sealed(path, data) {
			t.Fatal("unencrypted private fixture", path)
		}
		must(os.WriteFile(path, data, 0600))
		dejavu.MarkFileChanged(path)
	}
	for _, name := range []string{f.sourcePath, f.targetPath} {
		path := filepath.Join(util.DataDir, box, name)
		data, err := EncryptFile(box, name, key, read(path))
		must(err)
		write(path, data)
	}
	storage := filepath.Join(util.DataDir, box, "storage")
	id, board := ast.NewNodeID(), ast.NewNodeID()
	db := av.AttributeView{ID: id, Spec: av.CurrentSpec, Name: "Private original", KeyValues: []*av.KeyValues{{Key: &av.Key{ID: ast.NewNodeID(), Type: av.KeyTypeBlock}}}}
	dbPath := filepath.Join(storage, "av", id+".json")
	must(os.MkdirAll(filepath.Dir(dbPath), 0700))
	saveDB := func() string {
		raw, err := json.Marshal(db)
		must(err)
		sealed, err := av.EncryptAVData(box, id, raw)
		must(err)
		write(dbPath, sealed)
		return resourceHash(raw)
	}
	revision := saveDB()
	cp, err := saveDatabaseCheckpoint(box, id, "Private baseline", revision)
	must(err)
	scope := CanvasStorage(box)
	original := []byte(`{"nodes":[],"edges":[],"title":"Private original"}`)
	must(scope.Write(board, original, true))
	boardPath, err := scope.Path(board)
	must(err)
	journal := filepath.Join(storage, "knowledge.json")
	grant, err := connectorControl(KnowledgeRequest{Notebook: box, Action: "openai_grant_full"}, KnowledgeAccess{MCP: "manage"})
	must(err)
	if _, ok := OpenAIConnection(grant.ConnectorToken); !ok {
		t.Fatal("grant not active")
	}
	desk := &knowledgeState{revision: "baseline", workspace: NotebookWorkspace{Widgets: []DashboardWidget{{ID: ast.NewNodeID(), Object: f.sourceID, Name: "Private status"}}}, captures: map[string]*NotebookCapture{f.sourceID: {Text: "Private original"}}}
	q := KnowledgeRequest{Notebook: box, Action: "preview_dashboard", CheckpointName: "Private dashboard"}
	preview, err := desk.dashboardCopy(q, "http")
	must(err)
	q.Action, q.Plan = "save_dashboard", preview.Plan
	saved, err := desk.dashboardCopy(q, "http")
	must(err)
	dashDir := filepath.Join(storage, "dashboard-checkpoints")
	dashPath := filepath.Join(dashDir, saved.DashboardCopy.ID+".dashboard")
	req := BranchRequest{Notebook: box, Document: f.sourceID}
	draft := &documentBranch{ID: ast.NewNodeID(), Revision: "first", Name: "Private draft", Blocks: []branchBlock{{ID: f.childID, Proposed: "Private original"}}}
	req.Checkpoint, err = req.publishCheckpoint(draft)
	must(err)
	branchPath, err := req.checkpointPath(req.Checkpoint)
	must(err)
	layout, err := Knowledge(KnowledgeRequest{Notebook: box, Action: "editor_layout", Object: box}, "local-ui")
	must(err)
	setFont := func(rev, font string) string {
		change := KnowledgeRequest{Action: "save_editor_layout", Notebook: box, Revision: rev, EditorLayout: &EditorLayout{Font: font}}
		result, e := Knowledge(change, "local-ui")
		must(e)
		return result.Revision
	}
	first := setFont(layout.Revision, "serif")
	expected := map[string][]byte{}
	for _, p := range []string{dbPath, boardPath, journal, dashPath, branchPath} {
		expected[p] = read(p)
		if !sealed(p, expected[p]) || bytes.Contains(expected[p], []byte("Private")) {
			t.Fatal("unsealed", p)
		}
	}
	snapshot, err := IndexRepo("Combined private resources")
	must(err)
	db.Name = "Private subsequent edit"
	saveDB()
	setFont(first, "sans")
	must(scope.Write(board, []byte(`{"nodes":[],"edges":[],"title":"Later"}`), false))
	dejavu.MarkFileChanged(boardPath)
	dejavu.MarkFileChanged(journal)
	for _, p := range []string{dashPath, branchPath} {
		damaged := bytes.Clone(expected[p])
		damaged[len(damaged)-1] ^= 1
		write(p, damaged)
	}
	plan, err := retireCheckpoint(box, id, cp.ID, "http", "", false)
	must(err)
	epoch := util.WorkspaceEpoch()
	must(CheckoutRepoDirectAtEpoch(snapshot, epoch))
	if util.WorkspaceEpoch() == epoch || util.GetWorkspaceRestoreState().BackupID == "" {
		t.Fatal("missing recovery generation")
	}
	if _, ok := OpenAIConnection(grant.ConnectorToken); ok {
		t.Fatal("stale consent")
	}
	if err = CheckoutRepoDirectAtEpoch(snapshot, epoch); !errors.Is(err, util.ErrWorkspaceEpochChanged) {
		t.Fatal("accepted stale checkout", err)
	}
	for p, want := range expected {
		if !bytes.Equal(read(p), want) {
			t.Fatal("wrong restored generation", p)
		}
	}
	ClearDEK(box)
	if _, err = scope.Read(board); err == nil {
		t.Fatal("locked canvas")
	}
	if _, err = req.recoverCheckpoint(); err == nil {
		t.Fatal("locked draft")
	}
	if _, _, err = readDashboardCopy(box, dashDir, saved.DashboardCopy.ID, true); err == nil {
		t.Fatal("locked dashboard")
	}
	if _, err = readKnowledge(journal, box); err == nil {
		t.Fatal("locked journal")
	}
	if _, err = av.ReadAttributeViewDataInBox(id, box); err == nil {
		t.Fatal("locked database")
	}
	setDEKForTest(box, key)
	if _, err = desk.dashboardCopy(q, "http"); err == nil {
		t.Fatal("accepted pre-restore dashboard approval")
	}
	if _, err = retireCheckpoint(box, id, cp.ID, "http", plan.Plan, true); err == nil {
		t.Fatal("accepted pre-restore removal plan")
	}
	raw, err := av.ReadAttributeViewDataInBox(id, box)
	must(err)
	if resourceHash(raw) != revision {
		t.Fatal("wrong database")
	}
	data, err := scope.Read(board)
	must(err)
	if !bytes.Equal(data, original) {
		t.Fatal("wrong board")
	}
	_, image, err := readDashboardCopy(box, dashDir, saved.DashboardCopy.ID, true)
	must(err)
	if image.Widgets[0].Excerpt != "Private original" {
		t.Fatal("wrong frozen dashboard")
	}
	recovered, err := req.recoverCheckpoint()
	must(err)
	if recovered.Blocks[0].ID != f.childID || recovered.Blocks[0].Proposed != "Private original" {
		t.Fatal("wrong branch")
	}
	j, err := readKnowledge(journal, box)
	must(err)
	state, err := j.replay("")
	must(err)
	if state.revision != first {
		t.Fatal("wrong journal")
	}
}
