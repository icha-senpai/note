package model

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/icha-senpai/note/kernel/av"
	"github.com/icha-senpai/note/kernel/treenode"
	"github.com/icha-senpai/note/kernel/util"
	"github.com/icha-senpai/note/third_party/forks/lute/ast"
	"github.com/icha-senpai/note/third_party/forks/lute/parse"
)

type BranchResourceRef struct {
	Kind   string `json:"kind"`
	Source string `json:"source"`
}

type BranchResourceEdit struct {
	BranchResourceRef
	Hash    string `json:"hash"`
	Content []byte `json:"content"`
}

type branchResource struct {
	BranchResourceEdit
	Original []byte `json:"original"`
	Fork     string `json:"fork"`
}

type BranchResourceReview struct {
	BranchResourceEdit
	Original []byte `json:"original,omitempty"`
	Proposed []byte `json:"proposed,omitempty"`
}

type branchCopies []*branchResource

// Earlier stores and immutable checkpoints hold a single object per block.
func (copies *branchCopies) UnmarshalJSON(data []byte) error {
	if bytes.HasPrefix(bytes.TrimSpace(data), []byte("{")) {
		data = append(append([]byte{'['}, data...), ']')
	}
	var items []*branchResource
	if err := json.Unmarshal(data, &items); err != nil {
		return err
	}
	seen := map[BranchResourceRef]bool{}
	for _, item := range items {
		if item == nil || !ast.IsNodeIDPattern(item.Fork) || seen[item.BranchResourceRef] {
			return errors.New("invalid resource copy")
		}
		seen[item.BranchResourceRef] = true
	}
	*copies = items
	return nil
}

type BranchFork struct {
	BranchResourceRef
	Hash string `json:"hash"`
}

func (row *BranchReview) reviewCopies(box string, copies branchCopies, changed bool) {
	row.State = "conflict"
	if len(copies) == 0 {
		return
	}
	row.copies = copies
	row.Fork = &copies[0].BranchResourceRef
	row.ForkHash = resourceHash(copies[0].Content)
	applied, pending := true, !changed
	for _, fork := range copies {
		row.Forks = append(row.Forks, BranchFork{fork.BranchResourceRef, resourceHash(fork.Content)})
		applied = applied && slices.Contains(row.Resources, fork.target())
		pending = pending && slices.Contains(row.Resources, fork.BranchResourceRef)
		if pending {
			data, err := fork.read(box)
			pending = err == nil && resourceHash(data) == fork.Hash
		}
	}
	if applied {
		row.State = "applied"
	} else if pending {
		row.State = "pending"
	}
}

func (b *documentBranch) copyResources() map[string]branchCopies {
	ret := map[string]branchCopies{}
	for id, copies := range b.Resources {
		for _, resource := range copies {
			copy := *resource
			copy.Fork = ast.NewNodeID()
			ret[id] = append(ret[id], &copy)
		}
	}
	return ret
}

func resourceHash(data []byte) string { return fmt.Sprintf("%x", sha256.Sum256(data)) }

func branchReferences(n *ast.Node) (refs []BranchResourceRef) {
	if n == nil || n.IsContainerBlock() {
		return
	}
	switch n.Type {
	case ast.NodeAttributeView:
		if ast.IsNodeIDPattern(n.AttributeViewID) {
			refs = append(refs, BranchResourceRef{"database", n.AttributeViewID})
		}
	case ast.NodeCodeBlock:
		info, code := n.ChildByType(ast.NodeCodeBlockFenceInfoMarker), n.ChildByType(ast.NodeCodeBlockCode)
		if info != nil && code != nil && strings.TrimSpace(string(info.CodeBlockInfo)) == "scribli-canvas" {
			if id := strings.TrimSpace(string(code.Tokens)); ast.IsNodeIDPattern(id) {
				refs = append(refs, BranchResourceRef{"canvas", id})
			}
		}
	default:
		ast.Walk(n, func(child *ast.Node, enter bool) ast.WalkStatus {
			if !enter {
				return ast.WalkContinue
			}
			src := ""
			if child.Type == ast.NodeLinkDest {
				src = string(child.Tokens)
			} else if child.IsTextMarkType("a") {
				src = child.TextMarkAHref
			}
			ref := BranchResourceRef{"asset", src}
			if strings.HasPrefix(src, "assets/") && !slices.Contains(refs, ref) {
				refs = append(refs, ref)
			}
			return ast.WalkContinue
		})
	}
	return
}

func (ref BranchResourceRef) read(box string) ([]byte, error) {
	switch ref.Kind {
	case "asset":
		return ReadAssetBytesInBox(box, ref.Source)
	case "database":
		if !IsEncryptedBox(box) {
			box = ""
		}
		data, err := av.ReadAttributeViewDataInBox(ref.Source, box)
		if err == nil && len(data) == 0 {
			return nil, errors.New("missing database")
		}
		return data, err
	case "canvas":
		if !IsEncryptedBox(box) {
			box = ""
		}
		return CanvasStorage(box).Read(ref.Source)
	}
	return nil, errors.New("unsupported branch resource")
}

func readBranchResource(tree *parse.Tree, b *documentBranch, id string, ref BranchResourceRef) (*BranchResourceReview, error) {
	n := treenode.GetNodeInTree(tree, id)
	if !slices.Contains(branchReferences(n), ref) {
		return nil, errors.New("resource is not attached to this block")
	}
	data, err := ref.read(tree.Box)
	if err != nil {
		return nil, err
	}
	review := &BranchResourceReview{BranchResourceEdit: BranchResourceEdit{BranchResourceRef: ref, Hash: resourceHash(data), Content: data}}
	for _, draft := range b.Resources[id] {
		if draft.BranchResourceRef == ref {
			review.Original, review.Proposed = draft.Original, draft.Content
			break
		}
	}
	return review, nil
}

func saveBranchResource(tree *parse.Tree, b *documentBranch, edit BranchEdit) error {
	res := edit.Resource
	if res == nil || res.Content == nil {
		return errors.New("resource content required")
	}
	review, err := readBranchResource(tree, b, edit.ID, res.BranchResourceRef)
	if err != nil {
		return err
	}
	if review.Hash != res.Hash {
		return errors.New("resource changed; review its current version")
	}
	fork := &branchResource{BranchResourceEdit: *res, Original: review.Content, Fork: ast.NewNodeID()}
	if _, err = fork.output(); err != nil {
		return err
	}
	if b.Resources == nil {
		b.Resources = map[string]branchCopies{}
	}
	for i, existing := range b.Resources[edit.ID] {
		if existing.BranchResourceRef == res.BranchResourceRef {
			b.Resources[edit.ID][i] = fork
			return nil
		}
	}
	b.Resources[edit.ID] = append(b.Resources[edit.ID], fork)
	return nil
}

// Validate one structural action per block but allow several independent
// resource edits on that block in a single revision.
func saveBranchEdits(tree *parse.Tree, b *documentBranch, edits []BranchEdit) error {
	seen := map[string]map[BranchResourceRef]bool{}
	grouped := make([]BranchEdit, 0, len(edits))
	positions := make([]int, 0, len(edits))
	for i, edit := range edits {
		if edit.Action == "resource" {
			if edit.Resource == nil {
				return errors.New("resource required")
			}
			ref := edit.Resource.BranchResourceRef
			if seen[edit.ID][ref] {
				return errors.New("duplicate resource edit")
			}
			if err := saveBranchResource(tree, b, edit); err != nil {
				return err
			}
			if seen[edit.ID] != nil {
				seen[edit.ID][ref] = true
				continue
			}
			seen[edit.ID] = map[BranchResourceRef]bool{ref: true}
		}
		grouped = append(grouped, edit)
		positions = append(positions, i)
	}
	if err := branchChanges(b, grouped); err != nil {
		return err
	}
	for i, position := range positions {
		edits[position].ID = grouped[i].ID
	}
	return nil
}

func (r *branchResource) target() BranchResourceRef {
	id := r.Fork
	if r.Kind == "asset" {
		id = "assets/branch-" + id + filepath.Ext(AssetPathWithoutQuery(r.Source))
	}
	return BranchResourceRef{r.Kind, id}
}

// Re-key the copy, never the original. Two-way relations must not write back
// to the source database's peers when a fork is edited.
func (r *branchResource) output() ([]byte, error) {
	if !ast.IsNodeIDPattern(r.Fork) {
		return nil, ErrInvalidID
	}
	switch r.Kind {
	case "asset":
		ext := filepath.Ext(AssetPathWithoutQuery(r.Source))
		if strings.ContainsAny(ext, `/\:`) {
			return nil, errors.New("invalid asset extension")
		}
		return r.Content, nil
	case "canvas":
		var canvas map[string]json.RawMessage
		var nodes, edges []map[string]any
		if json.Unmarshal(r.Content, &canvas) != nil || json.Unmarshal(canvas["nodes"], &nodes) != nil || json.Unmarshal(canvas["edges"], &edges) != nil || nodes == nil || edges == nil {
			return nil, errors.New("expected Canvas nodes and edges")
		}
		ids := map[string]bool{}
		for _, node := range nodes {
			id, _ := node["id"].(string)
			if id == "" || ids[id] {
				return nil, errors.New("missing or duplicate Canvas node ID")
			}
			ids[id] = true
		}
		for _, edge := range edges {
			from, _ := edge["fromNode"].(string)
			to, _ := edge["toNode"].(string)
			if !ids[from] || !ids[to] {
				return nil, errors.New("unknown Canvas edge endpoint")
			}
		}
		meta := map[string]any{}
		if raw := canvas["scribli"]; raw != nil && (json.Unmarshal(raw, &meta) != nil || meta == nil) {
			return nil, errors.New("invalid Canvas metadata")
		}
		meta["id"] = r.Fork
		canvas["scribli"], _ = json.Marshal(meta)
		return json.Marshal(canvas)
	case "database":
		var db av.AttributeView
		if json.Unmarshal(r.Content, &db) != nil || db.ID != r.Source || av.CheckSpec(&db) != nil || len(db.Views) == 0 || len(db.KeyValues) == 0 {
			return nil, errors.New("invalid branch database")
		}
		if err := db.ValidateFields(); err != nil {
			return nil, err
		}
		for _, v := range db.Views {
			if v == nil || !ast.IsNodeIDPattern(v.ID) {
				return nil, errors.New("invalid database view")
			}
		}
		// Preserve fields outside the current model and exact numeric values.
		var raw map[string]any
		decoder := json.NewDecoder(bytes.NewReader(r.Content))
		decoder.UseNumber()
		if err := decoder.Decode(&raw); err != nil {
			return nil, err
		}
		fields, ok := raw["keyValues"].([]any)
		if !ok || len(fields) != len(db.KeyValues) {
			return nil, errors.New("invalid database fields")
		}
		for i, kv := range db.KeyValues {
			if kv == nil || kv.Key == nil {
				return nil, errors.New("invalid database field")
			}
			for _, value := range kv.Values {
				if value == nil {
					return nil, errors.New("invalid database cell")
				}
			}
			if rel := kv.Key.Relation; rel != nil {
				field, _ := fields[i].(map[string]any)
				key, _ := field["key"].(map[string]any)
				relation, _ := key["relation"].(map[string]any)
				if relation == nil {
					return nil, errors.New("invalid database relation")
				}
				if rel.AvID == r.Source {
					relation["avID"] = r.Fork
				} else {
					relation["isTwoWay"] = false
					relation["backKeyID"] = ""
				}
			}
		}
		if db.GetView(db.ViewID) == nil || db.GetBlockKeyValues() == nil {
			return nil, errors.New("missing database view or primary field")
		}
		raw["id"] = r.Fork
		return json.Marshal(raw)
	}
	return nil, errors.New("unsupported branch resource")
}

func cloneBranchNode(n *ast.Node) *ast.Node {
	copy := cloneDocTextNode(n)
	for child := n.FirstChild; child != nil; child = child.Next {
		copy.AppendChild(cloneBranchNode(child))
	}
	return copy
}

func (r *branchResource) replace(n *ast.Node) *ast.Node {
	next := cloneBranchNode(n)
	next.Parent = n.Parent
	next.SetIALAttr("updated", time.Now().Format("20060102150405"))
	switch r.Kind {
	case "database":
		next.AttributeViewID = r.Fork
	case "canvas":
		next.ChildByType(ast.NodeCodeBlockCode).Tokens = []byte(r.Fork)
	case "asset":
		dest := r.target().Source
		ast.Walk(next, func(child *ast.Node, enter bool) ast.WalkStatus {
			if enter && child.Type == ast.NodeLinkDest && string(child.Tokens) == r.Source {
				child.Tokens = []byte(dest)
			}
			if enter && child.IsTextMarkType("a") && child.TextMarkAHref == r.Source {
				child.TextMarkAHref = dest
			}
			return ast.WalkContinue
		})
	}
	return next
}

func (r *branchResource) publish(box string) error {
	data, err := r.output()
	if err != nil {
		return err
	}
	encrypted := IsEncryptedBox(box)
	dir := util.DataDir
	if encrypted {
		dir = filepath.Join(dir, box)
	}
	var path string
	switch r.Kind {
	case "asset":
		path = filepath.Join(dir, r.target().Source)
		if encrypted {
			dek, e := GetDEK(box)
			if e != nil {
				return e
			}
			defer clear(dek)
			data, err = EncryptAsset(box, filepath.Base(path), dek, data)
		}
	case "canvas":
		var scope CanvasStorage
		if encrypted {
			scope = CanvasStorage(box)
		}
		err = scope.Write(r.Fork, data, true)
		if os.IsExist(err) {
			current, e := scope.Read(r.Fork)
			if e == nil && bytes.Equal(current, data) {
				return nil
			}
		}
		return err
	case "database":
		path = filepath.Join(dir, "storage", "av", r.Fork+".json")
		if encrypted {
			data, err = av.EncryptAVData(box, r.Fork, data)
		}
	}
	if err != nil {
		return err
	}
	if util.IsSymlinkPath(dir) || util.IsSymlinkPath(filepath.Join(dir, "storage")) || util.IsSymlinkPath(filepath.Dir(path)) || util.IsSymlinkPath(path) {
		return errors.New("invalid resource destination")
	}
	if err = os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return err
	}
	// A retry after an interrupted document write may reuse an identical fork.
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if os.IsExist(err) {
		current, e := r.target().read(box)
		want, _ := r.output()
		if e != nil || !bytes.Equal(current, want) {
			return errors.New("resource destination already exists")
		}
	} else if err != nil {
		return err
	} else {
		if _, err = f.Write(data); err == nil {
			err = f.Sync()
		}
		closeErr := f.Close()
		if err != nil {
			return err
		}
		if closeErr != nil {
			return closeErr
		}
	}
	if encrypted && r.Kind == "database" {
		av.SetAVBoxID(r.Fork, box)
	}
	return nil
}
