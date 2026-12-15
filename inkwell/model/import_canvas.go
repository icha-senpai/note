// Scribli contributors. SPDX-License-Identifier: AGPL-3.0-or-later
package model

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"path"
	"strings"
	"time"

	"github.com/icha-senpai/note/third_party/forks/lute/ast"
)

func (r *NotebookImportReceipt) installCanvas(id string, data []byte) error {
	if err := ValidateCanvasGraph(data); err != nil {
		return err
	}
	if err := CanvasStorage("").Write(id, data, true); err != nil {
		return err
	}
	if r.Layouts == nil {
		r.Layouts = map[string]string{}
	}
	r.Layouts[id] = resourceHash(data)
	return nil
}

// Keep the source as an attachment. A virtual Markdown page lets Canvas-only
// vaults use the same hierarchy, reference IDs and staged publication as notes.
func (v *obsidianVaultContext) planCanvasFiles(ctx context.Context) error {
	v.canvasDocs = map[string]*obsidianSourceFile{}
	v.canvasData = map[string][]byte{}
	var total int64
	for key, a := range v.Assets {
		if !strings.EqualFold(path.Ext(key), ".canvas") {
			continue
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		f := a.Source
		total += f.Size
		if f.Size > 32<<20 || total > 128<<20 || len(v.canvasDocs) >= 1000 {
			return errors.New("Canvas import exceeds 32 MiB per board, 128 MiB total or 1000 boards")
		}
		raw, err := readStableObsidianFile(f)
		if err != nil {
			return err
		}
		f.digest = resourceHash(raw)
		if v.Files[key+".md"] != nil || ValidateCanvasGraph(raw) != nil {
			v.Analysis.Warnings = append(v.Analysis.Warnings, f.RelPath+": retained as an attachment only (invalid board or conflicting note)")
			continue
		}
		doc := *f
		doc.canvasID = ast.NewNodeID()
		doc.RelPath += ".md"
		doc.digest = ""
		v.canvasDocs[key] = &doc
		v.canvasData[doc.canvasID] = raw
	}
	v.Analysis.CanvasBoards = len(v.canvasDocs)
	return nil
}

func (v *obsidianVaultContext) resolveCanvasFiles(ctx context.Context) error {
	for key, f := range v.canvasDocs {
		if err := ctx.Err(); err != nil {
			return err
		}
		var board map[string]any
		decoder := json.NewDecoder(bytes.NewReader(v.canvasData[f.canvasID]))
		decoder.UseNumber()
		if err := decoder.Decode(&board); err != nil {
			return err
		}
		nodes, ok := board["nodes"].([]any)
		if !ok || len(nodes) > 10000 {
			return errors.New("expected at most 10000 Canvas cards")
		}
		missing := 0
		for _, raw := range nodes {
			n, ok := raw.(map[string]any)
			if !ok {
				return errors.New("invalid Canvas node")
			}
			// Never activate workspace-specific IDs copied from an external board.
			if s, ok := n["scribli"].(map[string]any); ok {
				if s["kind"] == "ink" && s["ink"] != nil {
					n["scribli"] = map[string]any{"kind": "ink", "ink": s["ink"]}
					if file, ok := n["file"].(string); ok {
						n["sourceFile"] = file
						delete(n, "file")
						n["type"] = "text"
						if asset := v.ImportAssets[obsidianPathKey(file)]; asset != nil {
							n["type"] = "file"
							n["file"] = "assets/" + asset.FinalName
							v.ReferencedAssets[obsidianPathKey(file)] = asset
						}
					}
					continue
				}
				if shape, ok := s["shape"].(string); ok {
					n["scribli"] = map[string]string{"shape": shape}
				} else {
					delete(n, "scribli")
				}
			} else {
				delete(n, "scribli")
			}
			if n["type"] != "file" {
				continue
			}
			file, _ := n["file"].(string)
			target := path.Clean(strings.ReplaceAll(file, `\`, "/"))
			sub, _ := n["subpath"].(string)
			n["sourceFile"] = file
			delete(n, "file")
			n["type"] = "text"
			n["text"] = file + sub
			if target == ".." || strings.HasPrefix(target, "../") || strings.HasPrefix(target, "/") || strings.Contains(target, ":") {
				missing++
				continue
			}
			ext := path.Ext(target)
			if strings.EqualFold(ext, ".md") || strings.EqualFold(ext, ".canvas") {
				name := target
				if strings.EqualFold(ext, ".md") {
					name = strings.TrimSuffix(name, ext)
				}
				doc := v.DocsByRel[obsidianPathKey(name)]
				ref := resolveObsidianDocumentFragment(doc, strings.TrimPrefix(sub, "#"))
				if ref.Status == "resolved" && !ref.Ambiguous {
					kind := "document"
					if ref.ID != doc.ID {
						kind = "block"
					}
					n["scribli"] = map[string]string{"kind": kind, "refID": ref.ID, "label": doc.Title + sub}
					continue
				}
			} else if asset := v.ImportAssets[obsidianPathKey(target)]; asset != nil {
				dest := "assets/" + asset.FinalName
				n["type"] = "file"
				n["file"] = dest
				delete(n, "text")
				n["scribli"] = map[string]string{"kind": "asset", "assetPath": dest, "label": path.Base(file)}
				v.ReferencedAssets[obsidianPathKey(target)] = asset
				continue
			}
			missing++
		}
		if missing > 0 {
			v.Analysis.Warnings = append(v.Analysis.Warnings, fmt.Sprintf("%s: %d unresolved Canvas file references kept as text", key, missing))
		}
		now := time.Now().UTC().Format(time.RFC3339)
		board["scribli"] = map[string]string{"id": f.canvasID, "title": strings.TrimSuffix(path.Base(f.RelPath), ".md"), "format": "json-canvas", "created": now, "updated": now}
		data, err := json.Marshal(board)
		if err != nil {
			return err
		}
		v.canvasData[f.canvasID] = data
	}
	return nil
}
