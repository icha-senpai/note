// Scribli - Refactor your thinking
// SPDX-License-Identifier: AGPL-3.0-or-later

package model

import (
	"crypto/rand"
	"crypto/sha256"
	"errors"
	"path"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/icha-senpai/note/inkwell/treenode"
	"github.com/icha-senpai/note/inkwell/util"
	"github.com/icha-senpai/note/third_party/forks/lute/ast"
)

// Grants belong to this running workspace only, never to the synced journal.
type OpenAIGrant struct {
	FullMCP   bool      `json:"fullMCP,omitempty"`
	Document  string    `json:"document,omitempty"`
	Notebook  string    `json:"notebook"`
	Expires   time.Time `json:"expires"`
	workspace string
	epoch     string
	digest    [32]byte
}

var connectorGrants = struct {
	sync.Mutex
	byBox map[string]OpenAIGrant
}{byBox: map[string]OpenAIGrant{}}

func revokeConnector(box string) {
	connectorGrants.Lock()
	delete(connectorGrants.byBox, box)
	connectorGrants.Unlock()
}

func (g OpenAIGrant) active() bool {
	return g.workspace == util.DataDir && g.epoch == util.WorkspaceEpoch() && time.Now().Before(g.Expires)
}

func OpenAIConnection(token string) (OpenAIGrant, bool) {
	digest := sha256.Sum256([]byte(token))
	connectorGrants.Lock()
	defer connectorGrants.Unlock()
	for _, g := range connectorGrants.byBox {
		if g.digest == digest && g.active() {
			return g, true
		}
	}
	return OpenAIGrant{}, false
}

func connectorControl(req KnowledgeRequest, access KnowledgeAccess) (*KnowledgeResult, error) {
	box := req.Notebook
	res := &KnowledgeResult{Notebook: box}
	connectorGrants.Lock()
	defer connectorGrants.Unlock()
	if req.Action == "openai_revoke" {
		delete(connectorGrants.byBox, box)
		return res, nil
	}
	full := req.Action == "openai_grant_full"
	if full || req.Action == "openai_grant" || req.Action == "openai_grant_document" {
		if full && access.MCP != "manage" {
			return nil, errors.New("full MCP requires manage access on the issuing notebook")
		}
		if !access.allows("mcp", "get") {
			return nil, errors.New("enable notebook MCP read access first")
		}
		if req.Action == "openai_grant_document" {
			if !ast.IsNodeIDPattern(req.Document) {
				return nil, ErrInvalidID
			}
			bt := treenode.GetBlockTreeInBox(req.Document, box)
			if bt == nil || bt.BoxID != box || bt.RootID != req.Document || bt.ID != req.Document {
				return nil, ErrBlockNotFound
			}
		} else if req.Document != "" {
			return nil, errors.New("use document-only consent for a single document")
		}
		token := "scribli_local_" + rand.Text() + rand.Text()
		connectorGrants.byBox[box] = OpenAIGrant{FullMCP: full, Notebook: box, Document: req.Document, workspace: util.DataDir, epoch: util.WorkspaceEpoch(), Expires: time.Now().UTC().Add(time.Hour), digest: sha256.Sum256([]byte(token))}
		res.ConnectorToken = token
	}
	if grant := connectorGrants.byBox[box]; grant.active() {
		res.Connector = &grant
	}
	return res, nil
}

func applyConnectorAccess(box, level string) {
	connectorGrants.Lock()
	defer connectorGrants.Unlock()
	if level == "off" || level != "manage" && connectorGrants.byBox[box].FullMCP {
		delete(connectorGrants.byBox, box)
	}
}

type ConnectorDocument struct {
	ID    string `json:"id"`
	Title string `json:"title"`
	URL   string `json:"url"`
	Text  string `json:"text,omitempty"`
}

var errConnectorUnavailable = errors.New("notebook connection unavailable")

// Render a private parse without expanding live or pinned passages. A
// document grant must never read another document to complete its export.
func connectorDocumentText(bt *treenode.BlockTree) (string, error) {
	raw, err := readCurrentDocVersionDataLocked(bt)
	if err != nil {
		return "", err
	}
	tree, err := parseDocVersionTree(raw, "")
	if err != nil || tree.Root.ID != bt.ID {
		return "", errConnectorUnavailable
	}
	var embeds []*ast.Node
	ast.Walk(tree.Root, func(n *ast.Node, enter bool) ast.WalkStatus {
		if enter && n.Type == ast.NodeBlockQueryEmbed {
			embeds = append(embeds, n)
			return ast.WalkSkipChildren
		}
		return ast.WalkContinue
	})
	for _, n := range embeds {
		n.Unlink()
	}
	text, _, err := renderSectionTree(tree, bt, bt.ID, bt.BoxID, nil)
	return text, err
}

// Read under the same lifecycle and journal locks as desktop knowledge reads.
// The notebook is selected solely by the grant, never by a tool argument.
func (g OpenAIGrant) Documents(query, id string) ([]ConnectorDocument, error) {
	release, err := util.TryWorkspaceWriteAtEpoch(g.epoch)
	if err != nil {
		return nil, errConnectorUnavailable
	}
	defer release()
	knowledgeLock.Lock()
	defer knowledgeLock.Unlock()
	box := g.Notebook
	if !ast.IsNodeIDPattern(box) {
		return nil, errConnectorUnavailable
	}
	HoldBoxReadLock(box)
	defer ReleaseBoxReadLock(box)
	valid := func() bool {
		connectorGrants.Lock()
		defer connectorGrants.Unlock()
		return g.active() && connectorGrants.byBox[box] == g
	}
	if !valid() {
		return nil, errConnectorUnavailable
	}
	journalPath, err := knowledgePath(box)
	if err != nil || IsEncryptedBox(box) && !IsBoxUnlocked(box) {
		return nil, errConnectorUnavailable
	}
	j, err := readKnowledge(journalPath, box)
	if err != nil {
		return nil, errConnectorUnavailable
	}
	access, err := j.access()
	if err != nil || !access.allows("mcp", "get") {
		return nil, errConnectorUnavailable
	}
	doc := func(bt *treenode.BlockTree) ConnectorDocument {
		title := bt.HPath
		if g.Document != "" {
			title = path.Base(title)
		}
		return ConnectorDocument{ID: bt.ID, Title: title, URL: "scribli://blocks/" + bt.ID}
	}
	if id != "" {
		if !ast.IsNodeIDPattern(id) || g.Document != "" && id != g.Document {
			return nil, ErrBlockNotFound
		}
		bt := treenode.GetBlockTreeInBox(id, box)
		if bt == nil || bt.BoxID != box || bt.ID != bt.RootID {
			return nil, ErrBlockNotFound
		}
		d := doc(bt)
		if g.Document != "" {
			d.Text, err = connectorDocumentText(bt)
		} else {
			d.Text, _, err = (&knowledgeState{}).sectionSource(box, id)
		}
		if err != nil || !valid() {
			return nil, errConnectorUnavailable
		}
		if len(d.Text) > 512<<10 {
			return nil, errors.New("document exceeds the 512 KiB connector limit")
		}
		return []ConnectorDocument{d}, nil
	}
	if utf8.RuneCountInString(query) > 512 || strings.TrimSpace(query) == "" {
		return nil, errors.New("enter a document title or path")
	}
	query = strings.ToLower(strings.TrimSpace(query))
	results := []ConnectorDocument{}
	if g.Document != "" {
		bt := treenode.GetBlockTreeInBox(g.Document, box)
		if bt == nil || bt.BoxID != box || bt.ID != g.Document || bt.RootID != g.Document || !valid() {
			return nil, errConnectorUnavailable
		}
		d := doc(bt)
		if strings.Contains(strings.ToLower(d.Title), query) {
			results = append(results, d)
		}
		return results, nil
	}
	err = treenode.VisitDocumentTitles(box, func(id, title string) {
		if !strings.Contains(strings.ToLower(title), query) {
			return
		}
		item := ConnectorDocument{ID: id, Title: title, URL: "scribli://blocks/" + id}
		at, found := slices.BinarySearchFunc(results, item, func(a, b ConnectorDocument) int {
			if c := strings.Compare(a.Title, b.Title); c != 0 {
				return c
			}
			return strings.Compare(a.ID, b.ID)
		})
		if !found && at < 50 {
			results = slices.Insert(results, at, item)
			results = results[:min(50, len(results))]
		}
	})
	if err != nil || !valid() {
		return nil, errConnectorUnavailable
	}
	return results, nil
}
