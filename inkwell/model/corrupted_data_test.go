package model

import (
	"errors"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/icha-senpai/note/inkwell/util"
	"github.com/icha-senpai/note/third_party/forks/filelock"
)

func TestMoveCorruptedDataUnique(t *testing.T) {
	root := t.TempDir()
	oldWorkspace := util.WorkspaceDir
	util.WorkspaceDir = root
	t.Cleanup(func() { util.WorkspaceDir = oldWorkspace })
	box := &Box{ID: "box"}
	source := filepath.Join(root, "doc.sy")
	fixedTime := time.Date(2026, 1, 2, 3, 4, 5, 0, time.Local)
	now := func() time.Time { return fixedTime }
	for _, data := range []string{"first", "second"} {
		if err := os.WriteFile(source, []byte(data), 0600); err != nil {
			t.Fatal(err)
		}
		box.moveCorruptedDataWithCopy(source, filelock.Copy, now)
	}
	const concurrent = 8
	var wg sync.WaitGroup
	expected := make(map[string]string, concurrent)
	for i := 0; i < concurrent; i++ {
		path := filepath.Join(root, "doc-"+string(rune('a'+i))+".sy")
		expected[filepath.Base(path)] = path
		if err := os.WriteFile(path, []byte(path), 0600); err != nil {
			t.Fatal(err)
		}
		wg.Add(1)
		go func() {
			defer wg.Done()
			box.moveCorruptedDataWithCopy(path, filelock.Copy, now)
		}()
	}
	wg.Wait()
	entries, err := os.ReadDir(filepath.Join(root, "corrupted"))
	if err != nil || len(entries) != concurrent+2 {
		t.Fatalf("backup directories: %d, %v", len(entries), err)
	}
	var versions []string
	for _, entry := range entries {
		if !strings.HasPrefix(entry.Name(), fixedTime.Format("2006-01-02-150405")+"-doc-") {
			t.Fatalf("incorrect backup prefix: %s", entry.Name())
		}
		dir := filepath.Join(root, "corrupted", entry.Name(), box.ID)
		files, err := os.ReadDir(dir)
		if err != nil || len(files) != 1 {
			t.Fatalf("backup contents: %v, %v", files, err)
		}
		name := files[0].Name()
		b, err := os.ReadFile(filepath.Join(dir, name))
		if err != nil {
			t.Fatal(err)
		}
		if name == "doc.sy" {
			versions = append(versions, string(b))
		} else if want, ok := expected[name]; !ok || string(b) != want {
			t.Fatalf("concurrent backup %s contains %q", name, b)
		} else {
			delete(expected, name)
		}
	}
	if len(expected) != 0 {
		t.Fatalf("missing concurrent backups: %v", expected)
	}
	sort.Strings(versions)
	if len(versions) != 2 || versions[0] != "first" || versions[1] != "second" {
		t.Fatalf("corruption backups = %v", versions)
	}
	box.moveCorruptedData(source)
	after, _ := os.ReadDir(filepath.Join(root, "corrupted"))
	if len(after) != len(entries) {
		t.Fatal("missing source created a backup")
	}
	vanishing := filepath.Join(root, "vanishing.sy")
	if err := os.WriteFile(vanishing, []byte("vanishing"), 0600); err != nil {
		t.Fatal(err)
	}
	box.moveCorruptedDataWithCopy(vanishing, func(src, _ string) error {
		if err := os.Remove(src); err != nil {
			return err
		}
		return os.ErrNotExist
	}, now)
	for _, entry := range entries {
		if _, err := os.Stat(filepath.Join(root, "corrupted", entry.Name(), box.ID)); err != nil {
			t.Fatalf("missing source affected previous backup: %v", err)
		}
	}
	if err := os.WriteFile(source, []byte("retained"), 0600); err != nil {
		t.Fatal(err)
	}
	box.moveCorruptedDataWithCopy(source, func(string, string) error { return errors.New("copy failed") }, now)
	data, err := os.ReadFile(source)
	if err != nil || string(data) != "retained" {
		t.Fatalf("failed copy lost original: %q, %v", data, err)
	}
}
