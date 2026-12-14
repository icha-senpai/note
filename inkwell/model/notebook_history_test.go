// Scribli - Refactor your thinking
// SPDX-License-Identifier: AGPL-3.0-or-later

package model

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"github.com/icha-senpai/note/inkwell/conf"
	"github.com/icha-senpai/note/inkwell/util"
	"github.com/icha-senpai/note/third_party/forks/lute/ast"
)

func TestNotebookListingPreservesDamagedConfig(t *testing.T) {
	f := setupFileOperationTest(t)
	p := filepath.Join(util.DataDir, f.box.ID, ".scribli", "conf.json")
	raw := []byte(`{"encrypted":true,"name":"unfinished`)
	if err := os.WriteFile(p, raw, 0600); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 2; i++ {
		items, err := ListNotebooks()
		if err != nil || len(items) != 0 {
			t.Fatal("damaged notebook returned", err)
		}
		b, err := os.ReadFile(p)
		if err != nil || !bytes.Equal(b, raw) {
			t.Fatal("discovery discarded damaged configuration", err)
		}
	}
}

func TestNotebookRemovalEvidence(t *testing.T) {
	f := setupFileOperationTest(t)
	oldWorkspace, oldHistory := util.WorkspaceDir, util.HistoryDir
	util.WorkspaceDir = filepath.Dir(util.DataDir)
	util.HistoryDir = filepath.Join(util.WorkspaceDir, "history")
	t.Cleanup(func() { util.WorkspaceDir, util.HistoryDir = oldWorkspace, oldHistory })
	group := filepath.Join(util.HistoryDir, "2026-12-14-140506-delete")
	if err := os.MkdirAll(group, 0700); err != nil {
		t.Fatal(err)
	}
	id := f.box.ID
	src, dst := filepath.Join(util.DataDir, id), filepath.Join(group, id)
	if err := archiveNotebook(src, dst); err != nil {
		t.Fatal(err)
	}
	p := "history/" + filepath.Base(group) + "/" + id
	report, err := PreviewNotebookRestore(p)
	if err != nil || !report.Verified || report.Documents != 2 || report.Plan == "" {
		t.Fatal(report, err)
	}
	if _, err = PreviewNotebookRestore(p + "/.scribli"); err == nil {
		t.Fatal("accepted a partial directory")
	}
	if err = os.WriteFile(filepath.Join(dst, "added.txt"), []byte("changed"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err = PreviewNotebookRestore(p); err == nil {
		t.Fatal("accepted modified archive")
	}
	if _, err = os.Stat(src); !os.IsNotExist(err) {
		t.Fatal("inspection created a live notebook")
	}
}

func TestNotebookEncryptedHistoryStage(t *testing.T) {
	setupFileOperationTest(t)
	oldWorkspace, oldHistory := util.WorkspaceDir, util.HistoryDir
	util.WorkspaceDir = filepath.Dir(util.DataDir)
	util.HistoryDir = filepath.Join(util.WorkspaceDir, "history")
	t.Cleanup(func() { util.WorkspaceDir, util.HistoryDir = oldWorkspace, oldHistory })
	box, doc := ast.NewNodeID(), ast.NewNodeID()+".sy"
	p := "history/2026-12-14-140506-delete/" + box
	root := filepath.Join(util.WorkspaceDir, p)
	meta := filepath.Join(root, ".scribli")
	if err := os.MkdirAll(meta, 0700); err != nil {
		t.Fatal(err)
	}
	kek, err := util.GenerateDEK()
	if err != nil {
		t.Fatal(err)
	}
	enc, dek, err := WrapNewDEK(box, kek)
	if err != nil {
		t.Fatal(err)
	}
	raw, err := EncryptFile(box, doc, dek, []byte("private test passage"))
	if err != nil {
		t.Fatal(err)
	}
	write := func(name string, v any) {
		b, e := json.Marshal(v)
		if e != nil {
			t.Fatal(e)
		}
		if e = os.WriteFile(filepath.Join(meta, name), b, 0600); e != nil {
			t.Fatal(e)
		}
	}
	write("conf.json", conf.BoxConf{Name: "Private", Encrypted: true, BoxCrypt: enc, Closed: true})
	write("notebook-crypt-backup.json", enc)
	if err = os.WriteFile(filepath.Join(root, doc), raw, 0600); err != nil {
		t.Fatal(err)
	}
	report, err := PreviewNotebookRestore(p)
	if err != nil || !report.Encrypted || report.Verified || report.Plan == "" {
		t.Fatal(report, err)
	}
	stage := t.TempDir()
	if _, err = scanNotebookCopy(root, stage, nil); err != nil {
		t.Fatal(err)
	}
	staged, err := os.ReadFile(filepath.Join(stage, doc))
	if err != nil || !bytes.Equal(staged, raw) {
		t.Fatal("changed encrypted file", err)
	}
	other, _, err := WrapNewDEK(box, kek)
	if err != nil {
		t.Fatal(err)
	}
	write("notebook-crypt-backup.json", other)
	if _, err = PreviewNotebookRestore(p); err == nil {
		t.Fatal("accepted mismatched recovery key")
	}
}
