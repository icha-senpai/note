// Scribli - Refactor your thinking
// SPDX-License-Identifier: AGPL-3.0-or-later

package model

import (
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/icha-senpai/note/kernel/filesys"
	"github.com/icha-senpai/note/kernel/sql"
	"github.com/icha-senpai/note/kernel/treenode"
	"github.com/icha-senpai/note/kernel/util"
	"github.com/icha-senpai/note/third_party/forks/lute/ast"
	"github.com/icha-senpai/note/third_party/forks/lute/parse"
)

// Older readers get an empty result rather than a live substitution for a pin.
const reusableScript = "/*scribli-embed-v1*/ SELECT * FROM blocks WHERE 0"
const embedSourceAttr = "custom-scribli-source"
const embedPinAttr = "custom-scribli-pin"
const embedVersionAttr = "custom-scribli-pin-version"

func passageSources(req KnowledgeRequest, res *KnowledgeResult) error {
	if req.At != "" || req.Page < 0 || req.Page > 1000000 || len(req.Search) > 1024 {
		return errors.New("invalid passage search")
	}
	term := strings.TrimSpace(req.Search)
	rows, err := sql.QueryNoLimitArgsInBox(`SELECT id, root_id, substr(content,1,100) AS label FROM blocks
		WHERE box=? AND type NOT IN ('d','query_embed','av') AND trim(content)<>'' AND
		(id=? OR instr(lower(content),lower(?))>0 OR instr(lower(hpath),lower(?))>0)
		ORDER BY id=? DESC, updated DESC, id LIMIT 51 OFFSET ?`, req.Notebook, req.Notebook, term, term, term, term, max(req.Page-1, 0)*50)
	if err != nil {
		return err
	}
	res.Objects = []KnowledgeObject{}
	for i, row := range rows {
		if i == 50 {
			res.NextPage = max(req.Page, 1) + 1
			break
		}
		id, _ := row["id"].(string)
		doc, _ := row["root_id"].(string)
		label, _ := row["label"].(string)
		res.Objects = append(res.Objects, KnowledgeObject{ID: id, Document: doc, Kind: "block", Title: label})
	}
	res.Total = len(res.Objects)
	return nil
}

type ReusableEmbed struct {
	selectedVersion  PassageVersion
	PinnedVersion    *PassageVersion  `json:"pinnedVersion,omitempty"`
	VersionPages     int              `json:"versionPages,omitempty"`
	Versions         []PassageVersion `json:"versions,omitempty"`
	Selected         string           `json:"selected,omitempty"`
	SelectedMarkdown string           `json:"selectedMarkdown,omitempty"`
	ID               string           `json:"id,omitempty"`
	Document         string           `json:"document"`
	Source           string           `json:"source"`
	SourceDocument   string           `json:"sourceDocument,omitempty"`
	Mode             string           `json:"mode"`
	Markdown         string           `json:"markdown"`
	HTML             string           `json:"html"`
	Hash             string           `json:"hash"`
	LiveHash         string           `json:"liveHash,omitempty"`
	LiveMarkdown     string           `json:"liveMarkdown,omitempty"`
	Missing          bool             `json:"missing,omitempty"`
}

type PassageVersion struct {
	ID      string `json:"id"`
	Created string `json:"created"`
}

// Keep provenance optional for legacy pins. If another editor replaces the
// text or source but keeps the attribute, don't credit the previous version.
func (v PassageVersion) attribute(source, markdown string) string {
	prefix := v.ID + ":" + v.Created + ":"
	return prefix + resourceHash([]byte(prefix+source+"\x00"+markdown))
}

func (e *ReusableEmbed) readVersionAttr(attr string) {
	if attr == "" || len(attr) > 144 {
		return
	}
	id, rest, ok := strings.Cut(attr, ":")
	if !ok || len(id) != 64 {
		return
	}
	if _, err := hex.DecodeString(id); err != nil {
		return
	}
	created, _, ok := strings.Cut(rest, ":")
	seconds, err := strconv.ParseInt(created, 10, 64)
	if !ok || err != nil || seconds <= 0 || seconds > 253402300799 {
		return
	}
	v := PassageVersion{ID: id, Created: created}
	if attr == v.attribute(e.Source, e.Markdown) {
		e.PinnedVersion = &v
	}
}

func (e *ReusableEmbed) selectVersion(req KnowledgeRequest, bt *treenode.BlockTree) error {
	if req.Page < 0 || req.Page > 1000000 {
		return errors.New("invalid version page")
	}
	groups, pages, _ := FullTextSearchHistory(bt.RootID, req.Notebook, "all", HistoryTypeDocID, max(1, req.Page))
	e.VersionPages = pages
	for _, created := range groups {
		for _, item := range FullTextSearchHistoryItems(created, bt.RootID, req.Notebook, "all", HistoryTypeDocID) {
			if item.Notebook != req.Notebook || filepath.Base(item.Path) != bt.RootID+".sy" {
				continue
			}
			id := resourceHash([]byte(item.Path))
			e.Versions = append(e.Versions, PassageVersion{id, created})
			if id != req.EmbedVersion {
				continue
			}
			version, err := loadHistoryDocVersionScoped(item.Path, req.Notebook)
			if err != nil || version.tree == nil || version.rootID != bt.RootID || version.boxID != req.Notebook {
				return errors.New("source version unavailable")
			}
			md, _, err := renderSectionTree(version.tree, bt, e.Source, req.Notebook, nil)
			if err != nil || strings.TrimSpace(md) == "" || strings.Contains(md, "/*scribli-embed-v1*/") {
				return errors.New("passage unavailable in that version")
			}
			e.Selected, e.SelectedMarkdown = id, md
			e.selectedVersion = PassageVersion{id, created}
		}
	}
	if req.EmbedVersion != "" && e.Selected == "" {
		return errors.New("source version expired; refresh the list")
	}
	return nil
}

func (e *ReusableEmbed) candidate() string {
	if e.Selected != "" {
		return e.SelectedMarkdown
	}
	return e.LiveMarkdown
}

func embedDocument(req KnowledgeRequest) (*treenode.BlockTree, error) {
	if req.At != "" || !ast.IsNodeIDPattern(req.Document) {
		return nil, errors.New("select a current destination document")
	}
	bt := treenode.GetBlockTreeInBox(req.Document, req.Notebook)
	if bt == nil || bt.BoxID != req.Notebook || bt.RootID != req.Document {
		return nil, ErrBlockNotFound
	}
	return bt, nil
}

func readReusableEmbed(req KnowledgeRequest, res *KnowledgeResult) error {
	bt, err := embedDocument(req)
	if err != nil {
		return err
	}
	raw, err := readCurrentDocVersionDataLocked(bt)
	if err != nil {
		return err
	}
	tree, err := parseDocVersionTree(raw, req.Document)
	if err != nil {
		return err
	}
	_, err = resolveReusableEmbed(req, res, tree, resourceHash(raw))
	return err
}

func resolveReusableEmbed(req KnowledgeRequest, res *KnowledgeResult, tree *parse.Tree, revision string) (*ast.Node, error) {
	e := &ReusableEmbed{Document: req.Document, ID: req.Object, Mode: "live", Source: req.Target}
	var node *ast.Node
	if req.Object != "" {
		node = treenode.GetNodeInTree(tree, req.Object)
		if node == nil || node.Type != ast.NodeBlockQueryEmbed {
			return nil, errors.New("embed unavailable")
		}
		script := node.ChildByType(ast.NodeBlockQueryEmbedScript)
		if script == nil || script.TokensStr() != reusableScript {
			return nil, errors.New("not a reusable embed")
		}
		e.Source = node.IALAttr(embedSourceAttr)
		if req.Target != "" && req.Target != e.Source {
			return nil, errors.New("embed source changed")
		}
		if pin := node.IALAttr(embedPinAttr); pin != "" {
			raw, err := base64.RawURLEncoding.DecodeString(pin)
			if err != nil || len(raw) == 0 || len(raw) > 65536 {
				return nil, errors.New("invalid pinned passage")
			}
			e.Mode = "pinned"
			e.Markdown = string(raw)
			e.readVersionAttr(node.IALAttr(embedVersionAttr))
		}
	} else if req.Action == "embed" {
		return nil, errors.New("select a placement")
	}
	if !ast.IsNodeIDPattern(e.Source) || e.Source == e.ID || e.Source == req.Document {
		return nil, errors.New("select a different source block")
	}
	bt := treenode.GetBlockTreeInBox(e.Source, req.Notebook)
	if bt != nil && bt.BoxID == req.Notebook {
		e.SourceDocument = bt.RootID
		if bt.ID != bt.RootID && bt.Type != "query_embed" {
			md, err := passageSource(bt)
			if err == nil && strings.TrimSpace(md) != "" && !strings.Contains(md, "/*scribli-embed-v1*/") {
				e.LiveMarkdown = md
				e.LiveHash = resourceHash([]byte(md))
			}
		}
	}
	e.Missing = e.LiveHash == ""
	if req.EmbedVersions || req.EmbedVersion != "" {
		if e.Missing || (req.EmbedVersion != "" && req.EmbedMode != "pinned") {
			return nil, errors.New("select an available block and pin the version")
		}
		if err := e.selectVersion(req, bt); err != nil {
			return nil, err
		}
	}
	if e.Mode == "live" {
		e.Markdown = e.LiveMarkdown
	}
	e.Hash = resourceHash([]byte(e.Markdown))
	e.HTML = publicationPolicy.Sanitize(MarkdownToMarkdownStrHTML(e.Markdown))
	res.Embed = e
	res.Revision = revision
	if req.Action != "embed" {
		if e.Missing || (req.EmbedMode != "live" && req.EmbedMode != "pinned") {
			return nil, errors.New("select a same-notebook source block and live or pinned mode")
		}
		if req.EmbedMode == "pinned" && len(e.candidate()) > 65536 {
			return nil, errors.New("pinned passage exceeds 64 KiB")
		}
		raw, _ := json.Marshal([]any{util.WorkspaceEpoch(), req.Notebook, req.Document, revision, e.ID, e.Source, e.LiveHash, req.EmbedMode, e.Selected, resourceHash([]byte(e.candidate()))})
		res.Plan = resourceHash(raw)
	}
	return node, nil
}

func passageSource(bt *treenode.BlockTree) (string, error) {
	raw, err := readCurrentDocVersionDataLocked(bt)
	if err != nil {
		return "", err
	}
	tree, err := parseDocVersionTree(raw, bt.RootID)
	if err != nil {
		return "", err
	}
	md, _, err := renderSectionTree(tree, bt, bt.ID, bt.BoxID, nil)
	return md, err
}

// Historical readers own a private tree. Keep the placement ID for comparison,
// but never send an executable query or resolve a current source by that ID.
func renderCapturedPassages(tree *parse.Tree) {
	ast.Walk(tree.Root, func(n *ast.Node, enter bool) ast.WalkStatus {
		if !enter || n.Type != ast.NodeBlockQueryEmbed {
			return ast.WalkContinue
		}
		script := n.ChildByType(ast.NodeBlockQueryEmbedScript)
		if script == nil || script.TokensStr() != reusableScript {
			return ast.WalkContinue
		}
		text := Conf.Language(350)
		if pin := n.IALAttr(embedPinAttr); pin != "" {
			text = Conf.Language(351)
			if len(pin) <= base64.RawURLEncoding.EncodedLen(65536) {
				if raw, err := base64.RawURLEncoding.DecodeString(pin); err == nil && len(raw) > 0 {
					text = string(raw)
				}
			}
		}
		for n.FirstChild != nil {
			n.FirstChild.Unlink()
		}
		n.Type = ast.NodeParagraph
		n.RemoveIALAttr(embedPinAttr)
		n.RemoveIALAttr(embedVersionAttr)
		n.RemoveIALAttr(embedSourceAttr)
		n.AppendChild(&ast.Node{Type: ast.NodeText, Tokens: []byte(text)})
		return ast.WalkSkipChildren
	})
}

// Expand only on private export trees. A passage is a single level of
// content, not an instruction to execute another embedded query.
func expandReusableEmbeds(tree *parse.Tree, box string) {
	var nodes []*ast.Node
	ast.Walk(tree.Root, func(n *ast.Node, enter bool) ast.WalkStatus {
		if enter && n.Type == ast.NodeBlockQueryEmbed {
			if script := n.ChildByType(ast.NodeBlockQueryEmbedScript); script != nil && script.TokensStr() == reusableScript {
				nodes = append(nodes, n)
			}
		}
		return ast.WalkContinue
	})
	for _, n := range nodes {
		var md string
		if pin := n.IALAttr(embedPinAttr); pin != "" {
			if raw, err := base64.RawURLEncoding.DecodeString(pin); err == nil && len(raw) <= 65536 {
				md = string(raw)
			}
		} else if source := n.IALAttr(embedSourceAttr); ast.IsNodeIDPattern(source) && ast.IsNodeIDPattern(box) {
			if bt := treenode.GetBlockTreeInBox(source, box); bt != nil && bt.BoxID == box && bt.ID != bt.RootID {
				md, _ = passageSource(bt)
			}
		}
		body := parse.Parse("", []byte(md), NewLute().ParseOptions)
		invalid := strings.TrimSpace(md) == ""
		ast.Walk(body.Root, func(child *ast.Node, enter bool) ast.WalkStatus {
			if enter && child.Type == ast.NodeBlockQueryEmbed {
				invalid = true
			}
			return ast.WalkContinue
		})
		if invalid {
			body = parse.Parse("", []byte("[Unavailable passage]"), NewLute().ParseOptions)
		}
		for child := body.Root.FirstChild; child != nil; {
			next := child.Next
			child.Unlink()
			if child.Type != ast.NodeKramdownBlockIAL {
				n.InsertBefore(child)
			}
			child = next
		}
		n.Unlink()
	}
}

type embedWrite struct {
	original []byte
	req      KnowledgeRequest
	result   *KnowledgeResult
}

func (tx *Transaction) applyReusableEmbed(w *embedWrite) error {
	req, res := w.req, w.result
	bt, err := embedDocument(req)
	if err != nil {
		return err
	}
	raw, err := readDocumentWithOriginal(bt, &w.original)
	if err != nil {
		return err
	}
	if resourceHash(raw) != req.Revision {
		return errors.New("destination changed; preview again")
	}
	tree, err := filesys.LoadTreeByData(raw, bt.BoxID, bt.Path, tx.luteEngine)
	if err != nil {
		return err
	}
	if tree.ID != req.Document || tree.Box != req.Notebook {
		return ErrBlockNotFound
	}
	node, err := resolveReusableEmbed(req, res, tree, req.Revision)
	if err != nil {
		return err
	}
	if req.Plan != res.Plan {
		return errors.New("embed changed; preview again")
	}
	if node == nil {
		node = &ast.Node{ID: ast.NewNodeID(), Type: ast.NodeBlockQueryEmbed}
		node.SetIALAttr("id", node.ID)
		node.SetIALAttr(embedSourceAttr, req.Target)
		for _, typ := range []ast.NodeType{ast.NodeOpenBrace, ast.NodeOpenBrace, ast.NodeBlockQueryEmbedScript, ast.NodeCloseBrace, ast.NodeCloseBrace} {
			child := &ast.Node{Type: typ}
			if typ == ast.NodeBlockQueryEmbedScript {
				child.Tokens = []byte(reusableScript)
			}
			node.AppendChild(child)
		}
		tree.Root.AppendChild(node)
	}
	node.RemoveIALAttr(embedVersionAttr)
	if req.EmbedMode == "pinned" {
		node.SetIALAttr(embedPinAttr, base64.RawURLEncoding.EncodeToString([]byte(res.Embed.candidate())))
		if res.Embed.Selected != "" {
			node.SetIALAttr(embedVersionAttr, res.Embed.selectedVersion.attribute(res.Embed.Source, res.Embed.SelectedMarkdown))
		}
	} else {
		node.RemoveIALAttr(embedPinAttr)
	}
	treenode.RefreshUpdated(node)
	tx.trees[tree.ID] = tree
	w.req.Object = node.ID
	return nil
}

func writeReusableEmbed(req KnowledgeRequest, res *KnowledgeResult) error {
	if req.Plan == "" || req.Revision == "" {
		return errors.New("preview the embed before applying")
	}
	FlushTxQueue()
	w := &embedWrite{req: req, result: res}
	tx := &Transaction{embedWrite: w}
	if err := PerformTxSync(tx); err != nil {
		return err
	}
	if tx.state.Load() != 2 || w.req.Object == "" {
		return errors.New("embed not saved")
	}
	ReloadProtyle(req.Document)
	w.req.Action = "embed"
	w.req.EmbedVersion = ""
	w.req.EmbedVersions = false
	res.Plan = ""
	HoldBoxReadLock(req.Notebook)
	defer ReleaseBoxReadLock(req.Notebook)
	return readReusableEmbed(w.req, res)
}
