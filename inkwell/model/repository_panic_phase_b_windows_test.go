package model

import (
	"bytes"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"testing"

	"github.com/icha-senpai/note/inkwell/conf"
	"github.com/icha-senpai/note/inkwell/sql"
	"github.com/icha-senpai/note/inkwell/util"
	"github.com/icha-senpai/note/third_party/forks/dejavu"
	"github.com/icha-senpai/note/third_party/forks/eventbus"
)

func TestPhaseBRestorePanicRetiresEpoch(t *testing.T) {
	if os.Getenv("SCRIBLI_PHASE_B_PANIC_CHILD") != "1" {
		command := exec.Command(os.Args[0], "-test.run=^TestPhaseBRestorePanicRetiresEpoch$", "-test.v")
		command.Env = append(os.Environ(), "SCRIBLI_PHASE_B_PANIC_CHILD=1")
		output, err := command.CombinedOutput()
		if err != nil {
			t.Fatalf("isolated panic fixture: %v\n%s", err, output)
		}
		t.Log(string(output))
		return
	}
	setupFileOperationTest(t)
	root := t.TempDir()
	util.WorkspaceDir = root
	util.RepoDir = filepath.Join(root, "repo")
	util.HistoryDir = filepath.Join(root, "history")
	util.TempDir = filepath.Join(root, "temp")
	util.ConfDir = filepath.Join(root, "conf")
	util.DBPath = filepath.Join(root, "main.db")
	util.HistoryDBPath = filepath.Join(root, "history.db")
	util.AssetContentDBPath = filepath.Join(root, "assets.db")
	util.QueueDir = filepath.Join(root, "queue")
	for _, dir := range []string{util.TempDir, util.ConfDir, filepath.Join(util.DataDir, "assets")} {
		if err := os.MkdirAll(dir, 0755); err != nil {
			t.Fatal(err)
		}
	}
	Conf.Repo = conf.NewRepo()
	Conf.Repo.Key = bytes.Repeat([]byte{8}, 32)
	Conf.Editor = conf.NewEditor()
	Conf.System = &conf.System{ID: "isolated", Name: "test", OS: "windows"}
	Conf.Sync = conf.NewSync()
	sql.InitDatabase(true)
	sql.InitHistoryDatabase(false)
	sql.InitAssetContentDatabase(false)
	defer sql.CloseDatabase()
	paths := []string{filepath.Join(util.DataDir, "assets", "a.txt"), filepath.Join(util.DataDir, "assets", "b.txt")}
	for _, p := range paths {
		if err := os.WriteFile(p, []byte("snapshot"), 0644); err != nil {
			t.Fatal(err)
		}
	}
	repo, err := newLocalRepository()
	if err != nil {
		t.Fatal(err)
	}
	snapshot, err := repo.IndexWithOptions("target", true, map[string]any{eventbus.CtxPushMsg: eventbus.CtxPushMsgToNone}, dejavu.IndexOptions{FullCheck: true})
	if err != nil {
		t.Fatal(err)
	}
	files, err := repo.GetFiles(snapshot)
	if err != nil {
		t.Fatal(err)
	}
	var assetID string
	for _, file := range files {
		if file.Path == "/assets/a.txt" {
			assetID = file.ID
		}
	}
	if assetID == "" {
		t.Fatal("snapshot missing asset")
	}
	for _, p := range paths {
		if err = os.WriteFile(p, []byte("working"), 0644); err != nil {
			t.Fatal(err)
		}
		dejavu.MarkFileChanged(p)
	}
	oldEpoch := util.WorkspaceEpoch()
	preflightPanic := &struct{ name string }{"preflight"}
	filePanic := &struct{ name string }{"file"}
	afterPanic := &struct{ name string }{"after"}
	panicBefore, panicIndex, panicAfter := false, false, false
	observedEpoch := ""
	if err = eventbus.Subscribe(eventbus.EvtCheckoutBeforeWalkData, func(_ map[string]any, _ string) {
		if panicBefore {
			panic(preflightPanic)
		}
	}); err != nil {
		t.Fatal(err)
	}
	if err = eventbus.Subscribe(eventbus.EvtIndexBeforeWalkData, func(_ map[string]any, _ string) {
		if panicIndex {
			panic(filePanic)
		}
	}); err != nil {
		t.Fatal(err)
	}
	if err = eventbus.Subscribe(eventbus.EvtCheckoutUpsertFile, func(_ map[string]any, count, _ int) {
		if panicAfter && count == 1 {
			observedEpoch = util.WorkspaceEpoch()
			panic(afterPanic)
		}
	}); err != nil {
		t.Fatal(err)
	}
	runAndRecover := func(fn func() error) (caught any) {
		defer func() { caught = recover() }()
		if err := fn(); err != nil {
			t.Fatalf("unexpected returned error: %v", err)
		}
		return
	}
	panicBefore = true
	if caught := runAndRecover(func() error { return CheckoutRepoDirectAtEpoch(snapshot.ID, oldEpoch) }); caught != preflightPanic {
		t.Fatalf("preflight panic changed: %#v", caught)
	}
	panicBefore = false
	state := util.GetWorkspaceRestoreState()
	if state.Reload || state.Failed || state.WorkspaceEpoch != oldEpoch || state.BackupID == "" {
		t.Fatalf("preflight panic changed state: %+v", state)
	}
	panicIndex = true
	if caught := runAndRecover(func() error { return RollbackRepoSnapshotFileAtEpoch(assetID, oldEpoch) }); caught != filePanic {
		t.Fatalf("file preflight panic changed: %#v", caught)
	}
	panicIndex = false
	state = util.GetWorkspaceRestoreState()
	if state.Reload || state.Failed || state.WorkspaceEpoch != oldEpoch {
		t.Fatalf("file preflight panic changed state: %+v", state)
	}
	panicAfter = true
	if caught := runAndRecover(func() error { return CheckoutRepoDirectAtEpoch(snapshot.ID, oldEpoch) }); caught != afterPanic {
		t.Fatalf("apply panic changed: %#v", caught)
	}
	state = util.GetWorkspaceRestoreState()
	if observedEpoch == "" || observedEpoch == oldEpoch || state.WorkspaceEpoch != observedEpoch || !state.Failed || !state.Reload || state.BackupID == "" {
		t.Fatalf("panic did not retire epoch and signal failure: observed=%q state=%+v", observedEpoch, state)
	}
	restored := 0
	for _, p := range paths {
		data, readErr := os.ReadFile(p)
		if readErr != nil {
			t.Fatal(readErr)
		}
		if string(data) == "snapshot" {
			restored++
		} else if string(data) != "working" {
			t.Fatalf("unexpected asset bytes %q", data)
		}
	}
	if restored != 1 {
		t.Fatalf("expected one real rename before panic, got %d", restored)
	}
	backup, err := repo.GetIndex(state.BackupID)
	if err != nil {
		t.Fatalf("backup inaccessible: %v", err)
	}
	backupFiles, err := repo.GetFiles(backup)
	if err != nil {
		t.Fatal(err)
	}
	found := 0
	for _, file := range backupFiles {
		if file.Path == "/assets/a.txt" || file.Path == "/assets/b.txt" {
			data, openErr := repo.OpenFile(file)
			if openErr != nil || string(data) != "working" {
				t.Fatalf("backup asset %s: %q %v", file.Path, data, openErr)
			}
			found++
		}
	}
	if found != 2 {
		t.Fatalf("backup contains %d working assets", found)
	}
	if release, writeErr := util.TryWorkspaceWriteAtEpoch(oldEpoch); !errors.Is(writeErr, util.ErrWorkspaceEpochChanged) {
		if release != nil {
			release()
		}
		t.Fatalf("stale epoch admitted: %v", writeErr)
	}
	release, err := util.TryWorkspaceWriteAtEpoch(state.WorkspaceEpoch)
	if err != nil {
		t.Fatalf("current epoch denied after panic: %v", err)
	}
	release()
}

func TestPhaseBAuditWriteFailureRetainsMarker(t *testing.T) {
	oldData, oldTemp := util.DataDir, util.TempDir
	t.Cleanup(func() { util.DataDir, util.TempDir = oldData, oldTemp })
	root := t.TempDir()
	util.DataDir = filepath.Join(root, "data")
	util.TempDir = filepath.Join(root, "temp")
	session := filepath.Join(util.DataDir, "storage", "ai", "agent", "sessions", "test", "session.json")
	marker := filepath.Join(util.TempDir, "ai", "agent", "agentRollback_test.json")
	for _, dir := range []string{filepath.Dir(session), filepath.Dir(marker)} {
		if err := os.MkdirAll(dir, 0755); err != nil {
			t.Fatal(err)
		}
	}
	initial := []byte(`{"entries":[]}`)
	if err := os.WriteFile(session, initial, 0644); err != nil {
		t.Fatal(err)
	}
	markerData := []byte(`{"sessionID":"test","snapshotID":"snapshot"}`)
	if err := os.WriteFile(marker, markerData, 0644); err != nil {
		t.Fatal(err)
	}
	marks, writes := 0, 0
	appendAgentRollbackEntriesWithWriter(func() { marks++ }, func(path string, data []byte) error {
		writes++
		if path != session || len(data) == 0 {
			t.Fatal("unexpected audit write")
		}
		return errors.New("injected write failure")
	})
	gotMarker, markerErr := os.ReadFile(marker)
	gotSession, sessionErr := os.ReadFile(session)
	if markerErr != nil || !bytes.Equal(gotMarker, markerData) || sessionErr != nil || !bytes.Equal(gotSession, initial) || marks != 0 || writes != 1 {
		t.Fatalf("failed audit changed state: marker=%v session=%v marks=%d writes=%d", markerErr, sessionErr, marks, writes)
	}
	appendAgentRollbackEntries(func() { marks++ })
	appendAgentRollbackEntries(func() { marks++ })
	data, err := os.ReadFile(session)
	var result struct {
		Entries []struct {
			Type       string `json:"type"`
			SnapshotID string `json:"snapshotID"`
		} `json:"entries"`
	}
	if err != nil || json.Unmarshal(data, &result) != nil || len(result.Entries) != 1 ||
		result.Entries[0].Type != "rollback" || result.Entries[0].SnapshotID != "snapshot" || marks != 1 {
		t.Fatalf("successful audit not recorded exactly once: %s marks=%d err=%v", data, marks, err)
	}
	if _, err = os.Stat(marker); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("successful audit marker retained: %v", err)
	}
}
