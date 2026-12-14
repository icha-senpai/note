// Scribli - Refactor your thinking
// SPDX-License-Identifier: AGPL-3.0-or-later

package model

import (
	"strings"
	"testing"
	"time"

	"github.com/icha-senpai/note/inkwell/conf"
	"github.com/icha-senpai/note/inkwell/util"
)

func TestDocumentConnectorNeverWidensScope(t *testing.T) {
	f := setupFileOperationTest(t)
	Conf.Sync = conf.NewSync()
	defer revokeConnector(f.box.ID)
	req := KnowledgeRequest{Notebook: f.box.ID, Action: "openai_grant_document", Document: f.sourceID}
	for _, source := range []string{"agent", "http", "mcp"} {
		if _, err := Knowledge(req, source); err == nil {
			t.Fatal("non-desktop document grant", source)
		}
	}
	res, err := Knowledge(req, "local-ui")
	if err != nil || res.Connector.Document != f.sourceID {
		t.Fatal("document grant", err)
	}
	for _, id := range []string{"", f.childID, f.box.ID} {
		req.Document = id
		if _, err = Knowledge(req, "local-ui"); err == nil {
			t.Fatal("accepted non-document", id)
		}
	}
	req.Document, req.Action = f.sourceID, "openai_grant"
	if _, err = Knowledge(req, "local-ui"); err == nil {
		t.Fatal("silently widened grant")
	}
	current, ok := OpenAIConnection(res.ConnectorToken)
	if !ok || current.Document != f.sourceID {
		t.Fatal("invalid request replaced original grant")
	}
	if rows, err := current.Documents("Target", ""); err != nil || len(rows) != 0 {
		t.Fatal("sibling visible", err)
	}
	if _, err := current.Documents("", "20260718000002-abcdefg"); err == nil {
		t.Fatal("sibling readable")
	}
	if rows, err := current.Documents("Source", ""); err != nil || len(rows) != 1 || rows[0].ID != f.sourceID {
		t.Fatal("selected document missing", err)
	}
}

func TestFullMCPDesktopConsent(t *testing.T) {
	f := setupFileOperationTest(t)
	Conf.Sync = conf.NewSync()
	box := f.box.ID
	defer revokeConnector(box)
	req := KnowledgeRequest{Notebook: box, Action: "openai_grant_full"}
	for _, source := range []string{"http", "mcp", "agent"} {
		if _, err := Knowledge(req, source); err == nil {
			t.Fatal("full grant outside desktop", source)
		}
	}
	for _, level := range []string{"off", "read", "edit"} {
		if _, err := connectorControl(req, KnowledgeAccess{MCP: level}); err == nil {
			t.Fatal("issued workspace grant at", level)
		}
	}
	res, err := Knowledge(req, "local-ui")
	if err != nil || res.Connector == nil || !res.Connector.FullMCP {
		t.Fatal("full grant unavailable", err)
	}
	req.Document = f.sourceID
	if _, err := Knowledge(req, "local-ui"); err == nil {
		t.Fatal("accepted ambiguous scope")
	}
	if current, ok := OpenAIConnection(res.ConnectorToken); !ok || !current.FullMCP {
		t.Fatal("invalid scope replaced full grant")
	}
	applyConnectorAccess(box, "edit")
	if _, ok := OpenAIConnection(res.ConnectorToken); ok {
		t.Fatal("full grant survived downgrade")
	}
}

func TestLocalConnectorConsent(t *testing.T) {
	f := setupFileOperationTest(t)
	Conf.Sync = conf.NewSync()
	box := f.box.ID
	t.Cleanup(func() { revokeConnector(box) })
	req := KnowledgeRequest{Action: "openai_grant", Notebook: box}
	for _, source := range []string{"http", "mcp", "agent"} {
		if _, err := Knowledge(req, source); err == nil {
			t.Fatalf("%s granted access", source)
		}
	}
	grant := func() string {
		t.Helper()
		r, err := Knowledge(req, "local-ui")
		if err != nil || r.ConnectorToken == "" || time.Until(r.Connector.Expires) > time.Hour {
			t.Fatal("invalid desktop grant", err)
		}
		return r.ConnectorToken
	}
	first := grant()
	old, ok := OpenAIConnection(first)
	if !ok {
		t.Fatal("new grant unavailable")
	}
	second := grant()
	if _, ok = OpenAIConnection(first); ok {
		t.Fatal("replaced grant still accepted")
	}
	if _, err := old.Documents("", f.sourceID); err == nil {
		t.Fatal("cached connection survived replacement")
	}
	status, err := Knowledge(KnowledgeRequest{Notebook: box, Action: "openai_status"}, "local-ui")
	if err != nil || status.Connector == nil || status.ConnectorToken != "" {
		t.Fatal("status must not reissue a token", err)
	}
	current, ok := OpenAIConnection(second)
	if !ok {
		t.Fatal("replacement inactive")
	}
	query := strings.Repeat("\u754c", 512)
	if rows, err := current.Documents(query, ""); err != nil || len(rows) != 0 {
		t.Fatal("valid multibyte search rejected", err)
	}
	if _, err := current.Documents(query+"x", ""); err == nil {
		t.Fatal("accepted more than 512 characters")
	}
	root := util.DataDir
	util.DataDir = t.TempDir()
	_, ok = OpenAIConnection(second)
	util.DataDir = root
	if ok {
		t.Fatal("grant applied in another workspace")
	}
	current.Expires = time.Now().Add(-time.Second)
	connectorGrants.Lock()
	connectorGrants.byBox[box] = current
	connectorGrants.Unlock()
	if _, ok = OpenAIConnection(second); ok {
		t.Fatal("expired grant accepted")
	}
	third := grant()
	policy := KnowledgeRequest{Action: "access", Notebook: box, Revision: "initial", Access: &KnowledgeAccess{HTTP: "manage", MCP: "off"}}
	res, err := Knowledge(policy, "local-ui")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = Knowledge(req, "local-ui"); err == nil {
		t.Fatal("granted while MCP disabled")
	}
	policy.Access.MCP, policy.Revision = "read", res.Revision
	if _, err = Knowledge(policy, "local-ui"); err != nil {
		t.Fatal(err)
	}
	if _, ok = OpenAIConnection(third); ok {
		t.Fatal("reenabling MCP revived revoked grant")
	}
}
