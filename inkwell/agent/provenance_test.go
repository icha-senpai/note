// Scribli - Refactor your thinking
// SPDX-License-Identifier: AGPL-3.0-or-later

package agent

import (
	"context"
	"encoding/json"
	"path/filepath"
	"testing"

	"github.com/icha-senpai/note/inkwell/conf"
	"github.com/icha-senpai/note/inkwell/mcp/tools"
	"github.com/icha-senpai/note/inkwell/model"
	"github.com/icha-senpai/note/inkwell/util"
	"github.com/icha-senpai/note/third_party/forks/lute/ast"
	"github.com/sashabaranov/go-openai"
)

func TestAgentPropertyProvenance(t *testing.T) {
	old, dir := model.Conf, util.DataDir
	t.Cleanup(func() { model.Conf, util.DataDir = old, dir })
	util.DataDir = filepath.Join(t.TempDir(), "data")
	model.Conf = model.NewAppConf()
	model.Conf.Sync = conf.NewSync()
	model.Conf.FileTree = conf.NewFileTree()
	model.Conf.NotebookCrypto = conf.NewNotebookCrypto()
	box := &model.Box{ID: ast.NewNodeID()}
	settings := conf.NewBoxConf()
	settings.Closed = false
	if err := box.SaveConf(settings); err != nil {
		t.Fatal(err)
	}
	req := model.KnowledgeRequest{Notebook: box.ID, Action: "define", Revision: "initial", Field: model.KnowledgeField{Name: "Count", Type: "number"}}
	initial, err := model.Knowledge(req, "local-ui")
	if err != nil {
		t.Fatal(err)
	}
	req.Field = initial.Fields[0]
	args := map[string]any{"action": "set", "notebook": box.ID, "field": req.Field, "revision": initial.Revision, "value": 0, "source": "local-ui"}
	call := func(expectError bool) {
		t.Helper()
		body, e := json.Marshal(args)
		if e != nil {
			t.Fatal(e)
		}
		text, failed, unknown := executeTool(context.Background(), openai.ToolCall{ID: "test-call", Function: openai.FunctionCall{Name: "knowledge", Arguments: string(body)}}, "test-session")
		if failed != expectError || unknown {
			t.Fatalf("agent call: %s", text)
		}
	}
	call(false)
	req.Action = "provenance"
	trace, err := model.Knowledge(req, "http")
	if err != nil || trace.Total != 1 || trace.Provenance[0].Source != "agent" {
		t.Fatal("agent attribution", err)
	}
	args["revision"], args["value"], args["_sessionID"] = trace.Revision, 1, "not-an-agent"
	reply, err := tools.InvokeTool(context.Background(), tools.GetTool("knowledge"), args)
	if err != nil || reply.IsError {
		t.Fatal("MCP call", err, reply.Content)
	}
	trace, err = model.Knowledge(req, "http")
	if err != nil || trace.Total != 2 || trace.Provenance[0].Source != "mcp" {
		t.Fatal("MCP attribution", err)
	}
	policy, err := model.Knowledge(model.KnowledgeRequest{Action: "access", Notebook: box.ID, Revision: trace.Revision, Access: &model.KnowledgeAccess{HTTP: "manage", MCP: "read"}}, "local-ui")
	if err != nil {
		t.Fatal(err)
	}
	args["revision"], args["value"] = policy.Revision, 2
	call(true)
	trace, err = model.Knowledge(req, "http")
	if err != nil || trace.Total != 2 || trace.Revision != policy.Revision {
		t.Fatal("agent used HTTP permissions", err)
	}
}
