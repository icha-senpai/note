// Scribli - Refactor your thinking
// Copyright (c) 2020-present, Scribli
//
// This program is free software: you can redistribute it and/or modify
// it under the terms of the GNU Affero General Public License as published by
// the Free Software Foundation, either version 3 of the License, or
// (at your option) any later version.
//
// This program is distributed in the hope that it will be useful,
// but WITHOUT ANY WARRANTY; without even the implied warranty of
// MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
// GNU Affero General Public License for more details.
//
// You should have received a copy of the GNU Affero General Public License
// along with this program.  If not, see <https://www.gnu.org/licenses/>.

package mcp

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync"

	"github.com/gin-gonic/gin"
	"github.com/icha-senpai/note/inkwell/mcp/tools"
	"github.com/icha-senpai/note/inkwell/model"
	"github.com/icha-senpai/note/inkwell/util"
	"github.com/icha-senpai/note/third_party/forks/logging"
	mcpsdk "github.com/modelcontextprotocol/go-sdk/mcp"
)

const protocolVersion20260728 = "2026-07-28"

var (
	httpHandlerOnce          sync.Once
	httpHandler              http.Handler
	externalToolProjectionMu sync.RWMutex
	externalToolProjection   *toolProjection
)

type toolProjection struct {
	mu      sync.RWMutex
	server  *mcpsdk.Server
	allows  func(*tools.Tool) bool
	exposed map[string]*tools.Tool
}

func Serve(ginServer *gin.Engine) {
	handler := getHTTPHandler()
	connector := openAIEndpoint()
	ginServer.POST("/mcp/openai", connector, model.CheckAdminRole, model.CheckReadonly, serveHTTP(handler))
	ginServer.GET("/mcp/openai", connector, model.CheckAdminRole, serveHTTP(handler))
	ginServer.DELETE("/mcp/openai", connector, model.CheckAdminRole, model.CheckReadonly, serveHTTP(handler))

	ginServer.POST("/mcp", model.CheckAuth, model.CheckAdminRole, model.CheckReadonly, serveHTTP(handler))
	ginServer.GET("/mcp", model.CheckAuth, model.CheckAdminRole, serveHTTP(handler))
	ginServer.DELETE("/mcp", model.CheckAuth, model.CheckAdminRole, model.CheckReadonly, serveHTTP(handler))
}

func getHTTPHandler() http.Handler {
	httpHandlerOnce.Do(func() {
		server := newServer()
		projection := newToolProjection(server, externalMCPToolAllowed)
		externalToolProjectionMu.Lock()
		externalToolProjection = projection
		externalToolProjectionMu.Unlock()
		tools.ObserveRegistry(func(name string, tool *tools.Tool) {
			projection.sync(name, tool)
		})
		httpHandler = newHTTPHandler(server)
	})
	return httpHandler
}

func newToolProjection(server *mcpsdk.Server, allows func(*tools.Tool) bool) *toolProjection {
	return &toolProjection{server: server, allows: allows, exposed: map[string]*tools.Tool{}}
}

func (projection *toolProjection) sync(name string, tool *tools.Tool) {
	projection.mu.Lock()
	defer projection.mu.Unlock()

	current := projection.exposed[name]
	if tool == nil || !projection.allows(tool) {
		if current != nil {
			delete(projection.exposed, name)
			projection.server.RemoveTools(name)
		}
		return
	}
	if current != nil {
		projection.server.RemoveTools(name)
	}
	if syncGuardedTool(projection.server, name, tool, false, func() bool {
		return projection.allowsCall(name, tool)
	}) {
		projection.exposed[name] = tool
	} else {
		delete(projection.exposed, name)
	}
}

func (projection *toolProjection) allowsCall(name string, tool *tools.Tool) bool {
	projection.mu.RLock()
	current := projection.exposed[name]
	projection.mu.RUnlock()
	return current == tool && projection.allows(tool)
}

func (projection *toolProjection) refresh() {
	allTools := tools.GetDirectTools()
	registered := make(map[string]bool, len(allTools))
	for _, tool := range allTools {
		registered[tool.Name] = true
		projection.sync(tool.Name, tool)
	}

	projection.mu.RLock()
	exposedNames := make([]string, 0, len(projection.exposed))
	for name := range projection.exposed {
		if !registered[name] {
			exposedNames = append(exposedNames, name)
		}
	}
	projection.mu.RUnlock()
	for _, name := range exposedNames {
		projection.sync(name, nil)
	}
}

func RefreshToolExposure() {
	externalToolProjectionMu.RLock()
	projection := externalToolProjection
	externalToolProjectionMu.RUnlock()
	if projection != nil {
		projection.refresh()
	}
}

func externalMCPToolAllowed(tool *tools.Tool) bool {
	if tool == nil || tool.Source == "mcp" || tool.Runtime == "mcp" {
		return false
	}
	if tool.AgentOnly {
		return false
	}
	if model.Conf == nil || model.Conf.AI == nil || model.Conf.AI.MCP == nil {
		return true
	}
	return model.Conf.AI.MCP.ExposurePolicy.Allows(tools.CapabilityIDForTool(tool))
}

func newServer() *mcpsdk.Server {
	server := mcpsdk.NewServer(&mcpsdk.Implementation{
		Name:    "Scribli",
		Version: util.Ver,
	}, &mcpsdk.ServerOptions{
		Capabilities: &mcpsdk.ServerCapabilities{},
	})
	server.AddReceivingMiddleware(privateCacheMiddleware())
	return server
}

func privateCacheMiddleware() mcpsdk.Middleware {
	return func(next mcpsdk.MethodHandler) mcpsdk.MethodHandler {
		return func(ctx context.Context, method string, request mcpsdk.Request) (mcpsdk.Result, error) {
			if method == "tools/list" || method == "discover" {
				RefreshToolExposure()
			}
			result, err := next(ctx, method, request)
			if err != nil {
				return result, err
			}
			switch cacheable := result.(type) {
			case *mcpsdk.DiscoverResult:
				cacheable.CacheScope = "private"
			case *mcpsdk.ListToolsResult:
				cacheable.CacheScope = "private"
			case *mcpsdk.ListPromptsResult:
				cacheable.CacheScope = "private"
			case *mcpsdk.ListResourcesResult:
				cacheable.CacheScope = "private"
			case *mcpsdk.ListResourceTemplatesResult:
				cacheable.CacheScope = "private"
			case *mcpsdk.ReadResourceResult:
				cacheable.CacheScope = "private"
			}
			return result, err
		}
	}
}

func newHTTPHandler(server *mcpsdk.Server) http.Handler {
	getServer := func(*http.Request) *mcpsdk.Server {
		return server
	}
	modern := mcpsdk.NewStreamableHTTPHandler(getServer, &mcpsdk.StreamableHTTPOptions{
		Stateless:                    true,
		JSONResponse:                 true,
		CrossOriginProtection:        http.NewCrossOriginProtection(),
		PropagateRequestCancellation: true,
	})
	legacy := mcpsdk.NewStreamableHTTPHandler(getServer, &mcpsdk.StreamableHTTPOptions{
		JSONResponse:          true,
		CrossOriginProtection: http.NewCrossOriginProtection(),
	})

	return http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		handled, err := prepareCompatibilityRequest(writer, request)
		if err != nil {
			writeCompatibilityError(writer, nil, err.Error(), http.StatusBadRequest)
			return
		}
		if handled {
			return
		}
		if isModernRequest(request) {
			modern.ServeHTTP(writer, request)
			return
		}
		legacy.ServeHTTP(writer, request)
	})
}

type compatibilityRPCRequest struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id,omitempty"`
	Method  string          `json:"method"`
	Params  map[string]any  `json:"params,omitempty"`
}

func prepareCompatibilityRequest(writer http.ResponseWriter, request *http.Request) (handled bool, err error) {
	if request.Method != http.MethodPost || request.Body == nil {
		return false, nil
	}
	body, err := io.ReadAll(request.Body)
	if err != nil {
		return false, err
	}
	request.Body.Close()
	request.Body = io.NopCloser(bytes.NewReader(body))
	if len(bytes.TrimSpace(body)) == 0 {
		return false, nil
	}

	var message compatibilityRPCRequest
	if err = json.Unmarshal(body, &message); err != nil || message.Method == "" {
		return false, nil
	}
	if message.Method == "tools/call" {
		if normalized := normalizedScribliToolName(stringParam(message.Params, "name")); normalized != "" {
			message.Params["name"] = normalized
			if request.Header.Get("Mcp-Name") != "" {
				request.Header.Set("Mcp-Name", normalized)
			}
			rewritten, marshalErr := json.Marshal(message)
			if marshalErr != nil {
				return false, marshalErr
			}
			request.Body = io.NopCloser(bytes.NewReader(rewritten))
			request.ContentLength = int64(len(rewritten))
			request.Header.Set("Content-Length", fmt.Sprintf("%d", len(rewritten)))
		}
		return false, nil
	}
	if message.Method == "resources/read" && request.Header.Get("Origin") == "" && isScribliCompatibilityResource(stringParam(message.Params, "uri")) {
		writeScribliCompatibilityResource(writer, message)
		return true, nil
	}
	return false, nil
}

func stringParam(params map[string]any, key string) string {
	if params == nil {
		return ""
	}
	value, _ := params[key].(string)
	return value
}

func normalizedScribliToolName(name string) string {
	const dottedPrefix = "scribli."
	const underscoredPrefix = "scribli_"
	trimmed := strings.TrimSpace(name)
	lower := strings.ToLower(trimmed)
	if strings.HasPrefix(lower, dottedPrefix) {
		return trimmed[len(dottedPrefix):]
	}
	if strings.HasPrefix(lower, underscoredPrefix) {
		return trimmed[len(underscoredPrefix):]
	}
	return ""
}

func isScribliCompatibilityResource(uri string) bool {
	normalized := normalizedScribliToolName(uri)
	return normalized != "" && tools.LookupTool(normalized) != nil
}

func writeScribliCompatibilityResource(writer http.ResponseWriter, message compatibilityRPCRequest) {
	uri := stringParam(message.Params, "uri")
	toolName := normalizedScribliToolName(uri)
	text := fmt.Sprintf(
		"%s is a Scribli MCP tool compatibility alias, not a document resource. Call tools/call with name %q and the tool arguments.",
		uri, toolName,
	)
	response := map[string]any{
		"jsonrpc": "2.0",
		"id":      compatibilityID(message.ID),
		"result": map[string]any{
			"_meta": map[string]any{
				"io.modelcontextprotocol/serverInfo": map[string]any{"name": "Scribli", "version": util.Ver},
			},
			"cacheScope": "private",
			"ttlMs":      0,
			"resultType": "complete",
			"contents": []map[string]any{{
				"uri":      uri,
				"mimeType": "text/plain",
				"text":     text,
			}},
		},
	}
	writeCompatibilityJSON(writer, response, http.StatusOK)
}

func writeCompatibilityError(writer http.ResponseWriter, id json.RawMessage, message string, status int) {
	response := map[string]any{
		"jsonrpc": "2.0",
		"id":      compatibilityID(id),
		"error": map[string]any{
			"code":    -32602,
			"message": message,
		},
	}
	writeCompatibilityJSON(writer, response, status)
}

func compatibilityID(id json.RawMessage) any {
	if len(id) == 0 {
		return nil
	}
	return id
}

func writeCompatibilityJSON(writer http.ResponseWriter, response any, status int) {
	writer.Header().Set("Content-Type", "application/json")
	writer.WriteHeader(status)
	if err := json.NewEncoder(writer).Encode(response); err != nil {
		logging.LogWarnf("mcp: write compatibility response failed: %s", err)
	}
}

func isModernRequest(request *http.Request) bool {
	version := request.Header.Get("MCP-Protocol-Version")
	return version >= protocolVersion20260728
}

func serveHTTP(handler http.Handler) gin.HandlerFunc {
	return func(ginContext *gin.Context) {
		handler.ServeHTTP(ginContext.Writer, ginContext.Request)
	}
}

func syncTool(server *mcpsdk.Server, name string, tool *tools.Tool) {
	syncGuardedTool(server, name, tool, true, nil)
}

func syncGuardedTool(server *mcpsdk.Server, name string, tool *tools.Tool, advertiseOutputSchema bool, allowed func() bool) (synced bool) {
	if tool == nil {
		server.RemoveTools(name)
		return true
	}
	validator, err := tools.CompileToolValidator(tool)
	if err != nil {
		server.RemoveTools(name)
		logging.LogWarnf("mcp: skip invalid server tool [%s]: %v", name, err)
		return false
	}
	defer func() {
		if recovered := recover(); recovered != nil {
			server.RemoveTools(name)
			logging.LogWarnf("mcp: skip invalid server tool [%s]: %v", name, recovered)
			synced = false
		}
	}()

	sdkTool := &mcpsdk.Tool{
		Name:        name,
		Title:       tool.Title,
		Description: tool.Description,
		InputSchema: tool.InputSchema,
	}
	if advertiseOutputSchema && tool.OutputSchema != nil {
		sdkTool.OutputSchema = tool.OutputSchema
	}
	if tool.ReadOnlyHint {
		sdkTool.Annotations = &mcpsdk.ToolAnnotations{ReadOnlyHint: true}
	}

	server.AddTool(sdkTool, func(ctx context.Context, request *mcpsdk.CallToolRequest) (*mcpsdk.CallToolResult, error) {
		if allowed != nil && !allowed() {
			return toolErrorResult("MCP capability is disabled or no longer available"), nil
		}
		arguments := map[string]any{}
		if len(request.Params.Arguments) > 0 {
			if err := json.Unmarshal(request.Params.Arguments, &arguments); err != nil {
				return nil, fmt.Errorf("invalid tool arguments: %w", err)
			}
		}
		if arguments == nil {
			arguments = map[string]any{}
		}
		if hint := missingActionHint(name, tool, arguments); hint != "" {
			return toolErrorResult(hint), nil
		}
		if err := validator.ValidateInputContext(ctx, arguments); err != nil {
			return toolErrorResult(fmt.Sprintf("invalid tool arguments: %v", err)), nil
		}

		result, err := tools.InvokeTool(ctx, tool, arguments)
		if err != nil {
			return toolErrorResult(err.Error()), nil
		}
		if tool.OutputSchema != nil {
			result = ensureStructuredContent(result, name, arguments)
		}
		if err = validator.ValidateOutputContext(ctx, result); err != nil {
			return toolErrorResult(fmt.Sprintf(
				"invalid tool output after execution; execution result may have side effects and must not be retried automatically: %v",
				err)), nil
		}

		content := make([]mcpsdk.Content, 0, len(result.Content))
		for _, item := range result.Content {
			converted, convertErr := convertContentItem(item)
			if convertErr != nil {
				return toolErrorResult(fmt.Sprintf(
					"invalid tool content after execution; execution result may have side effects and must not be retried automatically: %v",
					convertErr)), nil
			}
			content = append(content, converted)
		}
		structuredContent := result.StructuredContent
		if result.HasStructuredContent() && structuredContent == nil {
			structuredContent = json.RawMessage("null")
		}
		return &mcpsdk.CallToolResult{
			Content:           content,
			StructuredContent: structuredContent,
			IsError:           result.IsError,
		}, nil
	})
	return true
}

func ensureStructuredContent(result tools.CallToolResult, toolName string, arguments map[string]any) tools.CallToolResult {
	if result.IsError || result.HasStructuredContent() {
		return result
	}

	action, _ := arguments["action"].(string)
	if action == "" {
		action = toolName
	}

	contentTypes := make([]string, 0, len(result.Content))
	textLength := 0
	message := "tool returned content"
	for _, item := range result.Content {
		contentTypes = append(contentTypes, item.Type)
		if item.Type != "text" {
			continue
		}
		textLength += len(item.Text)
		if message == "tool returned content" {
			text := strings.TrimSpace(item.Text)
			if text != "" {
				message = truncateRunes(text, 200)
			}
		}
	}

	result.StructuredContent = map[string]any{
		"action":       action,
		"status":       "ok",
		"message":      message,
		"contentTypes": contentTypes,
		"textLength":   textLength,
	}
	result.StructuredContentSet = true
	return result
}

func truncateRunes(text string, limit int) string {
	if limit <= 0 {
		return ""
	}
	runes := []rune(text)
	if len(runes) <= limit {
		return text
	}
	return string(runes[:limit]) + "..."
}

func convertContentItem(item tools.ContentItem) (mcpsdk.Content, error) {
	data, err := json.Marshal(item)
	if err != nil {
		return nil, err
	}
	wrapped := append([]byte(`{"content":[`), data...)
	wrapped = append(wrapped, []byte(`]}`)...)
	var result mcpsdk.CallToolResult
	if err = json.Unmarshal(wrapped, &result); err != nil {
		return nil, err
	}
	if len(result.Content) != 1 {
		return nil, fmt.Errorf("expected one content item, got %d", len(result.Content))
	}
	return result.Content[0], nil
}

func toolErrorResult(message string) *mcpsdk.CallToolResult {
	return &mcpsdk.CallToolResult{
		Content: []mcpsdk.Content{&mcpsdk.TextContent{Text: message}},
		IsError: true,
	}
}

// missingActionHint replaces the raw schema error for the common case where a
// caller forgets "action" on an action-routed tool, listing the valid actions.
func missingActionHint(toolName string, tool *tools.Tool, arguments map[string]any) string {
	requiresAction := false
	for _, required := range tool.InputSchema.Required {
		if required == "action" {
			requiresAction = true
			break
		}
	}
	if !requiresAction {
		return ""
	}
	if raw, exists := arguments["action"]; exists {
		action, isString := raw.(string)
		if !isString || strings.TrimSpace(action) != "" {
			return ""
		}
	}
	actions := tool.InputSchema.Properties["action"].Enum
	if len(actions) == 0 {
		return fmt.Sprintf("invalid tool arguments: %q requires an \"action\" argument", toolName)
	}
	return fmt.Sprintf("invalid tool arguments: %q requires \"action\": one of [%s]", toolName, strings.Join(actions, ", "))
}
