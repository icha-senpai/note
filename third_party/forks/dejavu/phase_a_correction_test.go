package dejavu

import (
	"bytes"
	"context"
	"errors"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/icha-senpai/note/third_party/forks/dejavu/cloud"
	"github.com/icha-senpai/note/third_party/forks/dejavu/entity"
	"github.com/icha-senpai/note/third_party/forks/dejavu/util"
	"github.com/studio-b12/gowebdav"
	dav "golang.org/x/net/webdav"
)

func TestPhaseACheckoutNonAdjacentAncestorCollision(t *testing.T) {
	repo := phaseARepo(t)
	data := []byte("content")
	chunk := &entity.Chunk{ID: util.Hash(data), Data: data}
	if err := repo.store.PutChunk(chunk); err != nil {
		t.Fatal(err)
	}
	var files []*entity.File
	for _, name := range []string{"/a", "/a-b", "/a/c"} {
		file := entity.NewFile(name, int64(len(data)), time.Now().UnixMilli())
		file.Chunks = []string{chunk.ID}
		if err := repo.store.PutFile(file); err != nil {
			t.Fatal(err)
		}
		files = append(files, file)
	}
	sentinel := filepath.Join(repo.DataPath, "sentinel")
	if err := os.WriteFile(sentinel, []byte("safe"), 0644); err != nil {
		t.Fatal(err)
	}
	rename := renameCheckoutFile
	var calls int
	renameCheckoutFile = func(string, string) error {
		calls++
		return errors.New("unexpected rename")
	}
	defer func() { renameCheckoutFile = rename }()
	for _, order := range [][3]int{{0, 1, 2}, {0, 2, 1}, {1, 0, 2}, {1, 2, 0}, {2, 0, 1}, {2, 1, 0}} {
		batch := []*entity.File{files[order[0]], files[order[1]], files[order[2]]}
		if _, err := repo.validateCheckoutFiles(repo.DataPath, batch); err == nil {
			t.Fatalf("accepted conflicting paths in order %v", order)
		}
		if err := repo.checkoutBatch(repo.DataPath, batch, nil, nil); err == nil {
			t.Fatalf("published conflicting paths in order %v", order)
		}
		if calls != 0 {
			t.Fatalf("attempted %d renames", calls)
		}
		got, err := os.ReadFile(sentinel)
		if err != nil || string(got) != "safe" {
			t.Fatalf("changed unrelated working target: %q %v", got, err)
		}
	}
}

func TestPhaseARecoverLatestOnlyRejectsTiedMaximum(t *testing.T) {
	for _, tiedMaximum := range []bool{false, true} {
		t.Run(map[bool]string{false: "older-tie", true: "newest-tie"}[tiedMaximum], func(t *testing.T) {
			repo := phaseARepo(t)
			var indexes []*entity.Index
			for i, name := range []string{"a", "b", "c"} {
				created := int64(10)
				if i == 2 || (tiedMaximum && i == 1) {
					created = 20
				}
				index := &entity.Index{ID: strings.Repeat(name, 40), Created: created}
				if err := repo.store.PutIndex(index); err != nil {
					t.Fatal(err)
				}
				indexes = append(indexes, index)
			}
			sentinel := filepath.Join(repo.Path, "objects", "sentinel")
			if err := os.MkdirAll(filepath.Dir(sentinel), 0755); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(sentinel, []byte("safe"), 0644); err != nil {
				t.Fatal(err)
			}
			saved := make(map[string][]byte)
			for _, index := range indexes {
				_, name := repo.store.IndexAbsPath(index.ID)
				data, err := os.ReadFile(name)
				if err != nil {
					t.Fatal(err)
				}
				saved[name] = data
			}
			got, err := repo.Latest()
			if !tiedMaximum {
				if err != nil || got.ID != indexes[2].ID {
					t.Fatalf("did not recover unique maximum: %+v %v", got, err)
				}
				return
			}
			if err == nil {
				t.Fatal("accepted equally timed latest indexes")
			}
			if _, err = os.Stat(filepath.Join(repo.Path, "refs", "latest")); !errors.Is(err, os.ErrNotExist) {
				t.Fatalf("published ambiguous latest: %v", err)
			}
			for name, want := range saved {
				if data, readErr := os.ReadFile(name); readErr != nil || !bytes.Equal(data, want) {
					t.Fatalf("changed index %s: %v", name, readErr)
				}
			}
			if data, readErr := os.ReadFile(sentinel); readErr != nil || string(data) != "safe" {
				t.Fatalf("changed object: %q %v", data, readErr)
			}
		})
	}
}

func TestPhaseAFileMetadataCacheIsolationAndCopies(t *testing.T) {
	repo := phaseARepo(t)
	phaseAWrite(t, repo, "doc.sy", "first", time.Now().Add(-time.Hour))
	index := phaseAIndex(t, repo)
	id := index.Files[0]
	fileCache.Clear()
	originalRead := readFileMetadata
	var reads atomic.Int32
	readFileMetadata = func(name string) ([]byte, error) {
		reads.Add(1)
		return os.ReadFile(name)
	}
	defer func() { readFileMetadata = originalRead }()
	files, err := repo.GetFiles(index)
	if err != nil || len(files) != 1 {
		t.Fatalf("first read: %v", err)
	}
	fileCache.Wait()
	originalPath, originalChunk := files[0].Path, files[0].Chunks[0]
	files[0].Path = "/poison"
	files[0].Chunks[0] = strings.Repeat("f", 40)
	cached, err := repo.GetFiles(index)
	if err != nil || cached[0].Path != originalPath || cached[0].Chunks[0] != originalChunk || reads.Load() != 1 {
		t.Fatalf("cached read was mutable or reread: %+v reads=%d err=%v", cached, reads.Load(), err)
	}
	otherKey := bytes.Repeat([]byte{9}, len(repo.store.AesKey))
	otherKeyStore, err := NewStore(repo.Path, otherKey)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = otherKeyStore.GetFile(id); err == nil {
		t.Fatal("cache leaked metadata across encryption keys")
	}
	other := phaseARepo(t)
	otherFile := *cached[0]
	otherFile.Size++
	otherFile.Chunks = append([]string(nil), cached[0].Chunks...)
	if err = other.store.PutFile(&otherFile); err != nil {
		t.Fatal(err)
	}
	otherCached, err := other.store.GetFile(id)
	if err != nil || otherCached.Size != otherFile.Size {
		t.Fatalf("cache leaked metadata across repositories: %+v %v", otherCached, err)
	}
}

func TestPhaseAWarmFileCacheCannotHideCorruption(t *testing.T) {
	repo := phaseARepo(t)
	working := phaseAWrite(t, repo, "doc.sy", "first", time.Now().Add(-time.Hour))
	index := phaseAIndex(t, repo)
	file, err := repo.GetFile(index.Files[0])
	if err != nil {
		t.Fatal(err)
	}
	fileCache.Wait()
	_, object := repo.store.AbsPath(file.ID)
	encoded, err := os.ReadFile(object)
	if err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(object)
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(object, bytes.Repeat([]byte{0x55}, len(encoded)), 0644); err != nil {
		t.Fatal(err)
	}
	if err = os.Chtimes(object, info.ModTime(), info.ModTime()); err != nil {
		t.Fatal(err)
	}
	if _, err = repo.GetFile(file.ID); err != nil {
		t.Fatalf("fixture did not retain warm cache entry: %v", err)
	}
	if _, err = repo.IndexWithOptions("backup", true, nil, IndexOptions{FullCheck: true}); err == nil {
		t.Fatal("full-check backup trusted corrupt cached metadata")
	}
	if err = repo.ValidateCheckoutFile(file); err == nil {
		t.Fatal("restore trusted corrupt cached metadata")
	}
	if _, err = repo.Purge(context.Background()); err == nil {
		t.Fatal("local purge trusted corrupt cached metadata")
	}
	if got, err := os.ReadFile(working); err != nil || string(got) != "first" {
		t.Fatalf("failed operations changed working file: %q %v", got, err)
	}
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
		refs: map[string]string{"refs/latest": index.ID}, index: index,
	}
	repo.cloud = fake
	if _, err = repo.PurgeCloud(); err == nil {
		t.Fatal("cloud purge trusted corrupt cached metadata")
	}
	for _, key := range fake.removed {
		if key != lockSyncKey {
			t.Fatalf("cloud purge removed %s", key)
		}
	}
}

func TestPhaseAOrdinaryIndexAvoidsChunkBodyReads(t *testing.T) {
	repo := phaseARepo(t)
	phaseAWrite(t, repo, "doc.sy", "first", time.Now().Add(-time.Hour))
	index := phaseAIndex(t, repo)
	file := phaseAFile(t, repo, index, "/doc.sy")
	originalRead := readChunkObject
	var reads atomic.Int32
	readChunkObject = func(name string) ([]byte, error) {
		reads.Add(1)
		return os.ReadFile(name)
	}
	defer func() { readChunkObject = originalRead }()
	for _, check := range []bool{false, true} {
		if _, err := repo.Index("ordinary", check, nil); err != nil || reads.Load() != 0 {
			t.Fatalf("ordinary index check=%v read %d chunk bodies: %v", check, reads.Load(), err)
		}
	}
	if _, err := repo.IndexWithOptions("full", true, nil, IndexOptions{FullCheck: true}); err != nil || reads.Load() == 0 {
		t.Fatalf("full check did not validate chunks: reads=%d err=%v", reads.Load(), err)
	}
	_, object := repo.store.AbsPath(file.Chunks[0])
	if err := os.WriteFile(object, []byte("corrupt"), 0644); err != nil {
		t.Fatal(err)
	}
	if _, err := repo.IndexWithOptions("full", true, nil, IndexOptions{FullCheck: true}); err == nil {
		t.Fatal("full check accepted a corrupt chunk")
	}
	if err := os.Remove(object); err != nil {
		t.Fatal(err)
	}
	if _, err := repo.Index("missing", true, nil); err == nil {
		t.Fatal("ordinary chunk check accepted a missing chunk")
	}
	if _, err := repo.IndexWithOptions("full", true, nil, IndexOptions{FullCheck: true}); err == nil {
		t.Fatal("full check accepted a missing chunk")
	}
}

func phaseAMirrorSnapshot(t *testing.T, source, destination string) {
	t.Helper()
	for _, dir := range []string{"indexes", "objects", "refs"} {
		err := filepath.WalkDir(filepath.Join(source, dir), func(name string, entry fs.DirEntry, walkErr error) error {
			if walkErr != nil {
				return walkErr
			}
			relative, relErr := filepath.Rel(source, name)
			if relErr != nil {
				return relErr
			}
			target := filepath.Join(destination, relative)
			if entry.IsDir() {
				return os.MkdirAll(target, 0755)
			}
			data, readErr := os.ReadFile(name)
			if readErr != nil {
				return readErr
			}
			return os.WriteFile(target, data, 0644)
		})
		if err != nil {
			t.Fatal(err)
		}
	}
}

func TestPhaseACloudPurgeRecursiveProviders(t *testing.T) {
	for _, provider := range []string{"local", "webdav", "webdav-nested-failure"} {
		t.Run(provider, func(t *testing.T) {
			repo := phaseARepo(t)
			when := time.Now().Add(-time.Hour).Truncate(time.Second)
			var indexes []*entity.Index
			var files []*entity.File
			for _, content := range []string{"first", "other", "third"} {
				phaseAWrite(t, repo, "doc.sy", content, when)
				index := phaseAIndex(t, repo)
				indexes = append(indexes, index)
				files = append(files, phaseAFile(t, repo, index, "/doc.sy"))
			}
			if err := repo.AddTag(indexes[0].ID, "keep"); err != nil {
				t.Fatal(err)
			}
			remoteRoot := t.TempDir()
			remote := filepath.Join(remoteRoot, "main")
			if provider != "local" {
				remote = filepath.Join(remote, "scribli", "repo")
			}
			phaseAMirrorSnapshot(t, repo.Path, remote)
			extra := strings.Repeat("e", 40)
			extraPath := filepath.Join(remote, "objects", extra[:2], extra[2:])
			if err := os.MkdirAll(filepath.Dir(extraPath), 0755); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(extraPath, []byte("unused"), 0644); err != nil {
				t.Fatal(err)
			}
			paths := []string{extraPath}
			for i, index := range indexes {
				paths = append(paths, filepath.Join(remote, "indexes", index.ID))
				for _, id := range append([]string{files[i].ID}, files[i].Chunks...) {
					paths = append(paths, filepath.Join(remote, "objects", id[:2], id[2:]))
				}
			}
			before := map[string][]byte{}
			for _, name := range paths {
				data, err := os.ReadFile(name)
				if err != nil {
					t.Fatal(err)
				}
				before[name] = data
			}
			for _, file := range []*entity.File{files[0], files[2]} {
				for _, id := range file.Chunks {
					_, name := repo.store.AbsPath(id)
					if err := os.Remove(name); err != nil {
						t.Fatal(err)
					}
				}
			}
			var deletes atomic.Int32
			if provider == "local" {
				repo.cloud = cloud.NewLocal(&cloud.BaseCloud{Conf: &cloud.Conf{
					Dir: "main", RepoPath: repo.Path, Local: &cloud.ConfLocal{Endpoint: remoteRoot, ConcurrentReqs: 1},
				}})
			} else {
				handler := &dav.Handler{FileSystem: dav.Dir(remoteRoot), LockSystem: dav.NewMemLS()}
				server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					if provider == "webdav-nested-failure" && r.Method == "PROPFIND" && strings.HasSuffix(r.URL.Path, "/refs/tags/") {
						http.Error(w, "injected", http.StatusForbidden)
						return
					}
					if r.Method == "DELETE" && (strings.Contains(r.URL.Path, "/indexes/") || strings.Contains(r.URL.Path, "/objects/")) {
						deletes.Add(1)
					}
					handler.ServeHTTP(w, r)
				}))
				t.Cleanup(server.Close)
				repo.cloud = cloud.NewWebDAV(&cloud.BaseCloud{Conf: &cloud.Conf{
					Dir: "main", RepoPath: repo.Path, WebDAV: &cloud.ConfWebDAV{ConcurrentReqs: 1},
				}}, gowebdav.NewClient(server.URL, "", ""))
			}
			stat, err := repo.PurgeCloud()
			if provider == "webdav-nested-failure" {
				if err == nil || deletes.Load() != 0 {
					t.Fatalf("nested listing failure allowed deletion: %+v %v deletes=%d", stat, err, deletes.Load())
				}
				for name, want := range before {
					if got, readErr := os.ReadFile(name); readErr != nil || !bytes.Equal(got, want) {
						t.Fatalf("failed listing changed %s: %v", name, readErr)
					}
				}
				return
			}
			if err != nil || stat == nil || stat.Indexes != 1 || stat.Objects < 3 {
				t.Fatalf("recursive purge: %+v %v", stat, err)
			}
			for _, i := range []int{0, 2} {
				protected := []string{filepath.Join(remote, "indexes", indexes[i].ID)}
				for _, id := range append([]string{files[i].ID}, files[i].Chunks...) {
					protected = append(protected, filepath.Join(remote, "objects", id[:2], id[2:]))
				}
				for _, name := range protected {
					if got, readErr := os.ReadFile(name); readErr != nil || !bytes.Equal(got, before[name]) {
						t.Fatalf("referenced data changed %s: %v", name, readErr)
					}
				}
			}
			removed := []string{extraPath, filepath.Join(remote, "indexes", indexes[1].ID)}
			for _, id := range append([]string{files[1].ID}, files[1].Chunks...) {
				removed = append(removed, filepath.Join(remote, "objects", id[:2], id[2:]))
			}
			for _, name := range removed {
				if _, statErr := os.Stat(name); !errors.Is(statErr, os.ErrNotExist) {
					t.Fatalf("unreferenced data not removed %s: %v", name, statErr)
				}
			}
		})
	}
}
