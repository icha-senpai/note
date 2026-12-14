package model

import (
	"bytes"
	"encoding/json"
	"testing"

	"github.com/icha-senpai/note/inkwell/av"
	"github.com/icha-senpai/note/third_party/forks/lute/ast"
)

func TestCanvasForkIdentityAndPrecision(t *testing.T) {
	r := branchResource{Fork: ast.NewNodeID(), BranchResourceEdit: BranchResourceEdit{BranchResourceRef: BranchResourceRef{"canvas", ast.NewNodeID()}}}
	r.Content = []byte(`{"scribli":{"n":9007199254740993},"nodes":[{"id":"a"},{"id":"b"}],"edges":[{"id":"one","fromNode":"a","toNode":"b","scribli":{"relationship":"original"}}]}`)
	data, err := r.output()
	if err != nil || !bytes.Contains(data, []byte(`"n":9007199254740993`)) || !bytes.Contains(data, []byte(r.Fork)) || !bytes.Contains(data, []byte(`"relationship":"original"`)) {
		t.Fatalf("lost fork provenance: %s %v", data, err)
	}
	r.Content = bytes.Replace(r.Content, []byte(`"toNode":"b"`), []byte(`"toNode":"missing"`), 1)
	if _, err = r.output(); err == nil {
		t.Fatal("accepted an incomplete graph")
	}
}

func TestBranchDatabaseForkPreservesUnknownFields(t *testing.T) {
	viewID := ast.NewNodeID()
	db := &av.AttributeView{ID: ast.NewNodeID(), ViewID: viewID, Views: []*av.View{{ID: viewID}}, KeyValues: []*av.KeyValues{
		{Key: &av.Key{ID: ast.NewNodeID(), Type: av.KeyTypeBlock}},
		{Key: &av.Key{ID: ast.NewNodeID(), Type: av.KeyTypeRelation}},
	}}
	peer := ast.NewNodeID()
	db.KeyValues[1].Key.Relation = &av.Relation{AvID: peer, IsTwoWay: true, BackKeyID: ast.NewNodeID()}
	db.KeyValues = append(db.KeyValues, &av.KeyValues{Key: &av.Key{ID: ast.NewNodeID(), Relation: &av.Relation{AvID: db.ID, IsTwoWay: true, BackKeyID: ast.NewNodeID()}}})
	content, err := json.Marshal(db)
	if err != nil {
		t.Fatal(err)
	}
	content = bytes.Replace(content, []byte("{"), []byte(`{"future":{"n":9007199254740993},`), 1)
	r := branchResource{Fork: ast.NewNodeID(), BranchResourceEdit: BranchResourceEdit{BranchResourceRef: BranchResourceRef{"database", db.ID}, Content: content}}
	data, err := r.output()
	if err != nil {
		t.Fatal(err)
	}
	var copy av.AttributeView
	if err = json.Unmarshal(data, &copy); err != nil {
		t.Fatal(err)
	}
	if !bytes.Contains(data, []byte(`"future":{"n":9007199254740993}`)) || copy.ID != r.Fork {
		t.Fatal("fork lost extension data or identity")
	}
	if rel := copy.KeyValues[1].Key.Relation; rel.IsTwoWay || rel.AvID != peer || rel.BackKeyID != "" {
		t.Fatal("external relation still writes back")
	}
	if rel := copy.KeyValues[2].Key.Relation; !rel.IsTwoWay || rel.AvID != r.Fork || rel.BackKeyID != db.KeyValues[2].Key.Relation.BackKeyID {
		t.Fatal("self relation escaped its fork")
	}
}
