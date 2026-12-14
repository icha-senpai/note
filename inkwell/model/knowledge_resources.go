package model

import (
	"encoding/hex"
	"encoding/json"
	"errors"
	"path"
	"path/filepath"
	"slices"
	"strings"

	"github.com/icha-senpai/note/inkwell/av"
	"github.com/icha-senpai/note/inkwell/treenode"
	"github.com/icha-senpai/note/inkwell/util"
	"github.com/icha-senpai/note/third_party/forks/lute/ast"
)

type KnowledgeAnchor struct {
	Document string `json:"document"`
	Block    string `json:"block"`
}

func knowledgeResourceKind(kind string) bool {
	return slices.Contains([]string{"asset", "canvas", "database", "record", "card", "relationship", "capture"}, kind)
}

func knowledgeID(id string) bool {
	kind, source, typed := strings.Cut(id, ":")
	if !typed {
		return ast.IsNodeIDPattern(id)
	}
	switch kind {
	case "asset", "relationship":
		if len(source) != 64 {
			return false
		}
		_, err := hex.DecodeString(source)
		return err == nil
	case "canvas", "database", "capture":
		return ast.IsNodeIDPattern(source)
	case "record", "card":
		first, second, ok := strings.Cut(source, ":")
		return ok && ast.IsNodeIDPattern(first) && ast.IsNodeIDPattern(second)
	}
	return false
}

// Discover native references in this notebook only. A name in shared
// storage is not by itself evidence that this notebook owns a reference.
func knowledgeResources(box, kind, document string) ([]KnowledgeObject, error) {
	return scanKnowledgeResources(box, kind, document, nil)
}

func scanKnowledgeResources(box, kind, document string, inspect func(*av.AttributeView, []byte)) ([]KnowledgeObject, error) {
	refs, blocks, err := notebookReferences(box, kind, document)
	if err != nil {
		return nil, err
	}
	if kind == "card" {
		return knowledgeCards(blocks)
	}
	return projectNotebookReferences(box, kind, refs, inspect)
}

func notebookReferences(box, kind, document string) (map[BranchResourceRef][]KnowledgeAnchor, map[string]string, error) {
	var entries []*treenode.BlockTree
	if document != "" {
		entries = treenode.GetBlockTreesByRootIDInBox(document, box)
	} else {
		entries = treenode.GetBlockTreesByBoxID(box)
	}
	roots := map[string]*treenode.BlockTree{}
	candidates := map[string]bool{}
	blocks := map[string]string{}
	for _, bt := range entries {
		if bt.BoxID != box {
			continue
		}
		if bt.ID == bt.RootID {
			roots[bt.ID] = bt
		}
		if kind == "card" {
			blocks[bt.ID] = bt.RootID
		}
		if kind == "asset" || kind == "canvas" && bt.Type == "c" || (kind == "database" || kind == "record") && bt.Type == "av" {
			candidates[bt.RootID] = true
		}
	}
	if kind == "card" {
		return nil, blocks, nil
	}
	refs := map[BranchResourceRef][]KnowledgeAnchor{}
	for id := range candidates {
		bt := roots[id]
		if bt == nil {
			return nil, nil, ErrTreeNotFound
		}
		raw, err := readCurrentDocVersionDataLocked(bt)
		if err != nil {
			return nil, nil, err
		}
		tree, err := parseDocVersionTree(raw, id)
		if err != nil {
			return nil, nil, err
		}
		ast.Walk(tree.Root, func(node *ast.Node, enter bool) ast.WalkStatus {
			if !enter || !node.IsBlock() || !ast.IsNodeIDPattern(node.ID) {
				return ast.WalkContinue
			}
			for _, ref := range branchReferences(node) {
				if ref.Kind != kind && !(kind == "record" && ref.Kind == "database") {
					continue
				}
				if ref.Kind == "asset" {
					clean, _, err := assetPathAndBox(ref.Source, box)
					if err != nil {
						continue
					}
					ref.Source = path.Clean(clean)
					if !strings.HasPrefix(ref.Source, "assets/") || strings.ContainsAny(ref.Source, ":\x00") {
						continue
					}
				}
				a := KnowledgeAnchor{id, node.ID}
				if !slices.Contains(refs[ref], a) {
					refs[ref] = append(refs[ref], a)
				}
			}
			return ast.WalkContinue
		})
	}
	return refs, nil, nil
}

func projectNotebookReferences(box, kind string, refs map[BranchResourceRef][]KnowledgeAnchor, inspect func(*av.AttributeView, []byte)) ([]KnowledgeObject, error) {
	scope := ""
	if IsEncryptedBox(box) {
		scope = box
	}
	var objects []KnowledgeObject
	for ref, anchors := range refs {
		slices.SortFunc(anchors, func(a, b KnowledgeAnchor) int { return strings.Compare(a.Document+a.Block, b.Document+b.Block) })
		obj := KnowledgeObject{ID: kind + ":" + ref.Source, Kind: kind, NativeID: ref.Source, Title: ref.Source, Anchors: anchors}
		switch kind {
		case "asset":
			obj.ID = "asset:" + resourceHash([]byte(ref.Source))
			obj.Title = path.Base(ref.Source)
			_, err := GetAssetAbsPathInBox(ref.Source, box)
			obj.Unavailable = err != nil
		case "canvas":
			raw, err := CanvasStorage(scope).readLocked(ref.Source)
			var board struct {
				Scribli struct {
					Title string
					ID    string
				}
			}
			if err != nil || json.Unmarshal(raw, &board) != nil || board.Scribli.ID != "" && board.Scribli.ID != ref.Source {
				obj.Unavailable = true
			} else if board.Scribli.Title != "" {
				obj.Title = board.Scribli.Title
			}
		case "database", "record":
			dbPath, _ := av.FindAttributeViewPathInBox(ref.Source, scope)
			if dbPath != "" && (util.IsSymlinkPath(dbPath) || util.IsSymlinkPath(filepath.Dir(dbPath)) || util.IsSymlinkPath(filepath.Dir(filepath.Dir(dbPath)))) {
				return nil, errors.New("invalid database storage path")
			}
			raw, err := av.ReadAttributeViewDataInBoxLocked(ref.Source, scope)
			var db av.AttributeView
			if err != nil || json.Unmarshal(raw, &db) != nil || db.ID != ref.Source {
				if kind == "record" {
					return nil, errors.New("referenced database unavailable: " + ref.Source)
				}
				obj.Unavailable = true
				break
			}
			if db.Name != "" {
				obj.Title = db.Name
			}
			if inspect != nil {
				if db.Spec > av.CurrentSpec || slices.ContainsFunc(db.KeyValues, func(col *av.KeyValues) bool { return col == nil || col.Key == nil }) {
					obj.Unavailable = true
				} else {
					inspect(&db, raw)
				}
			}
			if kind == "record" {
				seen := map[string]bool{}
				for _, column := range db.KeyValues {
					if column == nil || column.Key == nil || column.Key.Type != av.KeyTypeBlock {
						continue
					}
					for _, row := range column.Values {
						if row == nil || !ast.IsNodeIDPattern(row.BlockID) || seen[row.BlockID] {
							continue
						}
						seen[row.BlockID] = true
						item := obj
						item.ID += ":" + row.BlockID
						item.NativeID = row.BlockID
						item.Parent = "database:" + ref.Source
						if row.Block != nil {
							if row.Block.Content != "" {
								item.Title = row.Block.Content
							}
							if !row.IsDetached && ast.IsNodeIDPattern(row.Block.ID) {
								if bt := treenode.GetBlockTreeInBox(row.Block.ID, box); bt != nil && bt.BoxID == box {
									item.BoundBlock = row.Block.ID
								}
							}
						}
						objects = append(objects, item)
					}
				}
				continue
			}
		}
		objects = append(objects, obj)
	}
	slices.SortFunc(objects, func(a, b KnowledgeObject) int { return strings.Compare(a.ID, b.ID) })
	return objects, nil
}

func knowledgeCards(blocks map[string]string) ([]KnowledgeObject, error) {
	ids := make([]string, 0, len(blocks))
	for id := range blocks {
		ids = append(ids, id)
	}
	if len(ids) == 0 {
		return nil, nil
	}
	// Deck mutations can load a document under the deck lock. Do not wait
	// in the opposite order while holding the notebook lifecycle lock.
	if !deckLock.TryLock() {
		return nil, errors.New("flashcards are updating; retry the query")
	}
	defer deckLock.Unlock()
	var cards []KnowledgeObject
	for deckID, deck := range Decks {
		if deck == nil || !ast.IsNodeIDPattern(deckID) {
			continue
		}
		for _, card := range deck.GetCardsByBlockIDs(ids) {
			if card == nil || !ast.IsNodeIDPattern(card.ID()) {
				continue
			}
			block := card.BlockID()
			doc := blocks[block]
			if doc == "" {
				continue
			}
			cards = append(cards, KnowledgeObject{ID: "card:" + deckID + ":" + card.ID(), NativeID: card.ID(), Kind: "card", Title: block, Parent: block, Document: doc, Anchors: []KnowledgeAnchor{{doc, block}}})
		}
	}
	slices.SortFunc(cards, func(a, b KnowledgeObject) int { return strings.Compare(a.ID, b.ID) })
	return cards, nil
}
