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

	"github.com/icha-senpai/note/kernel/treenode"
	"github.com/icha-senpai/note/kernel/util"
	"github.com/icha-senpai/note/third_party/forks/lute/ast"
)

// Grants belong to this running workspace only, never to the synced journal.
type OpenAIGrant struct {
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
	if req.Action == "openai_grant" || req.Action == "openai_grant_document" {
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
		connectorGrants.byBox[box] = OpenAIGrant{Notebook: box, Document: req.Document, workspace: util.DataDir, epoch: util.WorkspaceEpoch(), Expires: time.Now().UTC().Add(time.Hour), digest: sha256.Sum256([]byte(token))}
		res.ConnectorToken = token
	}
	if grant := connectorGrants.byBox[box]; grant.active() {
		res.Connector = &grant
	}
	return res, nil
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
	query = strings.ToLower(strings.TrimSpace(query))
	if query == "" || len(query) > 512 {
		return nil, errors.New("enter a document title or path")
	}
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
	seen := map[string]bool{}
	for _, bt := range treenode.GetBlockTreesByBoxID(box) {
		if bt.BoxID == box && bt.ID == bt.RootID && !seen[bt.ID] && strings.Contains(strings.ToLower(bt.HPath), query) {
			seen[bt.ID] = true
			results = append(results, doc(bt))
		}
	}
	slices.SortFunc(results, func(a, b ConnectorDocument) int { return strings.Compare(a.Title+a.ID, b.Title+b.ID) })
	if !valid() {
		return nil, errConnectorUnavailable
	}
	return results[:min(50, len(results))], nil
}
