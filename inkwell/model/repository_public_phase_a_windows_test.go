package model

import (
	"bytes"
	"errors"
	"net/http"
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
	"github.com/icha-senpai/note/third_party/forks/dejavu/entity"
	"github.com/icha-senpai/note/third_party/forks/eventbus"
	"github.com/icha-senpai/note/third_party/forks/lute/parse"
	"golang.org/x/sys/windows"
)

func phaseAPublicSnapshot(t *testing.T, repo *dejavu.Repo, boxID, name string) *entity.File {
	t.Helper()
	index, err := repo.IndexWithOptions("fixture", true, map[string]any{eventbus.CtxPushMsg: eventbus.CtxPushMsgToNone}, dejavu.IndexOptions{FullCheck: true})
	if err != nil {
		t.Fatal(err)
	}
	files, err := repo.GetFiles(index)
	if err != nil {
		t.Fatal(err)
	}
	for _, file := range files {
		if file.Path == "/"+boxID+name {
			return file
		}
	}
	t.Fatalf("snapshot lacks %s%s", boxID, name)
	return nil
}

func TestPhaseAPublicDocumentRestore(t *testing.T) {
	if os.Getenv("SCRIBLI_PHASE_A_PUBLIC_RESTORE_CHILD") != "1" {
		cmd := exec.Command(os.Args[0], "-test.run=^TestPhaseAPublicDocumentRestore$", "-test.v")
		cmd.Env = append(os.Environ(), "SCRIBLI_PHASE_A_PUBLIC_RESTORE_CHILD=1")
		output, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatalf("isolated public restore fixture: %v\n%s", err, output)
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
	util.DBPath = filepath.Join(root, "main.db")
	util.HistoryDBPath = filepath.Join(root, "history.db")
	util.AssetContentDBPath = filepath.Join(root, "assets.db")
	util.QueueDir = filepath.Join(root, "queue")
	if err := os.MkdirAll(util.TempDir, 0755); err != nil {
		t.Fatal(err)
	}
	Conf.Repo = conf.NewRepo()
	Conf.Repo.Key = bytes.Repeat([]byte{7}, 32)
	Conf.Editor = conf.NewEditor()
	Conf.System = &conf.System{ID: "isolated", Name: "test", OS: "windows"}
	Conf.Sync = conf.NewSync()
	Conf.Sync.Provider = conf.ProviderDisabled
	provider := *Conf.Sync
	transport := http.DefaultTransport
	spy := &phaseAHTTPSpy{}
	http.DefaultTransport = spy
	defer func() { http.DefaultTransport = transport }()
	if _, err := newRepository(); !errors.Is(err, util.ErrOfficialServicesDisabled) {
		t.Fatalf("disabled provider accepted cloud constructor: %v", err)
	}
	sql.InitDatabase(true)
	sql.InitHistoryDatabase(false)
	sql.InitAssetContentDatabase(false)
	defer sql.CloseDatabase()
	repo, err := newLocalRepository()
	if err != nil {
		t.Fatal(err)
	}
	snapshot := phaseAPublicSnapshot(t, repo, fixture.box.ID, fixture.sourcePath)
	rootID := fixture.sourceID
	workingTree := treenode.NewTree(fixture.box.ID, fixture.sourcePath, "/Current", "Current")
	if _, err = filesys.WriteTree(workingTree); err != nil {
		t.Fatal(err)
	}
	treenode.UpsertBlockTree(workingTree)
	sql.IndexTreeQueue(workingTree)
	sql.FlushQueue()
	beforeSQL := sql.GetBlock(rootID)
	if beforeSQL == nil {
		t.Fatal("working document was not SQL indexed")
	}
	oldPath := filepath.Join(util.DataDir, fixture.box.ID, fixture.sourcePath)
	before, err := os.ReadFile(oldPath)
	if err != nil {
		t.Fatal(err)
	}
	GlobalUndoLog.mu.Lock()
	GlobalUndoLog.stacks[rootID] = &undoStack{undoStack: []*UndoEntry{{id: "test", mutatedRootIDs: []string{rootID}}}}
	GlobalUndoLog.mu.Unlock()
	failure := errors.New("injected restore write failure")
	originalWrite := writeRestoredTree
	writeRestoredTree = func(*parse.Tree) (uint64, error) { return 0, failure }
	err = RollbackRepoSnapshotFile(snapshot.ID)
	writeRestoredTree = originalWrite
	if !errors.Is(err, failure) {
		t.Fatalf("public restore ignored injected write failure: %v", err)
	}
	assertUnchanged := func() {
		t.Helper()
		got, readErr := os.ReadFile(oldPath)
		block := treenode.GetBlockTree(rootID)
		sqlBlock := sql.GetBlock(rootID)
		if readErr != nil || !bytes.Equal(got, before) || block == nil || block.Path != fixture.sourcePath ||
			!reflect.DeepEqual(sqlBlock, beforeSQL) || GlobalUndoLog.Peek(rootID) == nil {
			t.Fatalf("failed public restore changed data/index/undo: disk=%v block=%+v sql=%+v", readErr, block, sqlBlock)
		}
	}
	assertUnchanged()
	name, err := windows.UTF16PtrFromString(oldPath)
	if err != nil {
		t.Fatal(err)
	}
	handle, err := windows.CreateFile(name, windows.GENERIC_READ, windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE, nil, windows.OPEN_EXISTING, windows.FILE_ATTRIBUTE_NORMAL, 0)
	if err != nil {
		t.Fatal(err)
	}
	atomicCalls := 0
	writeRestoredTree = func(tree *parse.Tree) (uint64, error) {
		atomicCalls++
		return originalWrite(tree)
	}
	err = RollbackRepoSnapshotFile(snapshot.ID)
	writeRestoredTree = originalWrite
	closeErr := windows.CloseHandle(handle)
	if closeErr != nil {
		t.Fatal(closeErr)
	}
	var renameErr *os.LinkError
	if atomicCalls != 1 || !errors.As(err, &renameErr) || renameErr.Op != "rename" {
		t.Fatalf("expected atomic restore rename sharing failure, calls=%d err=%v", atomicCalls, err)
	}
	assertUnchanged()
	if err = RollbackRepoSnapshotFile(snapshot.ID); err != nil {
		t.Fatalf("same-path public restore: %v", err)
	}
	if data, readErr := os.ReadFile(oldPath); readErr != nil || bytes.Equal(data, before) || !bytes.Contains(data, []byte("Source")) {
		t.Fatalf("same-path restore removed or failed to replace its output: %v", readErr)
	}
	sql.FlushQueue()
	if sql.GetBlock(rootID) == nil || GlobalUndoLog.Peek(rootID) != nil {
		t.Fatal("successful restore failed to update indexes/undo")
	}
	movedRel := "/relocated/" + filepath.Base(fixture.sourcePath)
	movedPath := filepath.Join(util.DataDir, fixture.box.ID, movedRel)
	if err = os.MkdirAll(filepath.Dir(movedPath), 0755); err != nil {
		t.Fatal(err)
	}
	if err = os.Rename(oldPath, movedPath); err != nil {
		t.Fatal(err)
	}
	movedTree := treenode.NewTree(fixture.box.ID, movedRel, "/Moved", "Moved")
	treenode.UpsertBlockTree(movedTree)
	sql.IndexTreeQueue(movedTree)
	sql.FlushQueue()
	publishedBeforeRemoval := false
	writeRestoredTree = func(tree *parse.Tree) (uint64, error) {
		size, writeErr := originalWrite(tree)
		if writeErr == nil {
			_, oldErr := os.Stat(movedPath)
			_, newErr := os.Stat(oldPath)
			publishedBeforeRemoval = oldErr == nil && newErr == nil
		}
		return size, writeErr
	}
	err = RollbackRepoSnapshotFile(snapshot.ID)
	writeRestoredTree = originalWrite
	if err != nil || !publishedBeforeRemoval {
		t.Fatalf("moved-path restore ordering: published=%v err=%v", publishedBeforeRemoval, err)
	}
	if _, err = os.Stat(movedPath); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("moved source not retired: %v", err)
	}
	sql.FlushQueue()
	if block := treenode.GetBlockTree(rootID); block == nil || block.Path != fixture.sourcePath {
		t.Fatalf("block index not updated: %+v", block)
	}
	if block := sql.GetBlock(rootID); block == nil || block.Path != fixture.sourcePath {
		t.Fatalf("SQL index not updated: %+v", block)
	}

	encryptedBox := &Box{ID: "20260718000020-abcdefg"}
	boxConf := conf.NewBoxConf()
	boxConf.Name, boxConf.Closed, boxConf.Encrypted = "Encrypted fixture", false, true
	if err = encryptedBox.SaveConf(boxConf); err != nil {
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
	if err = sql.OpenEncryptedDB(encryptedBox.ID, dek); err != nil {
		t.Fatal(err)
	}
	encryptedPath := "/20260718000021-abcdefg.sy"
	secret := treenode.NewTree(encryptedBox.ID, encryptedPath, "/Secret", "Secret")
	if _, err = filesys.WriteTree(secret); err != nil {
		t.Fatal(err)
	}
	treenode.UpsertBlockTree(secret)
	encryptedSnapshot := phaseAPublicSnapshot(t, repo, encryptedBox.ID, encryptedPath)
	changed := treenode.NewTree(encryptedBox.ID, encryptedPath, "/Changed", "Changed")
	if _, err = filesys.WriteTree(changed); err != nil {
		t.Fatal(err)
	}
	treenode.UpsertBlockTree(changed)
	if err = RollbackRepoSnapshotFile(encryptedSnapshot.ID); err != nil {
		t.Fatalf("mounted encrypted public restore: %v", err)
	}
	cipherPath := filepath.Join(util.DataDir, encryptedBox.ID, encryptedPath)
	ciphertext, err := os.ReadFile(cipherPath)
	if err != nil || bytes.Contains(ciphertext, []byte("Secret")) {
		t.Fatalf("encrypted public restore wrote plaintext: %v", err)
	}
	aad, err := filesys.SyAAD(encryptedBox.ID, encryptedPath)
	if err != nil {
		t.Fatal(err)
	}
	plain, err := util.DecryptWithAAD(util.DeriveSubKey(dek, "scribli/file"), ciphertext, []byte(aad))
	if err != nil || !bytes.Contains(plain, []byte("Secret")) {
		t.Fatalf("encrypted public restore did not preserve ciphertext: %v", err)
	}
	cachedDEKsLock.Lock()
	delete(cachedDEKs, encryptedBox.ID)
	cachedDEKsLock.Unlock()
	if err = RollbackRepoSnapshotFile(encryptedSnapshot.ID); err == nil {
		t.Fatal("locked encrypted public restore succeeded")
	}
	if after, readErr := os.ReadFile(cipherPath); readErr != nil || !bytes.Equal(after, ciphertext) {
		t.Fatalf("locked encrypted restore changed data: %v", readErr)
	}
	sql.FlushQueue()
	sql.CloseEncryptedDB(encryptedBox.ID)
	treenode.CloseEncryptedBlockTreeDB(encryptedBox.ID)
	if spy.requests.Load() != 0 || !reflect.DeepEqual(*Conf.Sync, provider) {
		t.Fatalf("public local restore changed provider or used HTTP: requests=%d", spy.requests.Load())
	}
}
