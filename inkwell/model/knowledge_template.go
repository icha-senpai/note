// Scribli - Refactor your thinking
// SPDX-License-Identifier: AGPL-3.0-or-later

package model

import (
	"encoding/json"
	"errors"
	"os"
	"path"
	"path/filepath"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/icha-senpai/note/inkwell/treenode"
	"github.com/icha-senpai/note/inkwell/util"
	"github.com/icha-senpai/note/third_party/forks/lute/ast"
	"github.com/icha-senpai/note/third_party/forks/lute/parse"
)

type NotebookTemplate struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	Markdown string `json:"markdown"`
	Default  bool   `json:"default"`
	Archived bool   `json:"archived"`
}

type TemplateDocument struct {
	ParentID   string `json:"parentID,omitempty"`
	ParentPath string `json:"parentPath,omitempty"`
	ID         string `json:"id"`
	Title      string `json:"title"`
	TemplateID string `json:"templateID"`
	Markdown   string `json:"markdown"`
	Blocks     int    `json:"blocks"`
}

func (t NotebookTemplate) valid() bool {
	return ast.IsNodeIDPattern(t.ID) && strings.TrimSpace(t.Name) != "" && len(t.Name) <= 256 &&
		strings.TrimSpace(t.Markdown) != "" && len(t.Markdown) <= 256*1024 && !strings.ContainsRune(t.Markdown, 0) && !(t.Default && t.Archived)
}

func (s *knowledgeState) templateChange(req KnowledgeRequest) (*NotebookTemplate, error) {
	if req.Template == nil || req.Object != req.Notebook {
		return nil, errors.New("notebook template required")
	}
	t := *req.Template
	t.Name = strings.TrimSpace(t.Name)
	if t.ID == "" {
		t.ID = ast.NewNodeID()
	} else if _, ok := s.templates[t.ID]; !ok {
		return nil, errors.New("unknown notebook template")
	}
	if !t.valid() {
		return nil, errors.New("provide a name and up to 256 KiB of Markdown; archived templates cannot be defaults")
	}
	for _, other := range s.templates {
		if other.ID != t.ID && strings.EqualFold(other.Name, t.Name) {
			return nil, errors.New("template name already in use")
		}
	}
	sample := strings.NewReplacer("{{title}}", "Preview", "{{date}}", "2006-01-02").Replace(t.Markdown)
	if _, err := templateTree(req.Notebook, &TemplateDocument{ID: ast.NewNodeID(), Title: "Preview", Markdown: sample}); err != nil {
		return nil, err
	}
	return &t, nil
}

func (s *knowledgeState) templateList(req KnowledgeRequest, res *KnowledgeResult) error {
	res.Templates = []NotebookTemplate{}
	for _, t := range s.templates {
		res.Templates = append(res.Templates, t)
	}
	slices.SortFunc(res.Templates, func(a, b NotebookTemplate) int { return strings.Compare(a.Name, b.Name) })
	if req.Document != "" {
		if _, err := embedDocument(req); err != nil {
			return err
		}
		md, _, err := s.sectionSource(req.Notebook, req.Document)
		if err != nil {
			return err
		}
		res.TemplateSource = md
	}
	return nil
}

// Templates are content, not programs. Never evaluate Go templates or
// reuse source block identities, memberships, custom attributes or bookmarks.
func templateTree(box string, d *TemplateDocument) (*parse.Tree, error) {
	engine := util.NewLute()
	parsed := engine.BlockDOM2Tree(engine.Md2BlockDOM(d.Markdown, false))
	p := "/" + d.ID + ".sy"
	tree := treenode.NewTree(box, p, "/"+d.Title, d.Title)
	tree.Root.FirstChild.Unlink()
	var invalid bool
	var ial []*ast.Node
	ast.Walk(parsed.Root, func(n *ast.Node, enter bool) ast.WalkStatus {
		if !enter || n == parsed.Root {
			return ast.WalkContinue
		}
		if n.Type == ast.NodeKramdownBlockIAL {
			ial = append(ial, n)
			return ast.WalkSkipChildren
		}
		if n.Type == ast.NodeCodeBlockCode && treenode.IsChartCodeBlockCode(n) {
			invalid = true
			return ast.WalkStop
		}
		if n.IsBlock() {
			if !branchMarkdownType(n.Type) && n.Type != ast.NodeListItem {
				invalid = true
				return ast.WalkStop
			}
			n.ID = ast.NewNodeID()
			n.KramdownIAL = nil
			n.SetIALAttr("id", n.ID)
			n.SetIALAttr("updated", util.TimeFromID(n.ID))
			d.Blocks++
		}
		return ast.WalkContinue
	})
	if invalid || d.Blocks == 0 {
		return nil, errors.New("use ordinary Markdown blocks, not embedded queries, databases or rendered code")
	}
	for _, n := range ial {
		n.Unlink()
	}
	for parsed.Root.FirstChild != nil {
		n := parsed.Root.FirstChild
		n.Unlink()
		tree.Root.AppendChild(n)
	}
	return tree, nil
}

func reviewedDocumentParent(box, id string) (*treenode.BlockTree, error) {
	if !ast.IsNodeIDPattern(id) {
		return nil, ErrInvalidID
	}
	bt := treenode.GetBlockTreeInBox(id, box)
	if bt == nil || bt.BoxID != box || bt.RootID != id || path.Base(bt.Path) != id+".sy" || bt.HPath == "" {
		return nil, ErrBlockNotFound
	}
	if info, err := os.Lstat(filepath.Join(util.DataDir, box, bt.Path)); err != nil || !info.Mode().IsRegular() {
		return nil, ErrBlockNotFound
	}
	return bt, nil
}

func (s *knowledgeState) prepareTemplate(req KnowledgeRequest, res *KnowledgeResult) (*parse.Tree, error) {
	t, ok := s.templates[req.TemplateID]
	if !ok || t.Archived || req.At != "" {
		return nil, errors.New("choose an active notebook template")
	}
	title := strings.TrimSpace(req.TemplateTitle)
	if title == "" || title != normalizeDocTitle(title) || title == "." || title == ".." || strings.ContainsAny(title, "\\\r\n\t") || utf8.RuneCountInString(title) > 512 {
		return nil, errors.New("enter a document title without a path")
	}
	id := req.Document
	if req.Action == "preview_template" {
		id = ast.NewNodeID()
	}
	if !ast.IsNodeIDPattern(id) {
		return nil, ErrInvalidID
	}
	date, err := time.Parse("20060102150405", util.TimeFromID(id))
	if err != nil {
		return nil, ErrInvalidID
	}
	size := len(t.Markdown) + strings.Count(t.Markdown, "{{title}}")*(len(title)-9) + strings.Count(t.Markdown, "{{date}}")*2
	if size > 256*1024 {
		return nil, errors.New("expanded template exceeds 256 KiB")
	}
	md := strings.NewReplacer("{{title}}", title, "{{date}}", date.Format("2006-01-02")).Replace(t.Markdown)
	d := &TemplateDocument{ID: id, Title: title, TemplateID: t.ID, Markdown: md}
	tree, err := templateTree(req.Notebook, d)
	if err != nil {
		return nil, err
	}
	plan := []any{util.WorkspaceEpoch(), req.Notebook, s.revision, d}
	if req.TemplateParent != "" {
		parent, err := reviewedDocumentParent(req.Notebook, req.TemplateParent)
		if err != nil {
			return nil, err
		}
		d.ParentID, d.ParentPath = parent.ID, parent.HPath
		tree.Path = path.Join(strings.TrimSuffix(parent.Path, ".sy"), id+".sy")
		tree.Root.Path = tree.Path
		tree.HPath = parent.HPath + "/" + title
		plan = append(plan, parent.Path)
	}
	raw, _ := json.Marshal(plan)
	res.Plan = resourceHash(raw)
	res.TemplateDocument = d
	if req.Action == "create_from_template" && (req.Plan != res.Plan || req.Revision != s.revision) {
		return nil, errors.New("template or destination changed; preview again")
	}
	return tree, nil
}

func createReviewedDocument(tree *parse.Tree) error {
	createDocLock.Lock()
	defer createDocLock.Unlock()
	box := Conf.Box(tree.Box)
	if box == nil {
		return ErrBoxNotFound
	}
	FlushTxQueue()
	if tree.Root.IALAttr("custom-scribli-capture") != "" {
		if err := checkUnindexedCapture(tree.Box, tree.ID); err != nil {
			return err
		}
	}
	if _, err := os.Lstat(filepath.Join(util.DataDir, tree.Box, tree.Path)); !os.IsNotExist(err) || treenode.GetBlockTreeInBox(tree.ID, tree.Box) != nil || treenode.GetBlockTree(tree.ID) != nil {
		return errors.New("document already exists; open the reviewed document ID")
	}
	tx := &Transaction{createOnly: true, DoOperations: []*Operation{{Action: "create", Data: tree}}}
	if err := PerformTxSync(tx); err != nil {
		return err
	}
	if tx.state.Load() != 2 {
		return errors.New("document was not created")
	}
	box.setSortByConf(path.Dir(tree.Path), tree.ID)
	PushCreate(box, tree.Path, nil)
	return nil
}
