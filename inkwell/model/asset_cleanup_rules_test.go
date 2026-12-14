package model

import (
	"testing"

	"github.com/icha-senpai/note/inkwell/util"
)

func TestAssetCleanupExclusions(t *testing.T) {
	rules, err := parseCleanupRules("# references\r\nassets/keep/\r\n*.pdf\nassets/photos/?.png")
	if err != nil {
		t.Fatal(err)
	}
	items := map[string]string{"assets/": "", "assets/keep/": "", "assets/keep/sub/a": "", "assets/test.PDF": "", "assets/test.PDF.sya": "", "assets/photos/a.png": "", "assets/other.txt": ""}
	protectCleanupAssets(items, rules)
	if _, ok := items["assets/other.txt"]; !ok || len(items) != 1 {
		t.Fatalf("unexpected cleanup candidates: %v", items)
	}
	if _, err = parseCleanupRules("assets/["); err == nil {
		t.Fatal("accepted invalid rule")
	}
}

func TestCleanupRulesRejectStaleEdit(t *testing.T) {
	old := util.ConfDir
	util.ConfDir = t.TempDir()
	t.Cleanup(func() { util.ConfDir = old })
	if err := SaveAssetCleanupRules("*.pdf", ""); err != nil {
		t.Fatal(err)
	}
	if err := SaveAssetCleanupRules("*.txt", ""); err == nil {
		t.Fatal("overwrote concurrent edit")
	}
	if text, err := AssetCleanupRules(); text != "*.pdf" || err != nil {
		t.Fatalf("read: %q %v", text, err)
	}
}
