// Scribli contributors. SPDX-License-Identifier: AGPL-3.0-or-later
package model

import (
	"os"
	"path/filepath"
	"testing"
	"time"

	"golang.org/x/sys/windows"
)

func TestStudyPendingSharingViolation(t *testing.T) {
	root := t.TempDir()
	from, to := filepath.Join(root, ".pending"), filepath.Join(root, "backup")
	if err := os.Mkdir(from, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(from, "manifest.json"), []byte("original"), 0600); err != nil {
		t.Fatal(err)
	}
	name, err := windows.UTF16PtrFromString(from)
	if err != nil {
		t.Fatal(err)
	}
	h, err := windows.CreateFile(name, windows.GENERIC_READ, windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE, nil, windows.OPEN_EXISTING, windows.FILE_FLAG_BACKUP_SEMANTICS, 0)
	if err != nil {
		t.Fatal(err)
	}
	if err = os.Rename(from, to); err == nil {
		windows.CloseHandle(h)
		t.Fatal("expected held directory to block first rename")
	}
	released := make(chan error, 1)
	time.AfterFunc(55*time.Millisecond, func() { released <- windows.CloseHandle(h) })
	err = renameStudyDirectory(from, to)
	if e := <-released; e != nil {
		t.Fatal(e)
	}
	if err != nil {
		t.Fatal(err)
	}
	if data, e := os.ReadFile(filepath.Join(to, "manifest.json")); e != nil || string(data) != "original" {
		t.Fatal("lost pending generation", e)
	}
}
