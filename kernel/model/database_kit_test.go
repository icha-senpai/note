// Scribli - Refactor your thinking
// SPDX-License-Identifier: AGPL-3.0-or-later

package model

import (
	"bytes"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/icha-senpai/note/kernel/av"
	"github.com/icha-senpai/note/kernel/conf"
	"github.com/icha-senpai/note/kernel/util"
	"github.com/icha-senpai/note/third_party/forks/lute/ast"
)

func TestKitFormulaReferences(t *testing.T) {
	result, err := kitFormula(`choose(field("flag"), "flag", field("title"))`, map[string]string{"flag": "new", "title": "other"})
	if err != nil || result != `choose(field("new"), "flag", field("other"))` {
		t.Fatal(result, err)
	}
	if _, err = kitFormula(`field("unmapped")`, nil); err == nil {
		t.Fatal("accepted stale reference")
	}
}

func TestEncryptedKitResume(t *testing.T) {
	f := setupFileOperationTest(t)
	Conf.Sync, Conf.Editor = conf.NewSync(), conf.NewEditor()
	box := f.box.ID
	cfg := f.box.GetConf()
	cfg.Encrypted = true
	if err := f.box.SaveConf(cfg); err != nil {
		t.Fatal(err)
	}
	unlock := func() { setDEKForTest(box, bytes.Repeat([]byte{7}, 32)) }
	unlock()
	defer ClearDEK(box)
	dir := filepath.Join(util.DataDir, box, "storage", "av")
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	write := func(id string, plain []byte) {
		t.Helper()
		data, err := av.EncryptAVData(box, id, plain)
		if err != nil {
			t.Fatal(err)
		}
		if err = os.WriteFile(filepath.Join(dir, id+".json"), data, 0600); err != nil {
			t.Fatal(err)
		}
	}
	p := kitIntent{Box: box, Revision: "initial"}
	var originals [][]byte
	for i := 0; i < 2; i++ {
		id := ast.NewNodeID()
		db := av.AttributeView{ID: id, Name: "Private kit", Spec: 5, KeyValues: []*av.KeyValues{{Key: &av.Key{ID: ast.NewNodeID(), Type: av.KeyTypeBlock}}}}
		before, _ := json.Marshal(db)
		db.KeyValues = append(db.KeyValues, &av.KeyValues{Key: &av.Key{ID: ast.NewNodeID(), Type: av.KeyTypeText, Name: "Private label"}})
		after, _ := json.Marshal(db)
		p.Files = append(p.Files, kitFile{ID: id, Before: resourceHash(before), After: resourceHash(after), Data: after})
		originals = append(originals, before)
		write(id, before)
	}
	p.Events = []KnowledgeEvent{{Time: time.Now(), Revision: "kit-test", Action: "collection", Object: box, Source: "local-ui", Collection: &KnowledgeCollection{ID: ast.NewNodeID(), Name: "Private collection", Query: KnowledgeQuery{Kind: "record", DatabaseID: p.Files[0].ID}}}}
	raw, _ := json.Marshal(p)
	data, err := knowledgeCrypt(box, raw, true)
	if err != nil || !util.IsCiphertext(data) || bytes.Contains(data, []byte("Private")) {
		t.Fatal("unsealed pending kit", err)
	}
	if err = os.WriteFile(kitPath(box), data, 0600); err != nil {
		t.Fatal(err)
	}
	write(p.Files[0].ID, p.Files[0].Data)
	first := filepath.Join(dir, p.Files[0].ID+".json")
	cipher, err := os.ReadFile(first)
	if err != nil {
		t.Fatal(err)
	}
	resume := func() error {
		_, err := Knowledge(KnowledgeRequest{Action: "resume_kit", Notebook: box}, "local-ui")
		return err
	}
	ClearDEK(box)
	if resume() == nil {
		t.Fatal("resumed locked notebook")
	}
	unlock()
	changed := append(bytes.Clone(originals[1]), ' ')
	write(p.Files[1].ID, changed)
	if err = resume(); !errors.Is(err, av.ErrDatabaseChanged) {
		t.Fatal("competing edit not detected", err)
	}
	if current, err := av.ReadAttributeViewDataInBoxLocked(p.Files[1].ID, box); err != nil || !bytes.Equal(current, changed) {
		t.Fatal("overwrote competing change", err)
	}
	write(p.Files[1].ID, originals[1])
	if err = resume(); err != nil {
		t.Fatal(err)
	}
	if current, err := os.ReadFile(first); err != nil || !bytes.Equal(current, cipher) {
		t.Fatal("already installed database was rewritten", err)
	}
	if current, err := av.ReadAttributeViewDataInBoxLocked(p.Files[1].ID, box); err != nil || !bytes.Equal(current, p.Files[1].Data) {
		t.Fatal("second database not installed", err)
	}
	if resume() == nil {
		t.Fatal("repeated installation")
	}
	path, err := knowledgePath(box)
	if err != nil {
		t.Fatal(err)
	}
	j, err := readKnowledge(path, box)
	if err != nil || len(j.Events) != 1 {
		t.Fatal("expected one collection", err)
	}
}
