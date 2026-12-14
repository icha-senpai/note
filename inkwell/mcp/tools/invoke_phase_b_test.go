package tools

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/icha-senpai/note/inkwell/util"
)

func TestPhaseBToolAdmissionAndControls(t *testing.T) {
	tests := []struct {
		tool *Tool
		args map[string]any
		want bool
	}{
		{RepoTool, map[string]any{"action": " CHECKOUT "}, true},
		{RepoTool, map[string]any{"action": "file_rollback"}, true},
		{RepoTool, map[string]any{"action": "list"}, false},
		{APICallTool, map[string]any{"path": " /api/repo/checkoutRepo "}, true},
		{APICallTool, map[string]any{"path": "/api/repo/rollbackRepoSnapshotFile", "method": "POST"}, true},
		{APICallTool, map[string]any{"path": "/api/repo/checkoutRepo/extra"}, false},
		{APICallTool, map[string]any{"path": "/api/repo/checkoutRepo", "method": "GET"}, false},
	}
	for _, test := range tests {
		if got := restoreControlTool(test.tool, test.args); got != test.want {
			t.Errorf("control %s %#v = %v", test.tool.Name, test.args, got)
		}
	}
	fake := *RepoTool
	if restoreControlTool(&fake, map[string]any{"action": "checkout"}) {
		t.Fatal("non-native-identity tool exempted")
	}
	if !safeRestoreTool(APICallTool, map[string]any{"path": "/api/repo/getWorkspaceRestoreState"}) {
		t.Fatal("state tool not exempt")
	}

	run, err := util.BeginWorkspaceRestore(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	defer run.Finish(false)
	if err = run.LockWrites(context.Background()); err != nil {
		t.Fatal(err)
	}
	handler := func(map[string]any) (CallToolResult, error) { return CallToolResult{}, nil }
	local := &Tool{Source: "native", Handler: handler, ActionEffects: map[string]ToolEffects{"": {LocalRead: true}}}
	unknown := &Tool{Handler: handler}
	external := &Tool{Source: "native", EffectScope: EffectScopeExternal, Handler: handler,
		ActionEffects: map[string]ToolEffects{"": {ExternalCost: true}}}
	for _, tool := range []*Tool{local, unknown} {
		if _, err := InvokeTool(context.Background(), tool, nil); !errors.Is(err, util.ErrWorkspaceRestoreBusy) {
			t.Errorf("local/unknown tool error = %v", err)
		}
	}
	if _, err := InvokeTool(context.Background(), external, nil); err != nil {
		t.Fatalf("external tool blocked: %v", err)
	}
}

func TestPhaseBLegacyToolLeaseOutlivesCancellation(t *testing.T) {
	started := make(chan struct{})
	finish := make(chan struct{})
	done := make(chan error, 1)
	tool := &Tool{Handler: func(map[string]any) (CallToolResult, error) {
		close(started)
		<-finish
		return CallToolResult{}, nil
	}}
	ctx, cancel := context.WithCancel(context.Background())
	go func() {
		_, err := InvokeTool(ctx, tool, nil)
		done <- err
	}()
	<-started
	cancel()
	run, err := util.BeginWorkspaceRestore(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	drainCtx, stop := context.WithTimeout(context.Background(), 25*time.Millisecond)
	defer stop()
	if err = run.LockWrites(drainCtx); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("restore did not wait for running handler: %v", err)
	}
	run.Finish(false)
	close(finish)
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	run, err = util.BeginWorkspaceRestore(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	defer run.Finish(false)
	if err = run.LockWrites(context.Background()); err != nil {
		t.Fatal(err)
	}
}
