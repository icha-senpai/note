// Scribli - Refactor your thinking
// SPDX-License-Identifier: AGPL-3.0-or-later

package filesys

import (
	"os"
	"path/filepath"
	"testing"
)

func TestCreateOnlyKeepsCompetingFile(t *testing.T) {
	dir := t.TempDir()
	dest := filepath.Join(dir, "note.sy")
	if err := os.WriteFile(dest, []byte("competing"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := writeTreeAtomically(dest, []byte("reviewed"), WriteTreeOptions{CreateOnly: true}); err == nil {
		t.Fatal("overwrote competing document")
	}
	if data, err := os.ReadFile(dest); err != nil || string(data) != "competing" {
		t.Fatal("original changed", err)
	}
	if entries, err := os.ReadDir(dir); err != nil || len(entries) != 1 {
		t.Fatal("staged file left behind", err)
	}
}
