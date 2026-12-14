package model

import (
	"bytes"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"sync/atomic"
	"testing"
	"time"

	"github.com/icha-senpai/note/inkwell/conf"
	"github.com/icha-senpai/note/inkwell/filesys"
	"github.com/icha-senpai/note/inkwell/sql"
	"github.com/icha-senpai/note/inkwell/treenode"
	"github.com/icha-senpai/note/inkwell/util"
	"github.com/icha-senpai/note/third_party/forks/dejavu"
	"github.com/icha-senpai/note/third_party/forks/dejavu/entity"
	repoUtil "github.com/icha-senpai/note/third_party/forks/dejavu/util"
	"github.com/icha-senpai/note/third_party/forks/lute/parse"
)

type phaseAHTTPSpy struct {
	requests atomic.Int32
}

func (spy *phaseAHTTPSpy) RoundTrip(*http.Request) (*http.Response, error) {
	spy.requests.Add(1)
	return nil, errors.New("unexpected outbound request")
}

func TestPhaseALocalRepositoryDisabledProvider(t *testing.T) {
	root := t.TempDir()
	oldConf := Conf
	oldWorkspace, oldData, oldRepo, oldHistory, oldTemp := util.WorkspaceDir, util.DataDir, util.RepoDir, util.HistoryDir, util.TempDir
	t.Cleanup(func() {
		Conf = oldConf
		util.WorkspaceDir, util.DataDir, util.RepoDir, util.HistoryDir, util.TempDir = oldWorkspace, oldData, oldRepo, oldHistory, oldTemp
	})
	util.WorkspaceDir = root
	util.DataDir, util.RepoDir = filepath.Join(root, "data"), filepath.Join(root, "repo")
	util.HistoryDir, util.TempDir = filepath.Join(root, "history"), filepath.Join(root, "temp")
	Conf = NewAppConf()
	Conf.Repo = conf.NewRepo()
	Conf.Repo.Key = bytes.Repeat([]byte{7}, 32)
	Conf.Editor = conf.NewEditor()
	Conf.System = &conf.System{ID: "isolated", Name: "test", OS: "windows"}
	Conf.Sync = conf.NewSync()
	Conf.Sync.Provider = conf.ProviderDisabled
	var requests atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		requests.Add(1)
		w.WriteHeader(http.StatusInternalServerError)
	}))
	defer server.Close()
	Conf.Sync.WebDAV = &conf.WebDAV{Endpoint: server.URL}
	originalProvider := *Conf.Sync
	originalWebDAV := *Conf.Sync.WebDAV
	transport := http.DefaultTransport
	spy := &phaseAHTTPSpy{}
	http.DefaultTransport = spy
	t.Cleanup(func() { http.DefaultTransport = transport })
	if _, err := newRepository(); !errors.Is(err, util.ErrOfficialServicesDisabled) {
		t.Fatalf("cloud constructor accepted disabled provider: %v", err)
	}
	syncConf := Conf.Sync
	Conf.Sync = nil
	repo, err := newLocalRepository()
	Conf.Sync = syncConf
	if err != nil {
		t.Fatalf("local constructor consulted sync configuration: %v", err)
	}
	asset := filepath.Join(util.DataDir, "assets", "a.txt")
	if err = os.MkdirAll(filepath.Dir(asset), 0755); err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(asset, []byte("first"), 0644); err != nil {
		t.Fatal(err)
	}
	firstID, err := IndexRepo("first")
	if err != nil {
		t.Fatal(err)
	}
	first, err := repo.GetIndex(firstID)
	if err != nil {
		t.Fatal(err)
	}
	files, err := repo.GetFiles(first)
	if err != nil {
		t.Fatalf("snapshot files: %v", err)
	}
	var assetFile *entity.File
	for _, file := range files {
		if file.Path == "/assets/a.txt" {
			assetFile = file
		}
	}
	if assetFile == nil {
		t.Fatal("asset missing from snapshot")
	}
	if data, _, getErr := GetRepoFile(assetFile.ID); getErr != nil || string(data) != "first" {
		t.Fatalf("model snapshot read: %q %v", data, getErr)
	}
	if err = TagSnapshot(first.ID, "keep"); err != nil {
		t.Fatal(err)
	}
	if snapshots, _, total, listErr := GetRepoSnapshots(1); listErr != nil || total != 1 || len(snapshots) != 1 {
		t.Fatalf("model snapshot list: %d %v", total, listErr)
	}
	if snapshots, listErr := GetTagSnapshots(); listErr != nil || len(snapshots) != 1 {
		t.Fatalf("model snapshot tags: %v", listErr)
	}
	info, err := os.Stat(asset)
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(asset, []byte("other"), 0644); err != nil {
		t.Fatal(err)
	}
	if err = os.Chtimes(asset, info.ModTime(), info.ModTime()); err != nil {
		t.Fatal(err)
	}
	secondID, err := IndexRepo("second")
	if err != nil {
		t.Fatal(err)
	}
	second, err := repo.GetIndex(secondID)
	if err != nil {
		t.Fatal(err)
	}
	if diff, diffErr := repo.DiffIndex(first.ID, second.ID); diffErr != nil || len(diff.UpdatesLeft) != 1 {
		t.Fatalf("local diff: %+v %v", diff, diffErr)
	}
	if _, err = DiffRepoSnapshots(first.ID, second.ID); err != nil {
		t.Fatalf("model snapshot diff: %v", err)
	}
	if err = RollbackRepoSnapshotFile(assetFile.ID); err != nil {
		t.Fatal(err)
	}
	if data, readErr := os.ReadFile(asset); readErr != nil || string(data) != "first" {
		t.Fatalf("local restore: %q %v", data, readErr)
	}
	sentinel := filepath.Join(root, "outside.txt")
	if err = os.WriteFile(sentinel, []byte("safe"), 0644); err != nil {
		t.Fatal(err)
	}
	store, err := dejavu.NewStore(util.RepoDir, Conf.Repo.Key)
	if err != nil {
		t.Fatal(err)
	}
	payload := []byte("payload")
	chunk := &entity.Chunk{ID: repoUtil.Hash(payload), Data: payload}
	if err = store.PutChunk(chunk); err != nil {
		t.Fatal(err)
	}
	traversal := entity.NewFile("/../outside.txt", int64(len(payload)), time.Now().UnixMilli())
	traversal.Chunks = []string{chunk.ID}
	if err = store.PutFile(traversal); err != nil {
		t.Fatal(err)
	}
	if err = RollbackRepoSnapshotFile(traversal.ID); err == nil {
		t.Fatal("single-file restore accepted traversal")
	}
	if data, readErr := os.ReadFile(sentinel); readErr != nil || string(data) != "safe" {
		t.Fatalf("single-file restore escaped data directory: %q %v", data, readErr)
	}
	if err = PurgeRepo(); err != nil {
		t.Fatal(err)
	}
	if requests.Load() != 0 || spy.requests.Load() != 0 {
		t.Fatalf("local operations sent HTTP requests: endpoint=%d default-transport=%d", requests.Load(), spy.requests.Load())
	}
	if !reflect.DeepEqual(*Conf.Sync, originalProvider) || !reflect.DeepEqual(*Conf.Sync.WebDAV, originalWebDAV) {
		t.Fatal("local operations changed the provider configuration")
	}
}

func TestPhaseARestoreWritesBeforeRemoving(t *testing.T) {
	if os.Getenv("SCRIBLI_PHASE_A_RESTORE_CHILD") != "1" {
		cmd := exec.Command(os.Args[0], "-test.run=^TestPhaseARestoreWritesBeforeRemoving$", "-test.v")
		cmd.Env = append(os.Environ(), "SCRIBLI_PHASE_A_RESTORE_CHILD=1")
		output, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatalf("isolated restore fixture: %v\n%s", err, output)
		}
		t.Log(string(output))
		return
	}
	fixture := setupFileOperationTest(t)
	dbRoot := t.TempDir()
	util.DBPath = filepath.Join(dbRoot, "main.db")
	util.HistoryDBPath = filepath.Join(dbRoot, "history.db")
	util.AssetContentDBPath = filepath.Join(dbRoot, "assets.db")
	util.QueueDir = filepath.Join(dbRoot, "queue")
	util.TempDir = filepath.Join(dbRoot, "temp")
	if err := os.MkdirAll(util.TempDir, 0755); err != nil {
		t.Fatal(err)
	}
	sql.InitDatabase(true)
	sql.InitHistoryDatabase(false)
	sql.InitAssetContentDatabase(false)
	defer sql.CloseDatabase()
	treenode.UpsertBlockTree(treenode.NewTree(fixture.box.ID, fixture.sourcePath, "/Source", "Source"))
	rootID := fixture.sourceID
	oldPath := filepath.Join(util.DataDir, fixture.box.ID, fixture.sourcePath)
	oldBytes, err := os.ReadFile(oldPath)
	if err != nil {
		t.Fatal(err)
	}
	working := treenode.GetBlockTree(rootID)
	if working == nil {
		t.Fatal("missing working index")
	}
	GlobalUndoLog.mu.Lock()
	GlobalUndoLog.stacks[rootID] = &undoStack{undoStack: []*UndoEntry{{id: "test", mutatedRootIDs: []string{rootID}}}}
	GlobalUndoLog.mu.Unlock()
	tree := treenode.NewTree(fixture.box.ID, fixture.sourcePath, "/Restored", "Restored")
	failure := errors.New("injected write failure")
	originalWrite := writeRestoredTree
	writeRestoredTree = func(*parse.Tree) (uint64, error) { return 0, failure }
	if err = applyRestoredTree(tree, working, rootID); !errors.Is(err, failure) {
		t.Fatalf("write failure: %v", err)
	}
	writeRestoredTree = originalWrite
	if got, readErr := os.ReadFile(oldPath); readErr != nil || !bytes.Equal(got, oldBytes) {
		t.Fatalf("failed restore changed original: %v", readErr)
	}
	if treenode.GetBlockTree(rootID) == nil || GlobalUndoLog.Peek(rootID) == nil {
		t.Fatal("failed restore changed indexes or undo")
	}
	if err = applyRestoredTree(tree, working, rootID); err != nil {
		t.Fatal(err)
	}
	if _, err = os.Stat(oldPath); err != nil {
		t.Fatalf("same-path restore removed its output: %v", err)
	}
	if GlobalUndoLog.Peek(rootID) != nil {
		t.Fatal("successful restore retained stale undo")
	}
	working = treenode.GetBlockTree(rootID)
	newPath := "/nested/" + filepath.Base(fixture.sourcePath)
	moved := treenode.NewTree(fixture.box.ID, newPath, "/Moved", "Moved")
	if err = applyRestoredTree(moved, working, rootID); err != nil {
		t.Fatal(err)
	}
	if _, err = os.Stat(oldPath); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("old path still exists: %v", err)
	}
	if _, err = os.Stat(filepath.Join(util.DataDir, fixture.box.ID, newPath)); err != nil {
		t.Fatalf("restored file missing: %v", err)
	}
	indexed := treenode.GetBlockTree(rootID)
	if indexed == nil || indexed.Path != newPath {
		t.Fatalf("restored index: %+v", indexed)
	}
	encryptedBox := &Box{ID: "20260718000020-abcdefg"}
	encryptedConf := conf.NewBoxConf()
	encryptedConf.Encrypted = true
	if err = encryptedBox.SaveConf(encryptedConf); err != nil {
		t.Fatal(err)
	}
	dek, err := util.GenerateDEK()
	if err != nil {
		t.Fatal(err)
	}
	setDEKForTest(encryptedBox.ID, dek)
	if err = treenode.OpenEncryptedBlockTreeDB(encryptedBox.ID, dek); err != nil {
		t.Fatal(err)
	}
	encryptedPath := "/20260718000021-abcdefg.sy"
	encryptedTree := treenode.NewTree(encryptedBox.ID, encryptedPath, "/Secret", "Secret")
	if err = applyRestoredTree(encryptedTree, nil, encryptedTree.ID); err != nil {
		t.Fatal(err)
	}
	cipherPath := filepath.Join(util.DataDir, encryptedBox.ID, encryptedPath)
	ciphertext, err := os.ReadFile(cipherPath)
	if err != nil || bytes.Contains(ciphertext, []byte("Secret")) {
		t.Fatalf("restored encrypted file was plaintext: %v", err)
	}
	aad, err := filesys.SyAAD(encryptedBox.ID, encryptedPath)
	if err != nil {
		t.Fatal(err)
	}
	plain, err := util.DecryptWithAAD(util.DeriveSubKey(dek, "scribli/file"), ciphertext, []byte(aad))
	if err != nil || !bytes.Contains(plain, []byte("Secret")) {
		t.Fatalf("restored encrypted file failed decryption: %v", err)
	}
	cachedDEKsLock.Lock()
	delete(cachedDEKs, encryptedBox.ID)
	cachedDEKsLock.Unlock()
	if err = applyRestoredTree(encryptedTree, nil, encryptedTree.ID); err == nil {
		t.Fatal("locked encrypted restore succeeded")
	}
	after, err := os.ReadFile(cipherPath)
	if err != nil || !bytes.Equal(ciphertext, after) {
		t.Fatalf("locked restore changed ciphertext: %v", err)
	}
}
