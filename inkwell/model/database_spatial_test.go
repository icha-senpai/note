// Scribli - Refactor your thinking
// SPDX-License-Identifier: AGPL-3.0-or-later

package model

import (
	"bytes"
	"os"
	"path/filepath"
	"testing"

	"github.com/icha-senpai/note/inkwell/conf"
	"github.com/icha-senpai/note/inkwell/util"
	"github.com/icha-senpai/note/third_party/forks/lute/ast"
)

func TestSpatialCanvasPrivateScope(t *testing.T) {
	f := setupFileOperationTest(t)
	Conf.Sync, Conf.Editor = conf.NewSync(), conf.NewEditor()
	box := f.box.ID
	cfg := f.box.GetConf()
	cfg.Encrypted = true
	if err := f.box.SaveConf(cfg); err != nil {
		t.Fatal(err)
	}
	setDEKForTest(box, bytes.Repeat([]byte{7}, 32))
	defer ClearDEK(box)
	record := "record:" + ast.NewNodeID() + ":" + ast.NewNodeID()
	view := &DatabaseSpatial{Plan: "reviewed", Name: "Private board", Nodes: []SpatialNode{{ID: record, Title: "Private record"}}}
	if err := saveSpatialCanvas(box, view, "old"); err == nil || view.CanvasID != "" {
		t.Fatal("stale preview created board")
	}
	if err := saveSpatialCanvas(box, view, view.Plan); err != nil {
		t.Fatal(err)
	}
	file := view.CanvasID + ".canvas"
	data, err := os.ReadFile(filepath.Join(util.DataDir, box, "storage", "canvas", file))
	if err != nil || !util.IsCiphertext(data) || bytes.Contains(data, []byte("Private")) {
		t.Fatal("private board is not encrypted", err)
	}
	if _, err = os.Stat(filepath.Join(util.DataDir, "storage", "canvas", file)); !os.IsNotExist(err) {
		t.Fatal("private board in public library")
	}
	plain, err := CanvasStorage(box).Read(view.CanvasID)
	if err != nil || !bytes.Contains(plain, []byte(record)) {
		t.Fatal("record ID did not survive", err)
	}
	ClearDEK(box)
	if _, err = CanvasStorage(box).Read(view.CanvasID); err == nil {
		t.Fatal("locked board readable")
	}
	if err = saveSpatialCanvas(box, view, view.Plan); err == nil {
		t.Fatal("locked board writable")
	}
}
