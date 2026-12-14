// Scribli - Refactor your thinking
// SPDX-License-Identifier: AGPL-3.0-or-later

package model

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"github.com/icha-senpai/note/kernel/av"
	"github.com/icha-senpai/note/kernel/conf"
	"github.com/icha-senpai/note/kernel/util"
	"github.com/icha-senpai/note/third_party/forks/dejavu"
	"github.com/icha-senpai/note/third_party/forks/dejavu/cloud"
	"github.com/icha-senpai/note/third_party/forks/eventbus"
	"github.com/icha-senpai/note/third_party/forks/lute/ast"
)

func TestPrivateDatabaseCheckpointLocalSnapshot(t *testing.T) {
	f := setupFileOperationTest(t)
	ws, hist, repo, tmp, cfg := util.WorkspaceDir, util.HistoryDir, util.RepoDir, util.TempDir, util.ConfDir
	t.Cleanup(func() {
		util.WorkspaceDir, util.HistoryDir, util.RepoDir, util.TempDir, util.ConfDir = ws, hist, repo, tmp, cfg
	})
	root := filepath.Dir(util.DataDir)
	util.WorkspaceDir, util.HistoryDir, util.RepoDir, util.TempDir, util.ConfDir = root, filepath.Join(root, "history"), filepath.Join(root, "repo"), filepath.Join(root, "temp"), filepath.Join(root, "conf")
	Conf.Editor, Conf.Repo, Conf.Sync = conf.NewEditor(), conf.NewRepo(), conf.NewSync()
	Conf.Sync.Provider = conf.ProviderDisabled
	Conf.System = &conf.System{ID: "isolated", Name: "test", OS: "windows"}
	Conf.Repo.Key = bytes.Repeat([]byte{4}, 32)
	box, id := f.box.ID, ast.NewNodeID()
	settings := f.box.GetConf()
	settings.Encrypted = true
	if err := f.box.SaveConf(settings); err != nil {
		t.Fatal(err)
	}
	setDEKForTest(box, bytes.Repeat([]byte{6}, 32))
	defer ClearDEK(box)
	db := av.AttributeView{ID: id, Spec: 5, KeyValues: []*av.KeyValues{{Key: &av.Key{ID: ast.NewNodeID(), Type: av.KeyTypeBlock}}}}
	raw, _ := json.Marshal(db)
	raw = append([]byte(`{"future":9007199254740993,`), raw[1:]...)
	cipher, err := av.EncryptAVData(box, id, raw)
	if err != nil {
		t.Fatal(err)
	}
	dir := filepath.Join(util.DataDir, box, "storage", "av")
	if err = os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(filepath.Join(dir, id+".json"), cipher, 0600); err != nil {
		t.Fatal(err)
	}
	cp, err := saveDatabaseCheckpoint(box, id, "Private baseline", resourceHash(raw))
	if err != nil {
		t.Fatal(err)
	}
	state := &knowledgeState{revision: "baseline", workspace: NotebookWorkspace{Widgets: []DashboardWidget{{ID: ast.NewNodeID(), Object: f.sourceID, Name: "Status"}}}, captures: map[string]*NotebookCapture{f.sourceID: {Text: "Private project status"}}}
	request := KnowledgeRequest{Action: "preview_dashboard", Notebook: box, CheckpointName: "First review"}
	review, err := state.dashboardCopy(request, "http")
	if err != nil {
		t.Fatal(err)
	}
	request.Action, request.Plan = "save_dashboard", review.Plan
	saved, err := state.dashboardCopy(request, "http")
	if err != nil {
		t.Fatal(err)
	}
	snapshot, err := IndexRepo("Retained database")
	if err != nil {
		t.Fatal(err)
	}
	local, err := newLocalRepository()
	if err != nil {
		t.Fatal(err)
	}
	index, err := local.GetIndex(snapshot)
	if err != nil {
		t.Fatal(err)
	}
	files, err := local.GetFiles(index)
	if err != nil {
		t.Fatal(err)
	}
	prefix := "/" + box + "/storage/database-checkpoints/" + id + "/"
	var metadata, payload bool
	for _, file := range files {
		if file.Path != prefix+cp.ID+".json" && file.Path != prefix+cp.Revision+".data" {
			continue
		}
		encrypted, e := local.OpenFile(file)
		if e != nil || !util.IsCiphertext(encrypted) {
			t.Fatal("snapshot lost notebook encryption", e)
		}
		data, e := knowledgeCrypt(box, encrypted, false)
		if e != nil {
			t.Fatal(e)
		}
		if file.Path == prefix+cp.ID+".json" {
			var restored DatabaseCheckpoint
			metadata = json.Unmarshal(data, &restored) == nil && restored.ID == cp.ID && restored.Name == cp.Name && restored.Revision == cp.Revision
		} else {
			payload = bytes.Equal(data, raw)
		}
	}
	if !metadata || !payload {
		t.Fatalf("incomplete local snapshot: descriptor=%v native bytes=%v", metadata, payload)
	}
	// Use an isolated folder provider and a second, empty repository.
	// Neither device is configured against a real workspace or network.
	remote := t.TempDir()
	provider := func() *cloud.Local {
		return cloud.NewLocal(&cloud.BaseCloud{Conf: &cloud.Conf{Dir: "main", Local: &cloud.ConfLocal{Endpoint: remote}}})
	}
	sender, err := newRepositoryWithCloud(provider())
	if err != nil {
		t.Fatal(err)
	}
	ctx := map[string]any{eventbus.CtxPushMsg: eventbus.CtxPushMsgToNone}
	upload, err := sender.PreviewSync(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = sender.SyncUploadChecked(ctx, upload); err != nil {
		t.Fatal(err)
	}
	second := t.TempDir()
	destination := filepath.Join(second, "data")
	if err = os.MkdirAll(destination, 0700); err != nil {
		t.Fatal(err)
	}
	receiver, err := dejavu.NewRepo(destination, filepath.Join(second, "repo"), filepath.Join(second, "history"), filepath.Join(second, "temp"), "receiver", "test", "windows", Conf.Repo.Key, nil, provider())
	if err != nil {
		t.Fatal(err)
	}
	// The initial index needs a shared file; seed only the encrypted
	// database, not the checkpoint being tested.
	seed := filepath.Join(destination, box, "storage", "av", id+".json")
	if err = os.MkdirAll(filepath.Dir(seed), 0700); err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(seed, cipher, 0600); err != nil {
		t.Fatal(err)
	}
	if _, err = receiver.Index("Initial device", true, ctx); err != nil {
		t.Fatal(err)
	}
	download, err := receiver.PreviewSync(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if download.Remote < 2 {
		t.Fatalf("unexpected receiver preview: %+v", download)
	}
	if _, _, err = receiver.SyncDownloadChecked(ctx, download); err != nil {
		t.Fatal(err)
	}
	receivedDir := filepath.Join(destination, box, "storage", "database-checkpoints", id)
	received, err := readCheckpoint(box, id, receivedDir, cp.ID+".json")
	if err != nil || received.Name != cp.Name || received.Revision != cp.Revision {
		t.Fatal("synced metadata unavailable", err)
	}
	recovered, err := checkpointData(box, receivedDir, received.Revision)
	if err != nil || !bytes.Equal(raw, recovered) {
		t.Fatal("sync changed native database bytes", err)
	}
	dashDir := filepath.Join(destination, box, "storage", "dashboard-checkpoints")
	_, image, err := readDashboardCopy(box, dashDir, saved.DashboardCopy.ID, true)
	if err != nil || len(image.Widgets) != 1 || image.Widgets[0].Excerpt != "Private project status" {
		t.Fatal("incomplete synced dashboard", err)
	}
}
