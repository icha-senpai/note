package mcp

import (
	"context"
	"net/http/httptest"
	"sync/atomic"
	"testing"

	"github.com/icha-senpai/note/inkwell/mcp/tools"
	"github.com/icha-senpai/note/inkwell/util"
	mcpsdk "github.com/modelcontextprotocol/go-sdk/mcp"
)

func TestPhaseBMCPProtocolAdmission(t *testing.T) {
	server := newServer()
	var localCalls, externalCalls atomic.Int32
	syncTool(server, "phase_b_local", &tools.Tool{
		Name: "phase_b_local", InputSchema: tools.ToolSchema{Type: "object"},
		Handler: func(map[string]any) (tools.CallToolResult, error) {
			localCalls.Add(1)
			return tools.CallToolResult{Content: []tools.ContentItem{{Type: "text", Text: "local"}}}, nil
		},
	})
	syncTool(server, "phase_b_external", &tools.Tool{
		Name: "phase_b_external", Source: "native", EffectScope: tools.EffectScopeExternal,
		ActionEffects: map[string]tools.ToolEffects{"": {ExternalCost: true}},
		InputSchema:   tools.ToolSchema{Type: "object"},
		Handler: func(map[string]any) (tools.CallToolResult, error) {
			externalCalls.Add(1)
			return tools.CallToolResult{Content: []tools.ContentItem{{Type: "text", Text: "external"}}}, nil
		},
	})
	httpServer := httptest.NewServer(newHTTPHandler(server))
	defer httpServer.Close()
	client := mcpsdk.NewClient(&mcpsdk.Implementation{Name: "phase-b", Version: "1"}, nil)
	session, err := client.Connect(t.Context(), &mcpsdk.StreamableClientTransport{Endpoint: httpServer.URL}, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer session.Close()
	run, err := util.BeginWorkspaceRestore(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if err = run.LockWrites(context.Background()); err != nil {
		run.Finish(false)
		t.Fatal(err)
	}
	call := func(name string) *mcpsdk.CallToolResult {
		t.Helper()
		result, err := session.CallTool(t.Context(), &mcpsdk.CallToolParams{Name: name})
		if err != nil {
			t.Fatal(err)
		}
		return result
	}
	if result := call("phase_b_local"); !result.IsError || localCalls.Load() != 0 {
		t.Fatalf("applying allowed local MCP invocation: %+v", result)
	} else if len(result.Content) != 1 {
		t.Fatalf("unexpected denial content: %+v", result.Content)
	} else if text, ok := result.Content[0].(*mcpsdk.TextContent); !ok || text.Text != util.ErrWorkspaceRestoreBusy.Error() {
		t.Fatalf("unexpected denial reason: %+v", result.Content)
	}
	if result := call("phase_b_external"); result.IsError || externalCalls.Load() != 1 {
		t.Fatalf("applying blocked external MCP invocation: %+v", result)
	}
	run.Finish(false)
	if result := call("phase_b_local"); result.IsError || localCalls.Load() != 1 {
		t.Fatalf("reopened admission did not allow local MCP: %+v", result)
	}
}
