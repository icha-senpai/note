package dejavu

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/icha-senpai/note/third_party/forks/dejavu/cloud"
	"github.com/icha-senpai/note/third_party/forks/dejavu/entity"
	"github.com/icha-senpai/note/third_party/forks/eventbus"
	"github.com/restic/chunker"
)

type phaseACloud struct {
	cloud.Cloud
	path    string
	data    []byte
	readErr error
	calls   int
	removes int
	uploads int
}

func (c *phaseACloud) DownloadObject(path string) ([]byte, error) {
	c.calls++
	if c.readErr != nil {
		return nil, c.readErr
	}
	if path != c.path {
		return nil, errors.New("unexpected cloud path")
	}
	return c.data, nil
}

func (c *phaseACloud) RemoveObject(string) error {
	c.removes++
	return nil
}

func (c *phaseACloud) UploadObject(string, bool) (int64, error) {
	c.uploads++
	return 0, nil
}

type phaseAPurgeCloud struct {
	cloud.Cloud
	lists    map[string]map[string]*entity.ObjectInfo
	refs     map[string]string
	index    *entity.Index
	indexErr error
	mu       sync.Mutex
	removed  []string
}

func (c *phaseAPurgeCloud) ListObjects(prefix string) (map[string]*entity.ObjectInfo, error) {
	return c.lists[prefix], nil
}

func (c *phaseAPurgeCloud) DownloadObject(key string) ([]byte, error) {
	if value, ok := c.refs[key]; ok {
		return []byte(value), nil
	}
	return nil, cloud.ErrCloudObjectNotFound
}

func (c *phaseAPurgeCloud) UploadObject(string, bool) (int64, error) {
	return 0, nil
}

func (c *phaseAPurgeCloud) RemoveObject(key string) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.removed = append(c.removed, key)
	return nil
}

func (c *phaseAPurgeCloud) GetIndex(string) (*entity.Index, error) {
	return c.index, c.indexErr
}

func (c *phaseAPurgeCloud) GetConcurrentReqs() int {
	return 1
}

func phaseARepo(t *testing.T) *Repo {
	t.Helper()
	root := t.TempDir()
	data := filepath.Join(root, "data")
	if err := os.MkdirAll(data, 0755); err != nil {
		t.Fatal(err)
	}
	repo, err := NewRepo(data, filepath.Join(root, "repo"), filepath.Join(root, "history"), filepath.Join(root, "temp"),
		"device", "test", "windows", bytes.Repeat([]byte{1}, 32), nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	return repo
}

func TestPhaseAImmutableLargeFile(t *testing.T) {
	repo := phaseARepo(t)
	when := time.Now().Add(-time.Hour).Truncate(time.Second)
	firstData := bytes.Repeat([]byte("abcdefgh"), int(chunker.MinSize)/8+1)
	secondData := bytes.Clone(firstData)
	secondData[len(secondData)/2] = 'z'
	phaseAWrite(t, repo, "large.bin", string(firstData), when)
	first := phaseAFile(t, repo, phaseAIndex(t, repo), "/large.bin")
	phaseAWrite(t, repo, "large.bin", string(secondData), when)
	second := phaseAFile(t, repo, phaseAIndex(t, repo), "/large.bin")
	if first.ID == second.ID {
		t.Fatal("large file reused its old identity")
	}
	for file, want := range map[*entity.File][]byte{first: firstData, second: secondData} {
		got, err := repo.OpenFile(file)
		if err != nil || !bytes.Equal(got, want) {
			t.Fatalf("large snapshot content: %v", err)
		}
	}
}

func phaseAWrite(t *testing.T, repo *Repo, name, content string, modified time.Time) string {
	t.Helper()
	path := filepath.Join(repo.DataPath, name)
	if err := os.MkdirAll(filepath.Dir(path), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(content), 0644); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(path, modified, modified); err != nil {
		t.Fatal(err)
	}
	return path
}

func phaseAIndex(t *testing.T, repo *Repo) *entity.Index {
	t.Helper()
	index, err := repo.IndexWithOptions("test", true, map[string]interface{}{}, IndexOptions{FullCheck: true})
	if err != nil {
		t.Fatal(err)
	}
	return index
}

func phaseAFile(t *testing.T, repo *Repo, index *entity.Index, name string) *entity.File {
	t.Helper()
	files, err := repo.GetFiles(index)
	if err != nil {
		t.Fatal(err)
	}
	for _, file := range files {
		if file.Path == name {
			return file
		}
	}
	t.Fatalf("missing %s", name)
	return nil
}

func TestPhaseAImmutableCollisionAndFullCheck(t *testing.T) {
	repo := phaseARepo(t)
	when := time.Now().Add(-time.Hour).Truncate(time.Second)
	var files []*entity.File
	for _, content := range []string{"first", "other", "third", "four!"} {
		phaseAWrite(t, repo, "doc.sy", content, when)
		index := phaseAIndex(t, repo)
		file := phaseAFile(t, repo, index, "/doc.sy")
		files = append(files, file)
		if file.SecUpdated() != when.Unix()+int64(len(files)-1) {
			t.Fatalf("collision chose timestamp %d", file.SecUpdated())
		}
	}
	for i, want := range []string{"first", "other", "third", "four!"} {
		got, err := repo.OpenFile(files[i])
		if err != nil || string(got) != want {
			t.Fatalf("snapshot %d: %q %v", i, got, err)
		}
		for j := 0; j < i; j++ {
			if files[i].ID == files[j].ID {
				t.Fatalf("reused file ID %s", files[i].ID)
			}
		}
	}
}

func TestPhaseAWriteVersionsAndNanoChanges(t *testing.T) {
	repo := phaseARepo(t)
	when := time.Now().Add(-time.Hour).Truncate(time.Second).Add(100 * time.Millisecond)
	path := phaseAWrite(t, repo, "doc.sy", "first", when)
	first := phaseAIndex(t, repo)
	phaseAWrite(t, repo, "doc.sy", "other", when)
	MarkFileChanged(path)
	second, err := repo.Index("known write", true, nil)
	if err != nil || second.ID == first.ID {
		t.Fatalf("known write was missed: %v", err)
	}
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	nano := info.ModTime().Add(100 * time.Millisecond)
	phaseAWrite(t, repo, "doc.sy", "third", nano)
	third, err := repo.Index("nano", true, nil)
	if err != nil || third.ID == second.ID {
		t.Fatalf("nano modification was missed: %v", err)
	}
}

func TestPhaseAMissingOrCorruptStateForcesValidation(t *testing.T) {
	for _, mode := range []string{"missing", "corrupt", "prior-session"} {
		t.Run(mode, func(t *testing.T) {
			repo := phaseARepo(t)
			when := time.Now().Add(-time.Hour).Truncate(time.Second)
			phaseAWrite(t, repo, "doc.sy", "first", when)
			before := phaseAIndex(t, repo)
			state := filepath.Join(repo.Path, "file-state-v1.json")
			if mode == "missing" {
				if err := os.Remove(state); err != nil {
					t.Fatal(err)
				}
			} else if mode == "corrupt" {
				if err := os.WriteFile(state, []byte("broken"), 0644); err != nil {
					t.Fatal(err)
				}
			} else {
				data, err := os.ReadFile(state)
				if err != nil {
					t.Fatal(err)
				}
				data = bytes.Replace(data, []byte(fileStateSession), []byte("previous-session"), 1)
				if err = os.WriteFile(state, data, 0644); err != nil {
					t.Fatal(err)
				}
			}
			phaseAWrite(t, repo, "doc.sy", "other", when)
			after, err := repo.Index("ordinary", true, nil)
			if err != nil || after.ID == before.ID {
				t.Fatalf("invalid state was trusted: %v", err)
			}
		})
	}
}

func TestPhaseACorruptChunkRejectsBackup(t *testing.T) {
	for _, mode := range []string{"ciphertext", "hash"} {
		t.Run(mode, func(t *testing.T) {
			repo := phaseARepo(t)
			when := time.Now().Add(-time.Hour).Truncate(time.Second)
			path := phaseAWrite(t, repo, "doc.sy", "first", when)
			index := phaseAIndex(t, repo)
			file := phaseAFile(t, repo, index, "/doc.sy")
			_, chunk := repo.store.AbsPath(file.Chunks[0])
			data := []byte("invalid ciphertext")
			if mode == "hash" {
				var err error
				data, err = repo.store.encodeData([]byte("wrong"))
				if err != nil {
					t.Fatal(err)
				}
			}
			if err := os.WriteFile(chunk, data, 0644); err != nil {
				t.Fatal(err)
			}
			if _, err := repo.IndexWithOptions("backup", true, nil, IndexOptions{FullCheck: true}); err == nil {
				t.Fatal("accepted corrupt chunk")
			}
			if _, _, err := repo.Checkout(index.ID, nil); err == nil {
				t.Fatal("checkout accepted corrupt chunk")
			}
			if got, err := os.ReadFile(path); err != nil || string(got) != "first" {
				t.Fatalf("backup or checkout changed workspace: %q %v", got, err)
			}
		})
	}
}

func TestPhaseACorruptMetadataRejectsBackup(t *testing.T) {
	repo := phaseARepo(t)
	path := phaseAWrite(t, repo, "doc.sy", "first", time.Now().Add(-time.Hour))
	index := phaseAIndex(t, repo)
	file := phaseAFile(t, repo, index, "/doc.sy")
	file.Path = "/other.sy"
	data, err := json.Marshal(file)
	if err != nil {
		t.Fatal(err)
	}
	data, err = repo.store.encodeData(data)
	if err != nil {
		t.Fatal(err)
	}
	_, object := repo.store.AbsPath(file.ID)
	if err = os.WriteFile(object, data, 0644); err != nil {
		t.Fatal(err)
	}
	if err = os.Remove(filepath.Join(repo.Path, "full-latest.json")); err != nil {
		t.Fatal(err)
	}
	if _, err = repo.IndexWithOptions("backup", true, nil, IndexOptions{FullCheck: true}); err == nil {
		t.Fatal("accepted metadata with an invalid identity")
	}
	if got, err := os.ReadFile(path); err != nil || string(got) != "first" {
		t.Fatalf("backup failure changed workspace: %q %v", got, err)
	}
}

func TestPhaseAIndexRejectsMutationAndMissingChunk(t *testing.T) {
	repo := phaseARepo(t)
	when := time.Now().Add(-time.Hour).Truncate(time.Second)
	path := phaseAWrite(t, repo, "doc.sy", "first", when)
	first := phaseAIndex(t, repo)
	phaseAWrite(t, repo, "doc.sy", "other", when)
	mutated := false
	key := filepath.Base(t.TempDir())
	if err := eventbus.Subscribe(eventbus.EvtIndexUpsertFile, func(ctx map[string]interface{}, _, _ int) {
		if ctx["phase-a-mutation"] == key && !mutated {
			mutated = true
			_ = os.WriteFile(path, []byte("third"), 0644)
			_ = os.Chtimes(path, when, when)
			MarkFileChanged(path)
		}
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := repo.index0("mutation", true, map[string]interface{}{"phase-a-mutation": key}, IndexOptions{FullCheck: true}); !errors.Is(err, ErrIndexFileChanged) {
		t.Fatalf("mutation during indexing: %v", err)
	}
	latest, err := repo.Latest()
	if err != nil || latest.ID != first.ID {
		t.Fatalf("published stale snapshot: %v", err)
	}
	file := phaseAFile(t, repo, first, "/doc.sy")
	_, chunk := repo.store.AbsPath(file.Chunks[0])
	if err = os.Remove(chunk); err != nil {
		t.Fatal(err)
	}
	if _, err = repo.IndexWithOptions("missing chunk", true, nil, IndexOptions{FullCheck: true}); err == nil {
		t.Fatal("cached latest ignored missing chunk")
	}
}

func TestPhaseAMutationDuringChunkingDoesNotPublish(t *testing.T) {
	repo := phaseARepo(t)
	when := time.Now().Add(-time.Hour).Truncate(time.Second)
	firstData := bytes.Repeat([]byte("a"), int(chunker.MaxSize)+int(chunker.MinSize))
	phaseAWrite(t, repo, "large.bin", string(firstData), when)
	first := phaseAIndex(t, repo)
	secondData := bytes.Clone(firstData)
	secondData[0] = 'b'
	path := phaseAWrite(t, repo, "large.bin", string(secondData), when)
	oldHook := indexAfterChunk
	mutated := false
	var mutateErr error
	indexAfterChunk = func(name string) {
		if name == path && !mutated {
			mutated = true
			secondData[len(secondData)-1] = 'c'
			if mutateErr = os.WriteFile(path, secondData, 0644); mutateErr != nil {
				return
			}
			if mutateErr = os.Chtimes(path, when, when); mutateErr != nil {
				return
			}
			MarkFileChanged(path)
		}
	}
	defer func() { indexAfterChunk = oldHook }()
	_, err := repo.index0("mutating", true, nil, IndexOptions{FullCheck: true})
	if mutateErr != nil {
		t.Fatal(mutateErr)
	}
	if !errors.Is(err, ErrIndexFileChanged) {
		t.Fatalf("mutation during chunking: %v", err)
	}
	if !mutated {
		t.Fatal("chunking hook was not reached")
	}
	latest, err := repo.Latest()
	if err != nil || latest.ID != first.ID {
		t.Fatalf("stale index published: %v", err)
	}
}

func TestPhaseACheckoutPreflight(t *testing.T) {
	repo := phaseARepo(t)
	when := time.Now().Add(-time.Hour).Truncate(time.Second)
	a := phaseAWrite(t, repo, "a.txt", "old-a", when)
	b := phaseAWrite(t, repo, "b.txt", "old-b", when)
	index := phaseAIndex(t, repo)
	phaseAWrite(t, repo, "a.txt", "new-a", when)
	phaseAWrite(t, repo, "b.txt", "new-b", when)
	extra := phaseAWrite(t, repo, "extra.txt", "keep!", when)
	file := phaseAFile(t, repo, index, "/b.txt")
	_, chunk := repo.store.AbsPath(file.Chunks[0])
	if err := os.Remove(chunk); err != nil {
		t.Fatal(err)
	}
	if _, _, err := repo.Checkout(index.ID, nil); err == nil {
		t.Fatal("checkout accepted missing later chunk")
	}
	for path, want := range map[string]string{a: "new-a", b: "new-b", extra: "keep!"} {
		data, err := os.ReadFile(path)
		if err != nil || string(data) != want {
			t.Fatalf("checkout modified %s: %q, %v", path, data, err)
		}
	}
}

func TestPhaseASyncIgnorePreflightLeavesWorkspaceUntouched(t *testing.T) {
	repo := phaseARepo(t)
	when := time.Now().Add(-time.Hour).Truncate(time.Second)
	ignorePath := phaseAWrite(t, repo, ".scribli/syncignore", "cloud-rule", when)
	otherPath := phaseAWrite(t, repo, "other.txt", "snapshot", when)
	index := phaseAIndex(t, repo)
	ignore := phaseAFile(t, repo, index, "/.scribli/syncignore")
	other := phaseAFile(t, repo, index, "/other.txt")
	if err := os.WriteFile(ignorePath, []byte("local-rule"), 0644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(otherPath, []byte("local-data"), 0644); err != nil {
		t.Fatal(err)
	}
	lines, err := repo.readSyncIgnore(ignore)
	if err != nil || len(lines) != 1 || lines[0] != "cloud-rule" {
		t.Fatalf("read snapshot ignore: %v %v", lines, err)
	}
	_, chunkPath := repo.store.AbsPath(other.Chunks[0])
	if err = os.Remove(chunkPath); err != nil {
		t.Fatal(err)
	}
	if err = repo.restoreFiles(&MergeResult{Upserts: []*entity.File{ignore, other}}, nil); err == nil {
		t.Fatal("missing later chunk accepted")
	}
	for path, want := range map[string]string{ignorePath: "local-rule", otherPath: "local-data"} {
		if data, readErr := os.ReadFile(path); readErr != nil || string(data) != want {
			t.Fatalf("preflight changed %s: %q %v", path, data, readErr)
		}
	}
}

func TestPhaseACheckoutContentAndLockedLaterTarget(t *testing.T) {
	repo := phaseARepo(t)
	when := time.Now().Add(-time.Hour).Truncate(time.Second)
	a := phaseAWrite(t, repo, "a.txt", "old-a", when)
	b := phaseAWrite(t, repo, "b.txt", "old-b", when)
	index := phaseAIndex(t, repo)
	phaseAWrite(t, repo, "a.txt", "new-a", when)
	phaseAWrite(t, repo, "b.txt", "new-b", when)
	extra := phaseAWrite(t, repo, "extra.txt", "keep!", when)
	if err := os.Chmod(b, 0444); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(b, 0644) })
	if _, _, err := repo.Checkout(index.ID, nil); err == nil {
		t.Fatal("accepted read-only later target")
	}
	for path, want := range map[string]string{a: "new-a", b: "new-b", extra: "keep!"} {
		data, err := os.ReadFile(path)
		if err != nil || string(data) != want {
			t.Fatalf("preflight modified %s: %q, %v", path, data, err)
		}
	}
	if err := os.Chmod(b, 0644); err != nil {
		t.Fatal(err)
	}
	if _, _, err := repo.Checkout(index.ID, nil); err != nil {
		t.Fatal(err)
	}
	for path, want := range map[string]string{a: "old-a", b: "old-b"} {
		data, err := os.ReadFile(path)
		if err != nil || string(data) != want {
			t.Fatalf("equal-timestamp checkout of %s: %q, %v", path, data, err)
		}
	}
}

func TestPhaseACheckoutDuplicateAndDirectoryCollision(t *testing.T) {
	repo := phaseARepo(t)
	when := time.Now().Add(-time.Hour).Truncate(time.Second)
	phaseAWrite(t, repo, "doc.sy", "first", when)
	index := phaseAIndex(t, repo)
	first := phaseAFile(t, repo, index, "/doc.sy")
	for _, name := range []string{"doc.sy", "/doc.sy/child"} {
		second := entity.NewFile(name, first.Size, first.Updated)
		second.Chunks = first.Chunks
		if err := repo.checkoutBatch(repo.DataPath, []*entity.File{first, second}, nil, nil); err == nil {
			t.Errorf("accepted collision %q", name)
		}
	}
}

func TestPhaseACheckoutInvalidPathsAndRename(t *testing.T) {
	repo := phaseARepo(t)
	when := time.Now().Add(-time.Hour).Truncate(time.Second)
	path := phaseAWrite(t, repo, "safe.txt", "safe", when)
	index := phaseAIndex(t, repo)
	original := phaseAFile(t, repo, index, "/safe.txt")
	for _, name := range []string{"../escape", "/../escape", "C:/escape", `\\server\share`, `\\?\GLOBALROOT\x`, "//server/share", "/a/../b"} {
		file := entity.NewFile(name, original.Size, original.Updated)
		file.Chunks = original.Chunks
		if err := repo.checkoutBatch(repo.DataPath, []*entity.File{file}, nil, nil); err == nil {
			t.Errorf("accepted invalid path %q", name)
		}
	}
	if err := os.Chmod(path, 0444); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(path, 0644) })
	if err := repo.checkoutBatch(repo.DataPath, []*entity.File{original}, nil, nil); err == nil {
		t.Fatal("accepted read-only target")
	}
	if err := os.Chmod(path, 0644); err != nil {
		t.Fatal(err)
	}
	oldRename := renameCheckoutFile
	renameCheckoutFile = func(string, string) error { return errors.New("injected rename failure") }
	t.Cleanup(func() { renameCheckoutFile = oldRename })
	if err := repo.checkoutBatch(repo.DataPath, []*entity.File{original}, nil, nil); err == nil || !strings.Contains(err.Error(), "injected rename failure") {
		t.Fatalf("rename failure was not returned: %v", err)
	}
	if got, err := os.ReadFile(path); err != nil || string(got) != "safe" {
		t.Fatalf("rename failure changed data: %q %v", got, err)
	}
}

func TestPhaseARefSafetyAndRecovery(t *testing.T) {
	repo := phaseARepo(t)
	when := time.Now().Add(-time.Hour).Truncate(time.Second)
	phaseAWrite(t, repo, "safe.txt", "first", when)
	index := phaseAIndex(t, repo)
	if err := repo.AddTag(index.ID, "keep"); err != nil {
		t.Fatal(err)
	}
	keep := filepath.Join(repo.Path, "refs", "tags", "keep")
	if err := os.WriteFile(keep, []byte(" \n"+strings.ToUpper(index.ID)+"\n "), 0644); err != nil {
		t.Fatal(err)
	}
	if id, err := repo.GetTag("keep"); err != nil || id != index.ID {
		t.Fatalf("valid trimmed tag: %q %v", id, err)
	}
	latest := filepath.Join(repo.Path, "refs", "latest")
	if err := os.Remove(latest); err != nil {
		t.Fatal(err)
	}
	if recovered, err := repo.Latest(); err != nil || recovered.ID != index.ID {
		t.Fatalf("latest recovery: %v", err)
	}
	_, indexPath := repo.store.IndexAbsPath(index.ID)
	indexCache.Wait()
	if err := os.Remove(indexPath); err != nil {
		t.Fatal(err)
	}
	if recovered, err := repo.Latest(); err != nil || recovered.ID != index.ID {
		t.Fatalf("missing cached index recovery: %v", err)
	}
	if _, err := repo.Purge(context.Background(), strings.Repeat("z", 40)); err == nil {
		t.Fatal("purge accepted malformed retention ID")
	}
	tag := filepath.Join(repo.Path, "refs", "tags", "bad")
	if err := os.WriteFile(tag, []byte(strings.Repeat("z", 40)), 0644); err != nil {
		t.Fatal(err)
	}
	if _, err := repo.Purge(context.Background(), index.ID); err == nil {
		t.Fatal("purge accepted malformed ref")
	}
	if _, err := os.Stat(indexPath); err != nil {
		t.Fatalf("malformed ref pruned snapshot: %v", err)
	}
	if _, err := repo.GetTag("bad"); err == nil {
		t.Fatal("GetTag accepted malformed ref")
	}
	if _, err := repo.GetTagLogs(); err == nil {
		t.Fatal("GetTagLogs accepted malformed ref")
	}
	if err := os.WriteFile(latest, []byte(strings.Repeat("z", 40)), 0644); err != nil {
		t.Fatal(err)
	}
	if _, err := repo.Latest(); err == nil {
		t.Fatal("Latest accepted malformed ref")
	}
	if _, err := repo.Index("invalid latest", true, nil); err == nil {
		t.Fatal("Index reset a malformed latest ref")
	}
}

func TestPhaseAAddTagUsesPurgeLock(t *testing.T) {
	repo := phaseARepo(t)
	phaseAWrite(t, repo, "safe.txt", "first", time.Now().Add(-time.Hour))
	index := phaseAIndex(t, repo)
	lock.Lock()
	started := make(chan struct{})
	done := make(chan error, 1)
	go func() {
		close(started)
		done <- repo.AddTag(index.ID, "locked")
	}()
	<-started
	select {
	case err := <-done:
		lock.Unlock()
		t.Fatalf("tag bypassed repository lock: %v", err)
	default:
	}
	lock.Unlock()
	select {
	case err := <-done:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("tag did not finish after releasing lock")
	}
	if _, err := repo.Purge(context.Background(), index.ID); err != nil {
		t.Fatal(err)
	}
	if tagged, err := repo.GetTag("locked"); err != nil || tagged != index.ID {
		t.Fatalf("tag was not retained across purge: %q %v", tagged, err)
	}
}

func TestPhaseAMissingLatestIndexRecovery(t *testing.T) {
	repo := phaseARepo(t)
	phaseAWrite(t, repo, "safe.txt", "first", time.Now().Add(-time.Hour))
	index := phaseAIndex(t, repo)
	_, indexPath := repo.store.IndexAbsPath(index.ID)
	encoded, err := os.ReadFile(indexPath)
	if err != nil {
		t.Fatal(err)
	}
	indexCache.Del(repo.store.cacheKey(index.ID))
	indexCache.Wait()
	if err = os.Remove(indexPath); err != nil {
		t.Fatal(err)
	}
	if _, err = repo.Latest(); !errors.Is(err, ErrRepoFatal) {
		t.Fatalf("missing local latest reset repository: %v", err)
	}
	if _, err = repo.Purge(context.Background()); err == nil {
		t.Fatal("purge accepted missing latest index")
	}
	fake := &phaseACloud{path: "indexes/" + index.ID, data: encoded}
	repo.cloud = fake
	recovered, err := repo.Latest()
	if err != nil || recovered.ID != index.ID || fake.calls != 1 {
		t.Fatalf("cloud recovery: %+v %v calls=%d", recovered, err, fake.calls)
	}
	if _, err = os.Stat(indexPath); err != nil {
		t.Fatalf("recovered index not persisted: %v", err)
	}
	if err = os.Remove(indexPath); err != nil {
		t.Fatal(err)
	}
	if err = repo.UpdateLatest(index); err != nil {
		t.Fatalf("UpdateLatest did not restore index: %v", err)
	}
	if _, err = os.Stat(indexPath); err != nil {
		t.Fatalf("UpdateLatest left missing index: %v", err)
	}
}

func TestPhaseALostLatestAndIndexDoesNotReset(t *testing.T) {
	repo := phaseARepo(t)
	phaseAWrite(t, repo, "doc.sy", "first", time.Now().Add(-time.Hour))
	index := phaseAIndex(t, repo)
	file := phaseAFile(t, repo, index, "/doc.sy")
	_, object := repo.store.AbsPath(file.Chunks[0])
	_, indexPath := repo.store.IndexAbsPath(index.ID)
	if err := os.Remove(indexPath); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(filepath.Join(repo.Path, "refs", "latest")); err != nil {
		t.Fatal(err)
	}
	if _, err := repo.Index("must not reset", true, nil); !errors.Is(err, ErrRepoFatal) {
		t.Fatalf("lost latest and index reset repository: %v", err)
	}
	if _, err := repo.Purge(context.Background()); !errors.Is(err, ErrRepoFatal) {
		t.Fatalf("lost latest and index allowed purge: %v", err)
	}
	if _, err := os.Stat(object); err != nil {
		t.Fatalf("lost refs pruned snapshot data: %v", err)
	}
}

func TestPhaseACloudLockPropagatesReadFailure(t *testing.T) {
	repo := phaseARepo(t)
	fake := &phaseACloud{readErr: cloud.ErrWebDAVInvalidResponse}
	repo.cloud = fake
	if err := repo.lockCloud("device", nil); !errors.Is(err, cloud.ErrWebDAVInvalidResponse) {
		t.Fatalf("metadata error was swallowed: %v", err)
	}
	if fake.removes != 0 || fake.uploads != 0 {
		t.Fatalf("invalid metadata caused mutation: removes=%d uploads=%d", fake.removes, fake.uploads)
	}
}

func TestPhaseAConcurrentTagAndPurge(t *testing.T) {
	repo := phaseARepo(t)
	when := time.Now().Add(-time.Hour).Truncate(time.Second)
	phaseAWrite(t, repo, "doc.sy", "first", when)
	old := phaseAIndex(t, repo)
	phaseAWrite(t, repo, "doc.sy", "other", when)
	phaseAIndex(t, repo)
	start := make(chan struct{})
	tagDone := make(chan error, 1)
	purgeDone := make(chan error, 1)
	go func() {
		<-start
		tagDone <- repo.AddTag(old.ID, "raced")
	}()
	go func() {
		<-start
		_, err := repo.Purge(context.Background())
		purgeDone <- err
	}()
	close(start)
	var tagErr, purgeErr error
	select {
	case tagErr = <-tagDone:
	case <-time.After(10 * time.Second):
		t.Fatal("tag timed out")
	}
	select {
	case purgeErr = <-purgeDone:
	case <-time.After(10 * time.Second):
		t.Fatal("purge timed out")
	}
	if purgeErr != nil {
		t.Fatal(purgeErr)
	}
	if tagErr == nil {
		if id, err := repo.GetTag("raced"); err != nil || id != old.ID {
			t.Fatalf("successful tag disappeared: %q %v", id, err)
		}
		_, indexPath := repo.store.IndexAbsPath(old.ID)
		if _, err := os.Stat(indexPath); err != nil {
			t.Fatalf("purge removed a tagged snapshot: %v", err)
		}
	} else if _, err := repo.GetTag("raced"); err == nil {
		t.Fatal("failed tag created a reference")
	}
}

func TestPhaseAPurgeRejectsCheckIndexTraversal(t *testing.T) {
	repo := phaseARepo(t)
	when := time.Now().Add(-time.Hour).Truncate(time.Second)
	phaseAWrite(t, repo, "doc.sy", "first", when)
	old := phaseAIndex(t, repo)
	phaseAWrite(t, repo, "doc.sy", "other", when)
	phaseAIndex(t, repo)
	sentinel := filepath.Join(repo.Path, "sentinel")
	if err := os.WriteFile(sentinel, []byte("safe"), 0644); err != nil {
		t.Fatal(err)
	}
	checkDir := filepath.Join(repo.Path, "check", "indexes")
	if err := os.MkdirAll(checkDir, 0755); err != nil {
		t.Fatal(err)
	}
	check := &entity.CheckIndex{ID: "../../sentinel", IndexID: old.ID}
	data, err := json.Marshal(check)
	if err != nil {
		t.Fatal(err)
	}
	data = repo.store.compressEncoder.EncodeAll(data, nil)
	if err = os.WriteFile(filepath.Join(checkDir, strings.Repeat("a", 40)), data, 0644); err != nil {
		t.Fatal(err)
	}
	if _, err = repo.Purge(context.Background()); err != nil {
		t.Fatal(err)
	}
	if got, err := os.ReadFile(sentinel); err != nil || string(got) != "safe" {
		t.Fatalf("malformed check index removed data: %q %v", got, err)
	}
}

func TestPhaseACloudPurgeRejectsUnsafeReferences(t *testing.T) {
	for _, mode := range []string{"malformed", "missing", "index-error", "nil-index", "wrong-index", "invalid-file", "invalid-path", "shallow-tags", "shallow-objects"} {
		t.Run(mode, func(t *testing.T) {
			repo := phaseARepo(t)
			id := strings.Repeat("a", 40)
			object := strings.Repeat("b", 40)
			fake := &phaseAPurgeCloud{
				lists: map[string]map[string]*entity.ObjectInfo{
					"objects/": {object[:2] + "/" + object[2:]: {Size: 10}},
					"indexes/": {id: {}},
					"refs/":    {"latest": {Path: "latest"}},
				},
				refs:  map[string]string{"refs/latest": id},
				index: &entity.Index{ID: id},
			}
			switch mode {
			case "malformed":
				fake.refs["refs/latest"] = strings.Repeat("z", 40)
			case "missing":
				fake.lists["refs/"] = nil
			case "index-error":
				fake.indexErr = errors.New("index unreadable")
			case "nil-index":
				fake.index = nil
			case "wrong-index":
				fake.index.ID = strings.Repeat("c", 40)
			case "invalid-file":
				fake.index.Files = []string{strings.Repeat("z", 40)}
			case "invalid-path":
				fake.lists["refs/"] = map[string]*entity.ObjectInfo{"..": {Path: ".."}}
			case "shallow-tags":
				fake.lists["refs/"]["tags"] = &entity.ObjectInfo{Path: "tags"}
			case "shallow-objects":
				fake.lists["objects/"] = map[string]*entity.ObjectInfo{"ab": {Path: "ab"}}
			}
			repo.cloud = fake
			if _, err := repo.PurgeCloud(); err == nil {
				t.Fatal("unsafe cloud metadata allowed purge")
			}
			fake.mu.Lock()
			defer fake.mu.Unlock()
			for _, key := range fake.removed {
				if key != lockSyncKey {
					t.Fatalf("unsafe cloud purge removed %s", key)
				}
			}
		})
	}
}

func TestPhaseACloudPurgeRetainsValidReferences(t *testing.T) {
	repo := phaseARepo(t)
	phaseAWrite(t, repo, "doc.sy", "first", time.Now().Add(-time.Hour))
	index := phaseAIndex(t, repo)
	file := phaseAFile(t, repo, index, "/doc.sy")
	objects := map[string]*entity.ObjectInfo{}
	for _, id := range append([]string{file.ID}, file.Chunks...) {
		objects[id[:2]+"/"+id[2:]] = &entity.ObjectInfo{Size: 1}
	}
	fake := &phaseAPurgeCloud{
		lists: map[string]map[string]*entity.ObjectInfo{
			"objects/": objects,
			"indexes/": {index.ID: {}},
			"refs/":    {"latest": {Path: "latest"}},
		},
		refs:  map[string]string{"refs/latest": " \n" + strings.ToUpper(index.ID) + "\n"},
		index: index,
	}
	repo.cloud = fake
	stat, err := repo.PurgeCloud()
	if err != nil || stat == nil || stat.Indexes != 0 || stat.Objects != 0 {
		t.Fatalf("valid cloud refs: %+v %v", stat, err)
	}
	for _, key := range fake.removed {
		if key != lockSyncKey {
			t.Fatalf("removed referenced object %s", key)
		}
	}
}

func TestPhaseACloudLatestRejectsMalformedAndMismatchedIDs(t *testing.T) {
	repo := phaseARepo(t)
	fake := &phaseACloud{path: "refs/latest", data: []byte(strings.Repeat("z", 40))}
	repo.cloud = fake
	if _, _, err := repo.downloadCloudLatest(nil); !errors.Is(err, ErrRepoFatal) || fake.calls != 1 {
		t.Fatalf("malformed cloud latest accepted: %v", err)
	}
	requested := strings.Repeat("a", 40)
	data, err := json.Marshal(&entity.Index{ID: strings.Repeat("b", 40)})
	if err != nil {
		t.Fatal(err)
	}
	fake.path = "indexes/" + requested
	fake.data = repo.store.compressEncoder.EncodeAll(data, nil)
	if _, _, err = repo.downloadCloudIndex(requested, nil); err == nil {
		t.Fatal("accepted mismatched cloud index ID")
	}
}

func TestPhaseACloudSequenceRefsAreNotDeletedWhenMalformed(t *testing.T) {
	repo := phaseARepo(t)
	id := strings.Repeat("a", 40)
	valid := "latest-1-" + id
	fake := &phaseAPurgeCloud{lists: map[string]map[string]*entity.ObjectInfo{
		"refs/": {
			"latest-bad":   {Path: "latest-bad"},
			"latest-2-bad": {Path: "latest-2-bad"},
			valid:          {Path: valid},
		},
	}}
	repo.cloud = fake
	got, number, refs, listErr := repo.getSeqNumLatest()
	if listErr != nil {
		t.Fatal(listErr)
	}
	if got != id || number != 1 || len(refs) != 1 || len(fake.removed) != 0 {
		t.Fatalf("sequence scan: id=%q number=%d refs=%v removed=%v", got, number, refs, fake.removed)
	}
}
