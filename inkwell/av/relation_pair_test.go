// Scribli - Refactor your thinking
// SPDX-License-Identifier: AGPL-3.0-or-later

package av

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"os"
	"testing"

	"github.com/icha-senpai/note/inkwell/cache"
	"github.com/icha-senpai/note/inkwell/util"
	"github.com/icha-senpai/note/third_party/forks/lute/ast"
)

func TestRelationPairInterrupted(t *testing.T) {
	for _, encrypted := range []bool{false, true} {
		name := "public"
		if encrypted {
			name = "encrypted"
		}
		t.Run(name, func(t *testing.T) {
			db := databaseFixture(t, 2)
			box := ""
			locked := false
			if encrypted {
				box = ast.NewNodeID()
				old := AVDEKProvider
				t.Cleanup(func() { AVDEKProvider = old })
				AVDEKProvider = func(id string) ([]byte, error) {
					if id != box || locked {
						return nil, errors.New("locked")
					}
					return bytes.Repeat([]byte{9}, 32), nil
				}
			}
			p := relationPair{Box: box, Writes: make([]relationWrite, 2)}
			for i := range p.Writes {
				id := ast.NewNodeID()
				t.Cleanup(func() { cache.RemoveAVDataInBox(id, box); SetAVBoxID(id, "") })
				db.ID = id
				db.Name = "initial"
				data, _ := json.Marshal(db)
				if err := writeAttributeViewData(id, box, data); err != nil {
					t.Fatal(err)
				}
				path := attributeViewDataPathByBox(id, box)
				before, err := os.ReadFile(path)
				if err != nil {
					t.Fatal(err)
				}
				db.Name = "after"
				next, _ := json.Marshal(db)
				if encrypted {
					next, err = encryptAVData(box, id, next)
					if err != nil || !util.IsCiphertext(next) {
						t.Fatal(err)
					}
				}
				p.Writes[i] = relationWrite{id, sha256.Sum256(before), sha256.Sum256(next), next}
			}
			first, second := p.Writes[0], p.Writes[1]
			marker, _ := json.Marshal(p)
			if err := os.WriteFile(pairPath(box), marker, 0600); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(attributeViewDataPathByBox(first.ID, box), first.Data, 0600); err != nil {
				t.Fatal(err)
			}
			if encrypted {
				locked = true
				if _, err := ReadAttributeViewDataInBox(second.ID, box); err == nil {
					t.Fatal("recovered while locked")
				}
				locked = false
			}
			secondPath := attributeViewDataPathByBox(second.ID, box)
			before, err := os.ReadFile(secondPath)
			if err != nil || sha256.Sum256(before) != second.Before {
				t.Fatal("unexpected second file", err)
			}
			newer := []byte("independent edit")
			if err = os.WriteFile(secondPath, newer, 0600); err != nil {
				t.Fatal(err)
			}
			if _, err = ParseAttributeViewInBox(first.ID, box); !errors.Is(err, ErrDatabaseChanged) {
				t.Fatal("conflict not surfaced", err)
			}
			if got, _ := os.ReadFile(secondPath); !bytes.Equal(got, newer) {
				t.Fatal("recovery overwrote new work")
			}
			if err = os.WriteFile(secondPath, before, 0600); err != nil {
				t.Fatal(err)
			}
			for _, w := range p.Writes {
				loaded, err := ParseAttributeViewInBox(w.ID, box)
				if err != nil || loaded.Name != "after" {
					t.Fatal("recovery failed", err)
				}
				if got, _ := os.ReadFile(attributeViewDataPathByBox(w.ID, box)); !bytes.Equal(got, w.Data) {
					t.Fatal("unexpected recovered bytes")
				}
			}
			if _, err = os.Stat(pairPath(box)); !errors.Is(err, os.ErrNotExist) {
				t.Fatal("intent still pending", err)
			}
		})
	}
}

func TestRelationPairStaleSource(t *testing.T) {
	first := databaseFixture(t, 1)
	second := first.Clone()
	t.Cleanup(func() { cache.RemoveAVData(second.ID) })
	for _, db := range []*AttributeView{first, second} {
		if err := SaveAttributeView(db); err != nil {
			t.Fatal(err)
		}
	}
	winner, err := ParseAttributeView(first.ID)
	if err != nil {
		t.Fatal(err)
	}
	winner.Name = "newer"
	if err = SaveAttributeView(winner); err != nil {
		t.Fatal(err)
	}
	first.Name, second.Name = "stale", "must not save"
	if err = SaveRelationGroup(first, second); !errors.Is(err, ErrDatabaseChanged) {
		t.Fatal("stale pair accepted", err)
	}
	if got, err := ParseAttributeView(second.ID); err != nil || got.Name == second.Name {
		t.Fatal("partial write", err)
	}
}
