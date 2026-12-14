// Scribli - Refactor your thinking
// SPDX-License-Identifier: AGPL-3.0-or-later

package model

import (
	"encoding/json"
	"errors"
	"os"
	"path"
	"path/filepath"
	"strings"

	"github.com/icha-senpai/note/inkwell/treenode"
	"github.com/icha-senpai/note/inkwell/util"
	"github.com/icha-senpai/note/third_party/forks/lute/ast"
	"github.com/icha-senpai/note/third_party/forks/lute/parse"
)

type CaptureDocument struct {
	ParentID   string `json:"parentID,omitempty"`
	ParentPath string `json:"parentPath,omitempty"`
	parentDir  string
	Object     string `json:"object"`
	ID         string `json:"id"`
	Title      string `json:"title"`
	Text       string `json:"text"`
	Origin     string `json:"origin,omitempty"`
	Resume     bool   `json:"resume"`
}

// A crash can leave a published document without an index entry. Before
// publishing the same capture elsewhere, check native document folders only.
func checkUnindexedCapture(box, id string) error {
	root := filepath.Join(util.DataDir, box)
	return filepath.WalkDir(root, func(p string, entry os.DirEntry, err error) error {
		if err != nil {
			return errors.New("cannot verify capture destination")
		}
		if entry.Name() == id+".sy" {
			return errors.New("capture document already exists; refresh the inbox before filing")
		}
		if entry.IsDir() && p != root && !ast.IsNodeIDPattern(entry.Name()) {
			return filepath.SkipDir
		}
		return nil
	})
}

func (d *CaptureDocument) documentPath() string {
	return path.Join("/", d.parentDir, d.ID+".sy")
}

// Captures are plain text. Never interpret pasted queries, HTML, block
// attributes or template expressions as executable document content.
func (d *CaptureDocument) tree(box string) *parse.Tree {
	tree := treenode.NewTree(box, d.documentPath(), d.ParentPath+"/"+d.Title, d.Title)
	tree.Root.SetIALAttr("custom-scribli-capture", d.Object)
	tree.Root.FirstChild.Unlink()
	for _, line := range strings.Split(d.Text, "\n") {
		p := treenode.NewParagraph("")
		if line != "" {
			p.AppendChild(&ast.Node{Type: ast.NodeText, Tokens: []byte(line)})
		}
		tree.Root.AppendChild(p)
	}
	return tree
}

// Document publication precedes the journal update. After an interruption,
// resume only the association and only for the original unchanged document.
func (d *CaptureDocument) existing(box string) (bool, error) {
	bt := treenode.GetBlockTreeInBox(d.ID, box)
	if bt == nil {
		if _, err := os.Lstat(filepath.Join(util.DataDir, box, d.documentPath())); os.IsNotExist(err) && treenode.GetBlockTree(d.ID) == nil {
			return false, nil
		}
		return false, errors.New("document ID occupied or awaiting indexing; refresh the inbox")
	}
	conflict := errors.New("capture document changed; inspect it and use File under document instead")
	if bt.RootID != d.ID || bt.BoxID != box || bt.Path != d.documentPath() {
		return false, conflict
	}
	data, err := readCurrentDocVersionDataLocked(bt)
	if err != nil {
		return false, err
	}
	tree, err := parseDocVersionTree(data, "")
	if err != nil || tree.Root.ID != d.ID || tree.Root.IALAttr("custom-scribli-capture") != d.Object || tree.Root.IALAttr("title") != d.Title {
		return false, conflict
	}
	var lines []string
	for n := tree.Root.FirstChild; n != nil; n = n.Next {
		if n.Type == ast.NodeKramdownBlockIAL {
			continue
		}
		if n.Type != ast.NodeParagraph {
			return false, conflict
		}
		text := ""
		if child := n.FirstChild; child != nil {
			if child.Type != ast.NodeText || child.Next != nil {
				return false, conflict
			}
			text = string(child.Tokens)
		}
		lines = append(lines, text)
	}
	if strings.Join(lines, "\n") != d.Text {
		return false, conflict
	}
	return true, nil
}

func (s *knowledgeState) captureDocument(req KnowledgeRequest, res *KnowledgeResult) error {
	c := s.captures[req.Object]
	// The typed capture and the native document share a stable suffix, so
	// even independent previews cannot publish two documents for one entry.
	id, ok := strings.CutPrefix(req.Object, "capture:")
	if !ok || !ast.IsNodeIDPattern(id) || c == nil || c.State != "inbox" || req.At != "" {
		return errors.New("choose a saved inbox capture")
	}
	if req.Revision != "" && req.Revision != s.revision {
		return errors.New("capture changed; refresh before filing")
	}
	title := normalizeDocTitle(strings.NewReplacer("\\", " ", "/", " ", "\n", " ", "\r", " ", "\t", " ").Replace(c.Title))
	if title == "" || title == "." || title == ".." {
		return errors.New("save a descriptive capture title first")
	}
	text := strings.ReplaceAll(strings.ReplaceAll(c.Text, "\r\n", "\n"), "\r", "\n")
	if strings.ContainsRune(text, 0) {
		return errors.New("remove null characters before creating a document")
	}
	d := &CaptureDocument{ID: id, Object: req.Object, Title: title, Text: text, Origin: c.Origin}
	plan := []any{util.WorkspaceEpoch(), req.Notebook, s.revision, d}
	if req.CaptureParent != "" {
		parent, err := reviewedDocumentParent(req.Notebook, req.CaptureParent)
		if err != nil || parent.ID == id {
			return errors.New("choose another document in this notebook")
		}
		d.ParentID, d.ParentPath = parent.ID, parent.HPath
		d.parentDir = strings.TrimSuffix(parent.Path, ".sy")
		plan = append(plan, parent.Path)
	}
	raw, _ := json.Marshal(plan)
	res.Plan = resourceHash(raw)
	if req.Action == "file_capture" && (req.Revision != s.revision || req.Plan != res.Plan) {
		return errors.New("preview this capture again before filing")
	}
	var err error
	d.Resume, err = d.existing(req.Notebook)
	if err != nil {
		return err
	}
	res.CaptureDocument = d
	return nil
}
