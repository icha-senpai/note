package agent

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/icha-senpai/note/inkwell/mcp/tools"
	"github.com/icha-senpai/note/inkwell/util"
	"github.com/sashabaranov/go-openai"
)

func TestPhaseBAgentCancelledToolRetainsLease(t *testing.T) {
	started, finish := make(chan struct{}), make(chan struct{})
	tool := &tools.Tool{Name: "phase_b_blocked", InputSchema: tools.ToolSchema{Type: "object"}, Handler: func(map[string]any) (tools.CallToolResult, error) {
		close(started)
		<-finish
		return tools.CallToolResult{}, nil
	}}
	if err := tools.SetTool(tool.Name, tool); err != nil {
		t.Fatal(err)
	}
	defer tools.RemoveToolIf(tool.Name, tool)
	ctx, cancel := context.WithCancel(context.Background())
	type result struct{ failed, unknown bool }
	done := make(chan result, 1)
	go func() {
		_, failed, unknown := executeTool(ctx, openai.ToolCall{Function: openai.FunctionCall{Name: tool.Name, Arguments: "{}"}}, "test")
		done <- result{failed, unknown}
	}()
	<-started
	cancel()
	if got := <-done; !got.failed || !got.unknown {
		t.Fatalf("cancel result %+v", got)
	}
	run, err := util.BeginWorkspaceRestore(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	drain, stop := context.WithTimeout(context.Background(), 25*time.Millisecond)
	if err = run.LockWrites(drain); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("running handler lease not retained: %v", err)
	}
	stop()
	run.Finish(false)
	close(finish)
}
