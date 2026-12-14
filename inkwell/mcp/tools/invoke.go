package tools

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"path"
	"strings"

	"github.com/icha-senpai/note/inkwell/util"
)

func restoreControlTool(tool *Tool, args map[string]any) bool {
	if tool == nil || tool.Source != "native" {
		return false
	}
	if tool == RepoTool {
		action, _ := args["action"].(string)
		switch strings.ToLower(strings.TrimSpace(action)) {
		case "checkout", "file_rollback":
			return true
		}
	}
	if tool == APICallTool {
		method, _ := args["method"].(string)
		method = strings.ToUpper(strings.TrimSpace(method))
		if method == "" {
			method = http.MethodPost
		}
		raw, _ := args["path"].(string)
		parsed, err := url.ParseRequestURI(strings.TrimSpace(raw))
		if err != nil || parsed.IsAbs() || parsed.Host != "" || method != http.MethodPost {
			return false
		}
		switch path.Clean(parsed.Path) {
		case "/api/repo/checkoutRepo", "/api/repo/rollbackRepoSnapshotFile":
			return true
		}
	}
	return false
}

func safeRestoreTool(tool *Tool, args map[string]any) bool {
	if tool != APICallTool || tool.Source != "native" {
		return false
	}
	raw, _ := args["path"].(string)
	parsed, err := url.ParseRequestURI(strings.TrimSpace(raw))
	if err != nil || parsed.IsAbs() || parsed.Host != "" {
		return false
	}
	switch path.Clean(parsed.Path) {
	case "/api/system/bootProgress", "/api/system/version", "/api/system/currentTime",
		"/api/system/getConf", "/api/repo/getWorkspaceRestoreState",
		"/api/system/loginAuth", "/api/system/logoutAuth", "/api/ai/agent/frontendToolResult":
		return true
	}
	return false
}

type agentInvocation struct{}

// Keep caller attribution out of model-supplied arguments.
func InvokeAgentTool(ctx context.Context, tool *Tool, args map[string]any) (CallToolResult, error) {
	return InvokeTool(context.WithValue(ctx, agentInvocation{}, true), tool, args)
}

func invocationSource(ctx context.Context) string {
	if ctx.Value(agentInvocation{}) == true {
		return "agent"
	}
	return "mcp"
}

func InvokeTool(ctx context.Context, tool *Tool, args map[string]any) (CallToolResult, error) {
	if tool == nil {
		return CallToolResult{}, errors.New("tool is not configured")
	}
	if err := ctx.Err(); err != nil {
		return CallToolResult{}, err
	}
	action, _ := args["action"].(string)
	action = strings.ToLower(strings.TrimSpace(action))
	effects, known := tool.EffectsForArgs(args, action)
	externalOnly := tool.Source == "native" && tool.EffectScope == EffectScopeExternal && known &&
		!effects.LocalRead && !effects.LocalWrite && !effects.LocalStateWrite
	if !restoreControlTool(tool, args) && !safeRestoreTool(tool, args) && !externalOnly {
		release, err := util.TryWorkspaceWrite()
		if err != nil {
			return CallToolResult{}, err
		}
		defer release()
	}
	if tool.ContextHandler != nil {
		return tool.ContextHandler(ctx, args)
	}
	if tool.Handler != nil {
		return tool.Handler(args)
	}
	return CallToolResult{}, errors.New("tool handler is not configured")
}
