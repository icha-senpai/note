// Scribli - Refactor your thinking
// SPDX-License-Identifier: AGPL-3.0-or-later

package model

import (
	"testing"
	"time"

	"github.com/icha-senpai/note/kernel/conf"
	"github.com/icha-senpai/note/kernel/util"
)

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
