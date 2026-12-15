package model

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/icha-senpai/note/inkwell/util"
)

func TestLayoutChangePreservesLocalStorage(t *testing.T) {
	old := util.DataDir
	util.DataDir = t.TempDir()
	t.Cleanup(func() { util.DataDir = old })
	key := "local-layouts"
	previous := map[string]any{key: nil}
	current := map[string]any{key: []any{"A"}, "other": true}
	if _, err := SetLocalStorageValsIfCurrent(current, previous); err != nil {
		t.Fatal(err)
	}
	if _, err := SetLocalStorageValsIfCurrent(map[string]any{key: []any{}}, previous); err == nil {
		t.Fatal("accepted obsolete layout list")
	}
	if got := GetLocalStorage(); got["other"] != true || got[key].([]any)[0] != "A" {
		t.Fatalf("settings changed: %v", got)
	}
	path := filepath.Join(util.DataDir, "storage", "local.json")
	const truncated = `{"other":true,`
	if err := os.WriteFile(path, []byte(truncated), 0644); err != nil {
		t.Fatal(err)
	}
	if _, err := SetLocalStorageVals(current); err == nil || RemoveLocalStorageVals([]string{key}) == nil {
		t.Fatal("accepted mutation of malformed settings")
	}
	if data, err := os.ReadFile(path); err != nil || string(data) != truncated {
		t.Fatal("damaged settings were overwritten")
	}
}

func TestCriterionRenamePreservesConcurrentChanges(t *testing.T) {
	old := util.DataDir
	util.DataDir = t.TempDir()
	t.Cleanup(func() { util.DataDir = old })
	if err := SetCriterion(&Criterion{Name: "A", K: "pier"}, "", nil); err != nil {
		t.Fatal(err)
	}
	before, err := GetCriteria()
	if err != nil {
		t.Fatal(err)
	}
	if err := SetCriterion(&Criterion{Name: "B", K: "dock"}, "", nil); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(util.DataDir, "storage", "criteria.json")
	original, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	next := &Criterion{Name: "B", K: "pier", SubTypes: map[string]bool{"h2": true}}
	if SetCriterion(next, "A", before) == nil || RemoveCriterion("A", before) == nil {
		t.Fatal("accepted stale changes")
	}
	if data, err := os.ReadFile(path); err != nil || string(data) != string(original) {
		t.Fatal("stale change modified saved searches")
	}
	current, err := GetCriteria()
	if err != nil {
		t.Fatal(err)
	}
	if err := SetCriterion(next, "A", current); err != nil {
		t.Fatal(err)
	}
	saved, err := GetCriteria()
	if err != nil || len(saved) != 1 || saved[0].Name != "B" || saved[0].K != "pier" || !saved[0].SubTypes["h2"] {
		t.Fatalf("wrong merged search: %+v %v", saved, err)
	}
}
