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
	"golang.org/x/sys/windows"
)

func TestPhaseBCheckoutEpochAndAudit(t *testing.T) {
	if os.Getenv("SCRIBLI_PHASE_B_EPOCH_CHILD") != "1" {
		command := exec.Command(os.Args[0], "-test.run=^TestPhaseBCheckoutEpochAndAudit$", "-test.v")
		command.Env = append(os.Environ(), "SCRIBLI_PHASE_B_EPOCH_CHILD=1")
		output, err := command.CombinedOutput()
		if err != nil {
			t.Fatalf("isolated audit fixture: %v\n%s", err, output)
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
	sessionPath := filepath.Join(util.DataDir, "storage", "ai", "agent", "sessions", "test", "session.json")
	if err := os.MkdirAll(filepath.Dir(sessionPath), 0755); err != nil {
		t.Fatal(err)
	}
	initialSession := []byte(`{"entries":[]}`)
	if err := os.WriteFile(sessionPath, initialSession, 0644); err != nil {
		t.Fatal(err)
	}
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
	index, err := repo.IndexWithOptions("target", true, map[string]any{eventbus.CtxPushMsg: eventbus.CtxPushMsgToNone}, dejavu.IndexOptions{FullCheck: true})
	if err != nil {
		t.Fatal(err)
	}
	initialEpoch := util.WorkspaceEpoch()
	if err = CheckoutRepoDirectAtEpoch(index.ID, initialEpoch); err != nil || util.WorkspaceEpoch() != initialEpoch {
		t.Fatalf("no-op changed epoch: %v", err)
	}
	for _, p := range paths {
		if err = os.WriteFile(p, []byte("working"), 0644); err != nil {
			t.Fatal(err)
		}
		dejavu.MarkFileChanged(p)
	}
	var handle windows.Handle
	var eventErr error
	inject := true
	if err = eventbus.Subscribe(eventbus.EvtCheckoutUpsertFile, func(_ map[string]any, count, total int) {
		if !inject || count != 1 {
			return
		}
		first, readErr := os.ReadFile(paths[0])
		if readErr != nil {
			eventErr = readErr
			return
		}
		remaining := paths[0]
		if string(first) == "snapshot" {
			remaining = paths[1]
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
	err = CheckoutRepoDirectForSessionAtEpoch(index.ID, initialEpoch, "test")
	if handle != 0 {
		windows.CloseHandle(handle)
	}
	inject = false
	if err == nil || eventErr != nil || util.WorkspaceEpoch() == initialEpoch {
		t.Fatalf("partial restore: %v (%v)", err, eventErr)
	}
	if got, readErr := os.ReadFile(sessionPath); readErr != nil || !bytes.Equal(got, initialSession) {
		t.Fatalf("partial restore wrote audit: %s %v", got, readErr)
	}
	marker := filepath.Join(util.TempDir, "ai", "agent", "agentRollback_test.json")
	if _, statErr := os.Stat(marker); !errors.Is(statErr, os.ErrNotExist) {
		t.Fatalf("partial restore created audit marker: %v", statErr)
	}
	if err = CheckoutRepoDirectAtEpoch(index.ID, initialEpoch); !errors.Is(err, util.ErrWorkspaceEpochChanged) {
		t.Fatalf("stale control accepted: %v", err)
	}
	if err = CheckoutRepoDirectForSessionAtEpoch(index.ID, util.WorkspaceEpoch(), "test"); err != nil {
		t.Fatal(err)
	}
	countEntries := func(want int) {
		t.Helper()
		data, err := os.ReadFile(sessionPath)
		var session struct {
			Entries []any `json:"entries"`
		}
		if err != nil || json.Unmarshal(data, &session) != nil || len(session.Entries) != want {
			t.Fatalf("audit entries=%d want=%d data=%s err=%v", len(session.Entries), want, data, err)
		}
	}
	countEntries(1)
	current, err := repo.IndexWithOptions("current", true, map[string]any{eventbus.CtxPushMsg: eventbus.CtxPushMsgToNone}, dejavu.IndexOptions{FullCheck: true})
	if err != nil {
		t.Fatal(err)
	}
	if err = CheckoutRepoDirectForSessionAtEpoch(current.ID, util.WorkspaceEpoch(), "test"); err != nil {
		t.Fatal(err)
	}
	countEntries(2)
}
