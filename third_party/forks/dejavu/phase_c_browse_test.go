package dejavu

import (
	"bytes"
	"errors"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/icha-senpai/note/third_party/forks/dejavu/entity"
	"github.com/icha-senpai/note/third_party/forks/dejavu/util"
)

func phaseCIndex(t *testing.T, repo *Repo, number int, created time.Time, files ...string) *entity.Index {
	t.Helper()
	index := &entity.Index{ID: fmt.Sprintf("%040x", number), Created: created.UnixMilli(), Files: files, Count: len(files)}
	if err := repo.store.PutIndex(index); err != nil {
		t.Fatal(err)
	}
	return index
}

func TestPhaseCBrowseBeforeFirstSnapshot(t *testing.T) {
	repo := phaseARepo(t)
	if logs, pages, total, err := repo.GetIndexLogs(1, 32); err != nil || len(logs)+pages+total != 0 {
		t.Fatal("expected an empty snapshot list", logs, pages, total, err)
	}
	if files, _, total, pages, err := repo.SearchFile("notes", 1, 32); err != nil || len(files)+pages+total != 0 {
		t.Fatal("expected an empty file search", files, pages, total, err)
	}
	if err := os.MkdirAll(filepath.Join(repo.Path, "refs"), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(repo.Path, "refs", "latest"), []byte(strings.Repeat("a", 40)), 0644); err != nil {
		t.Fatal(err)
	}
	if _, _, _, err := repo.GetIndexLogs(1, 32); !errors.Is(err, ErrRepoFatal) {
		t.Fatal("missing index for existing snapshots must not look empty", err)
	}
}

func TestPhaseCBrowseFilteringPaging(t *testing.T) {
	repo := phaseARepo(t)
	included := time.Date(2026, 3, 8, 12, 0, 0, 0, time.UTC)
	excluded := included.AddDate(0, 0, 1)
	sameMtime := time.Date(2020, 1, 1, 0, 0, 0, 0, time.UTC)
	for i := 1; i <= 40; i++ {
		created := included
		if i > 33 {
			created = excluded
		}
		index := phaseCIndex(t, repo, i, created)
		_, file := repo.store.IndexAbsPath(index.ID)
		if err := os.Chtimes(file, sameMtime, sameMtime); err != nil {
			t.Fatal(err)
		}
	}
	indexDir := filepath.Join(repo.Path, "indexes")
	if err := os.WriteFile(filepath.Join(indexDir, strings.Repeat("z", 40)), []byte("not an index"), 0644); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(filepath.Join(indexDir, strings.Repeat("a", 40)), 0755); err != nil {
		t.Fatal(err)
	}
	filter := IndexFilter(func(index *entity.Index) bool { return index.Created == included.UnixMilli() })
	first, total, pages, err := repo.GetIndexes(1, 32, nil, filter)
	if err != nil || total != 33 || pages != 2 || len(first) != 32 {
		t.Fatalf("first page: len=%d total=%d pages=%d err=%v", len(first), total, pages, err)
	}
	for i, index := range first {
		if index.ID != fmt.Sprintf("%040x", i+1) {
			t.Fatalf("tie order [%d] = %s", i, index.ID)
		}
	}
	second, total, pages, err := repo.GetIndexes(2, 32, filter)
	if err != nil || total != 33 || pages != 2 || len(second) != 1 || second[0].ID != fmt.Sprintf("%040x", 33) {
		t.Fatalf("second page: %+v total=%d pages=%d err=%v", second, total, pages, err)
	}
	var selected []string
	total, pages, err = repo.GetIndexesIter(1, 32, func(index *entity.Index) error {
		selected = append(selected, index.ID)
		return nil
	}, filter, nil, func(index *entity.Index) bool { return strings.HasSuffix(index.ID, "1") })
	if err != nil || total != 3 || pages != 1 || len(selected) != 3 ||
		selected[0] != fmt.Sprintf("%040x", 1) || selected[1] != fmt.Sprintf("%040x", 17) || selected[2] != fmt.Sprintf("%040x", 33) {
		t.Fatalf("combined index filters: selected=%v total=%d pages=%d err=%v", selected, total, pages, err)
	}
	empty, total, pages, err := repo.GetIndexes(math.MaxInt, math.MaxInt, filter)
	if err != nil || total != 33 || pages != 1 || len(empty) != 0 {
		t.Fatalf("large page: len=%d total=%d pages=%d err=%v", len(empty), total, pages, err)
	}
	all, total, pages, err := repo.GetIndexes(1, math.MaxInt, nil)
	if err != nil || total != 40 || pages != 1 || len(all) != 40 {
		t.Fatalf("unfiltered large size: len=%d total=%d pages=%d err=%v", len(all), total, pages, err)
	}
	none, total, pages, err := repo.GetIndexes(1, 32, func(*entity.Index) bool { return false })
	if err != nil || total != 0 || pages != 0 || len(none) != 0 {
		t.Fatalf("zero matches: len=%d total=%d pages=%d err=%v", len(none), total, pages, err)
	}
	logs, pages, total, err := repo.GetIndexLogs(2, 32, filter)
	if err != nil || total != 33 || pages != 2 || len(logs) != 1 {
		t.Fatalf("filtered logs: len=%d total=%d pages=%d err=%v", len(logs), total, pages, err)
	}
	lastIndex := phaseCIndex(t, repo, 33, included, strings.Repeat("b", 40))
	_, lastPath := repo.store.IndexAbsPath(lastIndex.ID)
	if err = os.Chtimes(lastPath, sameMtime, sameMtime); err != nil {
		t.Fatal(err)
	}
	if _, _, _, err = repo.GetIndexLogs(1, 32, filter); err != nil {
		t.Fatalf("first page unnecessarily read later file metadata: %v", err)
	}
	if _, _, _, err = repo.GetIndexLogs(2, 32, filter); err == nil {
		t.Fatal("selected page ignored missing file metadata")
	}
	_, corrupt := repo.store.IndexAbsPath(fmt.Sprintf("%040x", 40))
	if err = os.WriteFile(corrupt, []byte("corrupt"), 0644); err != nil {
		t.Fatal(err)
	}
	if err = os.Chtimes(corrupt, sameMtime, sameMtime); err != nil {
		t.Fatal(err)
	}
	if _, _, _, err = repo.GetIndexes(1, 32, filter); err == nil {
		t.Fatal("filtered browsing ignored corrupt metadata outside requested page")
	}
	if _, _, _, err = repo.GetIndexes(1, 32); err != nil {
		t.Fatalf("unfiltered first page loaded a later corrupt candidate: %v", err)
	}
}

func TestPhaseCSearchFiltersBeforeDedup(t *testing.T) {
	repo := phaseARepo(t)
	included := time.Date(2026, 3, 8, 12, 0, 0, 0, time.UTC)
	older := entity.NewFile("/O'Brien.txt", 2, included.Add(-time.Hour).UnixMilli())
	newer := entity.NewFile("/O'Brien.txt", 2, included.UnixMilli())
	tied := entity.NewFile("/O'Brien-other.txt", 2, included.UnixMilli())
	for _, file := range []*entity.File{older, newer, tied} {
		if err := repo.store.PutFile(file); err != nil {
			t.Fatal(err)
		}
	}
	oldIndex := phaseCIndex(t, repo, 1, included.Add(-time.Hour), older.ID)
	inIndex := phaseCIndex(t, repo, 2, included, older.ID, newer.ID, tied.ID)
	phaseCIndex(t, repo, 3, included.AddDate(0, 0, 1), older.ID)
	filter := IndexFilter(func(index *entity.Index) bool {
		return time.UnixMilli(index.Created).UTC().Format("2006-01-02") == "2026-03-08"
	})
	files, indexes, total, pages, err := repo.SearchFile("o'brien", 1, 32, filter)
	if err != nil || total != 3 || pages != 1 || len(files) != 3 {
		t.Fatalf("search: %v indexes=%v total=%d pages=%d err=%v", files, indexes, total, pages, err)
	}
	if files[0].ID > files[1].ID || files[2].ID != older.ID ||
		indexes[older.ID] != inIndex.ID || indexes[newer.ID] != inIndex.ID || indexes[tied.ID] != inIndex.ID {
		t.Fatalf("search order or source index: files=%v indexes=%v old=%s", files, indexes, oldIndex.ID)
	}
	_, indexes, total, _, err = repo.SearchFile("o'brien", 1, math.MaxInt)
	if err != nil || total != 3 || indexes[older.ID] == inIndex.ID {
		t.Fatalf("unfiltered search did not retain newer source: indexes=%v total=%d err=%v", indexes, total, err)
	}
	empty, _, total, pages, err := repo.SearchFile("o'brien", math.MaxInt, math.MaxInt, filter)
	if err != nil || len(empty) != 0 || total != 3 || pages != 1 {
		t.Fatalf("search large page: len=%d total=%d pages=%d err=%v", len(empty), total, pages, err)
	}
}

func TestPhaseCTagsUseSnapshotCreated(t *testing.T) {
	repo := phaseARepo(t)
	date := time.Date(2026, 3, 8, 12, 0, 0, 0, time.UTC)
	in := phaseCIndex(t, repo, 1, date)
	out := phaseCIndex(t, repo, 2, date.AddDate(0, 0, 1), strings.Repeat("b", 40))
	dir := filepath.Join(repo.Path, "refs", "tags")
	if err := os.MkdirAll(dir, 0755); err != nil {
		t.Fatal(err)
	}
	for name, id := range map[string]string{"alpha": in.ID, "beta": in.ID, "outside": out.ID} {
		tag := filepath.Join(dir, name)
		if err := os.WriteFile(tag, []byte(id), 0644); err != nil {
			t.Fatal(err)
		}
		mtime := date.AddDate(-2, 0, 0)
		if err := os.Chtimes(tag, mtime, mtime); err != nil {
			t.Fatal(err)
		}
	}
	logs, err := repo.GetTagLogs(func(index *entity.Index) bool { return index.Created == date.UnixMilli() })
	if err != nil || len(logs) != 2 || logs[0].ID != in.ID || logs[1].ID != in.ID || logs[0].Tag == logs[1].Tag {
		t.Fatalf("filtered shared tags = %+v err=%v", logs, err)
	}
	if _, err = repo.GetTagLogs(); err == nil {
		t.Fatal("unfiltered tags ignored missing file metadata")
	}
}

func TestPhaseCTagReadWaitsForMutation(t *testing.T) {
	repo := phaseARepo(t)
	index := phaseCIndex(t, repo, 1, time.Now())
	if err := repo.AddTag(index.ID, "tag"); err != nil {
		t.Fatal(err)
	}
	lock.Lock()
	done := make(chan error, 1)
	go func() {
		_, err := repo.GetTagLogs()
		done <- err
	}()
	select {
	case err := <-done:
		lock.Unlock()
		t.Fatalf("tag read bypassed mutation lock: %v", err)
	case <-time.After(30 * time.Millisecond):
	}
	lock.Unlock()
	if err := <-done; err != nil {
		t.Fatal(err)
	}
}

func TestPhaseCTagRemovePathBoundary(t *testing.T) {
	repo := phaseARepo(t)
	tagDir := filepath.Join(repo.Path, "refs", "tags")
	if err := os.MkdirAll(tagDir, 0755); err != nil {
		t.Fatal(err)
	}
	latest := filepath.Join(repo.Path, "refs", "latest")
	outside := filepath.Join(filepath.Dir(filepath.Clean(repo.Path)), "outside.txt")
	latestData := []byte("latest snapshot reference")
	outsideData := []byte("outside sentinel")
	if err := os.WriteFile(latest, latestData, 0644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(outside, outsideData, 0644); err != nil {
		t.Fatal(err)
	}
	index := phaseCIndex(t, repo, 1, time.Now())
	if err := repo.AddTag(index.ID, "ordinary"); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(tagDir, "O'Brien"), []byte(index.ID), 0644); err != nil {
		t.Fatal(err)
	}
	invalid := []string{
		"", ".", "..", "...", "   ", ". ", "..  ", " . .. ",
		"../latest", `..\latest`, "nested/name", `nested\name`,
		"../../../outside.txt", `..\..\..\outside.txt`, outside,
		"C:relative", `C:\absolute`, "tag:stream", "bad\x00tag",
	}
	for _, tag := range invalid {
		if err := repo.RemoveTag(tag); err == nil || err.Error() != "invalid tag name" {
			t.Errorf("RemoveTag(%q) = %v", tag, err)
		}
		for _, sentinel := range []struct {
			path string
			want []byte
		}{{latest, latestData}, {outside, outsideData}} {
			got, err := os.ReadFile(sentinel.path)
			if err != nil || !bytes.Equal(got, sentinel.want) {
				t.Fatalf("RemoveTag(%q) changed %s: %q, %v", tag, sentinel.path, got, err)
			}
		}
	}
	for _, tag := range []string{"ordinary", "O'Brien"} {
		if err := repo.RemoveTag(tag); err != nil {
			t.Fatalf("remove valid tag %q: %v", tag, err)
		}
		if _, err := os.Stat(filepath.Join(tagDir, tag)); !os.IsNotExist(err) {
			t.Fatalf("valid tag %q remains: %v", tag, err)
		}
	}
	if err := repo.RemoveTag("missing-valid-tag"); err != nil {
		t.Fatalf("missing tag should be a no-op: %v", err)
	}
}

func TestPhaseCSearchReadFailures(t *testing.T) {
	t.Run("metadata", func(t *testing.T) {
		repo := phaseARepo(t)
		phaseCIndex(t, repo, 1, time.Now(), strings.Repeat("b", 40))
		if _, _, _, _, err := repo.SearchFile("x", 1, 32); err == nil {
			t.Fatal("missing file metadata was ignored")
		}
		if _, _, _, err := repo.GetIndexLogs(1, 32); err == nil {
			t.Fatal("missing file metadata was ignored in snapshot log")
		}
	})
	t.Run("chunk", func(t *testing.T) {
		repo := phaseARepo(t)
		file := entity.NewFile("/note.sy", 1, time.Now().UnixMilli())
		file.Chunks = []string{strings.Repeat("c", 40)}
		if err := repo.store.PutFile(file); err != nil {
			t.Fatal(err)
		}
		phaseCIndex(t, repo, 1, time.Now(), file.ID)
		if _, _, _, _, err := repo.SearchFile("x", 1, 32); err == nil {
			t.Fatal("missing document chunk was ignored")
		}
	})
}

func TestPhaseCSearchDocumentTitle(t *testing.T) {
	repo := phaseARepo(t)
	data := []byte(`{"Properties":{"title":"O'Brien draft"}}`)
	chunk := &entity.Chunk{ID: util.Hash(data), Data: data}
	if err := repo.store.PutChunk(chunk); err != nil {
		t.Fatal(err)
	}
	file := entity.NewFile("/20260308000000-abcdefg.sy", int64(len(data)), time.Now().UnixMilli())
	file.Chunks = []string{chunk.ID}
	if err := repo.store.PutFile(file); err != nil {
		t.Fatal(err)
	}
	index := phaseCIndex(t, repo, 1, time.Now(), file.ID)
	files, indexes, total, _, err := repo.SearchFile("o'brien", 1, 32, func(item *entity.Index) bool { return item.ID == index.ID })
	if err != nil || total != 1 || len(files) != 1 || files[0].ID != file.ID || indexes[file.ID] != index.ID {
		t.Fatalf("document title search: files=%v indexes=%v total=%d err=%v", files, indexes, total, err)
	}
}
