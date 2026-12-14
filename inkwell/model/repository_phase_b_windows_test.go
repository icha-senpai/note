package model

import (
	"bytes"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"testing"

	"github.com/icha-senpai/note/inkwell/conf"
	"github.com/icha-senpai/note/inkwell/filesys"
	"github.com/icha-senpai/note/inkwell/sql"
	"github.com/icha-senpai/note/inkwell/treenode"
	"github.com/icha-senpai/note/inkwell/util"
	"github.com/icha-senpai/note/third_party/forks/dejavu"
	"github.com/icha-senpai/note/third_party/forks/eventbus"
	"golang.org/x/sys/windows"
)

func TestPhaseBPublicCheckout(t *testing.T) {
	if os.Getenv("SCRIBLI_PHASE_B_RESTORE_CHILD") != "1" {
		cmd := exec.Command(os.Args[0], "-test.run=^TestPhaseBPublicCheckout$", "-test.v")
		cmd.Env = append(os.Environ(), "SCRIBLI_PHASE_B_RESTORE_CHILD=1")
		output, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatalf("isolated checkout: %v\n%s", err, output)
		}
		t.Log(string(output))
		return
	}
	fixture := setupFileOperationTest(t)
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
	for _, dir := range []string{util.TempDir, util.ConfDir} {
		if err := os.MkdirAll(dir, 0755); err != nil {
			t.Fatal(err)
		}
	}
	Conf.Repo = conf.NewRepo()
	Conf.Repo.Key = bytes.Repeat([]byte{7}, 32)
	Conf.Editor = conf.NewEditor()
	Conf.System = &conf.System{ID: "isolated", Name: "test", OS: "windows"}
	Conf.Sync = conf.NewSync()
	Conf.Sync.Provider = conf.ProviderDisabled
	Conf.Sync.Enabled = true
	util.TimeLangs[Conf.Lang] = map[string]any{}
	for _, key := range []string{"albl", "blbl", "now", "1s", "xs", "1m", "xh", "1h", "1d", "xd", "1w", "xw", "1M", "xM", "1y", "2y", "xy", "max"} {
		util.TimeLangs[Conf.Lang][key] = "%d"
	}
	sql.InitDatabase(true)
	sql.InitHistoryDatabase(false)
	sql.InitAssetContentDatabase(false)
	defer sql.CloseDatabase()
	repo, err := newLocalRepository()
	if err != nil {
		t.Fatal(err)
	}
	snapshot, err := repo.IndexWithOptions("target", true, map[string]any{eventbus.CtxPushMsg: eventbus.CtxPushMsgToNone}, dejavu.IndexOptions{FullCheck: true})
	if err != nil {
		t.Fatal(err)
	}
	paths := []string{fixture.sourcePath, fixture.targetPath}
	ids := []string{fixture.sourceID, util.GetTreeID(fixture.targetPath)}
	var snapshotData [][]byte
	for _, p := range paths {
		data, readErr := os.ReadFile(filepath.Join(util.DataDir, fixture.box.ID, p))
		if readErr != nil {
			t.Fatal(readErr)
		}
		snapshotData = append(snapshotData, data)
	}
	pendingPath := "/20260718000003-abcdefg.sy"
	pending := treenode.NewTree(fixture.box.ID, pendingPath, "/Pending", "Pending")
	txs := []*Transaction{{DoOperations: []*Operation{{Action: "create", Data: pending}}}}
	if err = PerformTransactions(&txs); err != nil {
		t.Fatal(err)
	}
	GlobalUndoLog.mu.Lock()
	GlobalUndoLog.stacks[fixture.sourceID] = &undoStack{undoStack: []*UndoEntry{{id: "test", mutatedRootIDs: []string{fixture.sourceID}}}}
	GlobalUndoLog.mu.Unlock()
	beforeSync := *Conf.Sync
	if err = CheckoutRepoDirect("invalid"); err == nil {
		t.Fatal("invalid checkout succeeded")
	}
	state := util.GetWorkspaceRestoreState()
	if state.Reload || state.BackupID == "" || !reflect.DeepEqual(*Conf.Sync, beforeSync) || GlobalUndoLog.Peek(fixture.sourceID) == nil {
		t.Fatalf("preflight changed state: %+v sync=%+v", state, Conf.Sync)
	}
	backup, err := repo.GetIndex(state.BackupID)
	if err != nil {
		t.Fatal(err)
	}
	files, err := repo.GetFiles(backup)
	if err != nil {
		t.Fatal(err)
	}
	var pendingFound bool
	var chunk string
	for _, file := range files {
		if file.Path == "/"+fixture.box.ID+pendingPath {
			pendingFound = true
		}
		if file.Path == "/"+fixture.box.ID+fixture.sourcePath {
			chunk = file.Chunks[0]
		}
	}
	if !pendingFound || chunk == "" {
		t.Fatal("accepted transaction was missing from mandatory backup")
	}
	object := filepath.Join(util.RepoDir, "objects", chunk[:2], chunk[2:])
	original, err := os.ReadFile(object)
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(object, []byte("bad"), 0644); err != nil {
		t.Fatal(err)
	}
	if err = CheckoutRepoDirect(snapshot.ID); err == nil {
		t.Fatal("full-check backup accepted a corrupt object")
	}
	if state = util.GetWorkspaceRestoreState(); state.Reload || !reflect.DeepEqual(*Conf.Sync, beforeSync) || GlobalUndoLog.Peek(fixture.sourceID) == nil {
		t.Fatalf("failed backup changed state: %+v", state)
	}
	if err = os.WriteFile(object, original, 0644); err != nil {
		t.Fatal(err)
	}
	for i, p := range paths {
		tree := treenode.NewTree(fixture.box.ID, p, "/Working", "Working")
		if _, err = filesys.WriteTree(tree); err != nil {
			t.Fatal(err)
		}
		treenode.UpsertBlockTree(tree)
		sql.IndexTreeQueue(tree)
		if data, readErr := os.ReadFile(filepath.Join(util.DataDir, fixture.box.ID, p)); readErr != nil || bytes.Equal(data, snapshotData[i]) {
			t.Fatalf("working fixture invalid: %v", readErr)
		}
	}
	sql.FlushQueue()
	var handle windows.Handle
	var eventErr error
	if err = eventbus.Subscribe(eventbus.EvtCheckoutUpsertFile, func(_ map[string]any, count, total int) {
		if count != 1 {
			return
		}
		release, writeErr := util.TryWorkspaceWrite()
		if writeErr == nil {
			release()
		}
		if !errors.Is(writeErr, util.ErrWorkspaceRestoreBusy) {
			eventErr = errors.New("applying admitted a writer")
			return
		}
		if writeErr := PerformTransactions(&[]*Transaction{}); !errors.Is(writeErr, util.ErrWorkspaceRestoreBusy) {
			eventErr = errors.New("applying admitted a transaction")
			return
		}
		firstPath := filepath.Join(util.DataDir, fixture.box.ID, paths[0])
		data, readErr := os.ReadFile(firstPath)
		if readErr != nil {
			eventErr = readErr
			return
		}
		remaining := firstPath
		if bytes.Equal(data, snapshotData[0]) {
			remaining = filepath.Join(util.DataDir, fixture.box.ID, paths[1])
		}
		name, nameErr := windows.UTF16PtrFromString(remaining)
		if nameErr != nil {
			eventErr = nameErr
			return
		}
		handle, eventErr = windows.CreateFile(name, windows.GENERIC_READ, windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE,
			nil, windows.OPEN_EXISTING, windows.FILE_ATTRIBUTE_NORMAL, 0)
	}); err != nil {
		t.Fatal(err)
	}
	err = CheckoutRepoDirect(snapshot.ID)
	if handle != 0 {
		windows.CloseHandle(handle)
	}
	var linkErr *os.LinkError
	if eventErr != nil || !errors.As(err, &linkErr) || linkErr.Op != "rename" {
		t.Fatalf("expected real second rename failure: event=%v err=%v", eventErr, err)
	}
	state = util.GetWorkspaceRestoreState()
	if !state.Reload || !state.Failed || state.BackupID == "" || Conf.Sync.Enabled {
		t.Fatalf("partial checkout state = %+v sync enabled=%v", state, Conf.Sync.Enabled)
	}
	if _, err = repo.GetIndex(state.BackupID); err != nil {
		t.Fatalf("partial checkout backup missing: %v", err)
	}
	for i, p := range paths {
		tree, readErr := filesys.LoadTree(fixture.box.ID, p, util.NewLute())
		block := sql.GetBlock(ids[i])
		if readErr != nil || block == nil || block.HPath != tree.HPath {
			t.Fatalf("reindex does not match disk %s: tree=%v block=%+v err=%v", p, tree, block, readErr)
		}
	}
	release, err := util.TryWorkspaceWrite()
	if err != nil {
		t.Fatalf("writes not reopened: %v", err)
	}
	release()
}
