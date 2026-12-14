package model

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"github.com/icha-senpai/note/inkwell/extensions"
	"github.com/icha-senpai/note/inkwell/util"
)

func TestInkwellPluginCompatibility(t *testing.T) {
	previous := util.DataDir
	t.Cleanup(func() { util.DataDir = previous })
	util.DataDir = t.TempDir()
	dir := filepath.Join(util.DataDir, "plugins", "sample")
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"index.js", "kernel.js", "inkwell.js"} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(name), 0600); err != nil {
			t.Fatal(err)
		}
		petal := &Petal{Name: "sample"}
		loadCode(petal)
		if name == "index.js" {
			if petal.Inkwell.Existed {
				t.Fatal("frontend-only plugin gained an engine entry")
			}
		} else if !petal.Inkwell.Existed || petal.Inkwell.JS != name || petal.Inkwell.Entry != name {
			t.Fatalf("expected %s, got %+v", name, petal.Inkwell)
		}
	}
	for manifest, incompatible := range map[string]bool{
		`{"kernels":["all"]}`:               false,
		`{"inkwells":["all"]}`:              false,
		`{"inkwells":[],"kernels":["all"]}`: true,
		`{}`:                                true,
	} {
		var pkg extensions.Package
		if err := json.Unmarshal([]byte(manifest), &pkg); err != nil {
			t.Fatal(err)
		}
		if extensions.IsIncompatibleInkwellPlugin(&pkg) != incompatible {
			t.Errorf("unexpected eligibility for %s", manifest)
		}
	}
}
