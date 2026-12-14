package model

import (
	"bytes"
	"os"
	"path/filepath"
	"testing"

	"github.com/icha-senpai/note/inkwell/conf"
	"github.com/icha-senpai/note/inkwell/util"
	"github.com/icha-senpai/note/third_party/forks/dejavu"
	"github.com/icha-senpai/note/third_party/forks/dejavu/cloud"
	"github.com/icha-senpai/note/third_party/forks/eventbus"
	"github.com/icha-senpai/note/third_party/forks/lute/ast"
)

func TestBranchCheckpointLocalFolderSync(t *testing.T) {
	f := setupFileOperationTest(t)
	Conf.Repo, Conf.Sync = conf.NewRepo(), conf.NewSync()
	Conf.Repo.Key = bytes.Repeat([]byte{5}, 32)
	req := BranchRequest{Notebook: f.box.ID, Document: f.sourceID}
	branch := &documentBranch{ID: ast.NewNodeID(), Name: "Device A draft", Revision: "one"}
	id, err := req.publishCheckpoint(branch)
	if err != nil {
		t.Fatal(err)
	}
	remote := t.TempDir()
	device := func(name, data string) *dejavu.Repo {
		root := t.TempDir()
		if err := os.MkdirAll(data, 0700); err != nil {
			t.Fatal(err)
		}
		local := cloud.NewLocal(&cloud.BaseCloud{Conf: &cloud.Conf{Dir: "main", Local: &cloud.ConfLocal{Endpoint: remote}}})
		r, err := dejavu.NewRepo(data, filepath.Join(root, "repo"), filepath.Join(root, "history"), filepath.Join(root, "temp"), name, name, "windows", Conf.Repo.Key, nil, local)
		if err != nil {
			t.Fatal(err)
		}
		return r
	}
	ctx := map[string]any{eventbus.CtxPushMsg: eventbus.CtxPushMsgToNone}
	a, b := device("a", util.DataDir), device("b", t.TempDir())
	// A freshly initialized device already has a notebook configuration.
	for _, device := range []*dejavu.Repo{a, b} {
		if err = os.WriteFile(filepath.Join(device.DataPath, "initial.txt"), []byte("shared"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	if _, err = a.Index("branch checkpoint", true, ctx); err != nil {
		t.Fatal(err)
	}
	upload, err := a.PreviewSync(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = a.SyncUploadChecked(ctx, upload); err != nil {
		t.Fatal(err)
	}
	if _, err = b.Index("initial", true, ctx); err != nil {
		t.Fatal(err)
	}
	download, err := b.PreviewSync(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err = b.SyncDownloadChecked(ctx, download); err != nil {
		t.Fatal(err)
	}
	old := util.DataDir
	util.DataDir = b.DataPath
	defer func() { util.DataDir = old }()
	req.Checkpoint = id
	copy, err := req.recoverCheckpoint()
	if err != nil || copy.ID == branch.ID || copy.Name != branch.Name {
		t.Fatalf("second device: %+v, %v", copy, err)
	}
}

func TestBranchCheckpointSnapshotRecovery(t *testing.T) {
	f := setupFileOperationTest(t)
	ws, hist, repo, tmp, cfg := util.WorkspaceDir, util.HistoryDir, util.RepoDir, util.TempDir, util.ConfDir
	t.Cleanup(func() {
		util.WorkspaceDir, util.HistoryDir, util.RepoDir, util.TempDir, util.ConfDir = ws, hist, repo, tmp, cfg
	})
	root := filepath.Dir(util.DataDir)
	util.WorkspaceDir, util.HistoryDir, util.RepoDir, util.TempDir, util.ConfDir = root, filepath.Join(root, "history"), filepath.Join(root, "repo"), filepath.Join(root, "temp"), filepath.Join(root, "conf")
	Conf.Editor, Conf.Repo, Conf.Sync = conf.NewEditor(), conf.NewRepo(), conf.NewSync()
	Conf.System = &conf.System{ID: "isolated", Name: "test", OS: "windows"}
	Conf.Repo.Key = bytes.Repeat([]byte{4}, 32)
	req := BranchRequest{Notebook: f.box.ID, Document: f.sourceID, Name: "Private original"}
	run := func(action string) *BranchResult {
		t.Helper()
		b, err := DocumentBranches(action, req)
		if err != nil {
			t.Fatalf("%s: %v", action, err)
		}
		return b
	}
	original := run("create")
	req.Branch, req.Revision = original.Branch, original.Revision
	proposed := "Private alternative"
	req.Edits = []BranchEdit{{ID: f.childID, Text: &proposed}}
	req.Revision = run("save").Revision
	req.Selected = []string{f.childID}
	req.Revision = run("request").Revision
	id := run("checkpoint").Checkpoint
	if items := run("checkpoints").Checkpoints; len(items) != 1 || items[0].ID != id || items[0].Name != req.Name {
		t.Fatalf("checkpoint list: %+v", items)
	}
	path, err := req.checkpointPath(id)
	if err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(path)
	if err != nil || bytes.Contains(data, []byte("Private")) {
		t.Fatal("checkpoint not protected")
	}
	other := req
	other.Document = f.childID
	if _, err = other.checkpointCrypt(id, data, false); err == nil {
		t.Fatal("wrong context accepted")
	}
	snapshot, err := IndexRepo("Branch checkpoint")
	if err != nil {
		t.Fatal(err)
	}
	data[len(data)-1] ^= 1
	if err = os.WriteFile(path, data, 0600); err != nil {
		t.Fatal(err)
	}
	req.Checkpoint, req.Name = id, "Recovered"
	if _, err = DocumentBranches("recover", req); err == nil {
		t.Fatal("accepted damaged checkpoint")
	}
	req.Snapshot = snapshot
	recovered := run("recover")
	if recovered.Branch == req.Branch || recovered.Revision == req.Revision || len(recovered.Requested) != 0 || recovered.Blocks[0].Proposed != proposed || recovered.Blocks[0].State != "pending" {
		t.Fatalf("recovery: %+v", recovered)
	}
	if current := run("get"); current.Revision != req.Revision || len(current.Requested) != 1 {
		t.Fatal("recovery altered original branch")
	}
}
