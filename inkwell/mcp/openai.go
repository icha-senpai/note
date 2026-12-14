// Scribli - Refactor your thinking
// SPDX-License-Identifier: AGPL-3.0-or-later

package mcp

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net"
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/icha-senpai/note/inkwell/mcp/tools"
	"github.com/icha-senpai/note/inkwell/model"
	mcpsdk "github.com/modelcontextprotocol/go-sdk/mcp"
)

type connectorContext struct{}

func connectorOutputSchema(name string) map[string]any {
	text := map[string]any{"type": "string"}
	fields := map[string]any{"id": text, "title": text, "url": text}
	object := func(properties map[string]any, required ...string) map[string]any {
		return map[string]any{"type": "object", "properties": properties, "required": required, "additionalProperties": false}
	}
	if name == "search" {
		return object(map[string]any{"results": map[string]any{
			"type": "array", "maxItems": 50, "items": object(fields, "id", "title", "url"),
		}}, "results")
	}
	fields["text"] = text
	fields["metadata"] = object(map[string]any{
		"textSHA256": map[string]any{"type": "string", "pattern": "^[a-f0-9]{64}$"},
		"scope":      map[string]any{"type": "string", "enum": []string{"document", "notebook"}},
		"format":     map[string]any{"type": "string", "enum": []string{"markdown"}},
	}, "textSHA256", "scope", "format")
	return object(fields, "id", "title", "url", "text", "metadata")
}

// Only a desktop-issued workspace grant continues to the normal MCP routes.
// Scoped grants terminate here on an isolated search/fetch server.
func openAIEndpoint() gin.HandlerFunc {
	server := newServer()
	for _, name := range []string{"search", "fetch"} {
		param, description := "query", "Find up to 50 documents by title within desktop consent. Notebook grants also match paths."
		if name == "fetch" {
			param, description = "id", "Read one document as Markdown using its search result ID."
		}
		server.AddTool(&mcpsdk.Tool{Name: name, Description: description, OutputSchema: connectorOutputSchema(name),
			Annotations: &mcpsdk.ToolAnnotations{ReadOnlyHint: true, OpenWorldHint: new(false), DestructiveHint: new(false)},
			InputSchema: map[string]any{"type": "object", "properties": map[string]any{param: map[string]any{"type": "string", "minLength": 1, "maxLength": 512}}, "required": []string{param}, "additionalProperties": false}},
			func(ctx context.Context, req *mcpsdk.CallToolRequest) (*mcpsdk.CallToolResult, error) {
				grant, ok := ctx.Value(connectorContext{}).(model.OpenAIGrant)
				var args map[string]string
				if !ok || json.Unmarshal(req.Params.Arguments, &args) != nil || len(args) != 1 || strings.TrimSpace(args[param]) == "" {
					return toolErrorResult("invalid connector request"), nil
				}
				rows, err := grant.Documents(args["query"], args["id"])
				if err != nil {
					return toolErrorResult(err.Error()), nil
				}
				for i := range rows {
					rows[i].Title = tools.RedactConnectorText(rows[i].Title)
					rows[i].Text = tools.RedactConnectorText(rows[i].Text)
				}
				output := map[string]any{"results": rows}
				if name == "fetch" {
					d := rows[0]
					// Fingerprint exactly what the client can cite, not the
					// underlying document or text excluded by consent.
					digest := sha256.Sum256([]byte(d.Text))
					scope := "notebook"
					if grant.Document != "" {
						scope = "document"
					}
					output = map[string]any{"id": d.ID, "title": d.Title, "url": d.URL, "text": d.Text,
						"metadata": map[string]string{"textSHA256": hex.EncodeToString(digest[:]), "scope": scope, "format": "markdown"}}
				}
				raw, err := json.Marshal(output)
				if err != nil {
					return nil, err
				}
				return &mcpsdk.CallToolResult{StructuredContent: output, Content: []mcpsdk.Content{&mcpsdk.TextContent{Text: string(raw)}}}, nil
			})
	}
	handler := mcpsdk.NewStreamableHTTPHandler(func(*http.Request) *mcpsdk.Server { return server }, &mcpsdk.StreamableHTTPOptions{
		Stateless: true, JSONResponse: true, CrossOriginProtection: http.NewCrossOriginProtection(), PropagateRequestCancellation: true,
	})
	return func(c *gin.Context) {
		c.Header("Cache-Control", "no-store")
		r := c.Request
		peer, _, _ := net.SplitHostPort(r.RemoteAddr)
		host, _, _ := net.SplitHostPort(r.Host)
		if !net.ParseIP(peer).IsLoopback() || !net.ParseIP(host).IsLoopback() || r.Header.Get("Forwarded") != "" || r.Header.Get("X-Forwarded-For") != "" {
			c.AbortWithStatus(http.StatusForbidden)
			return
		}
		token, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
		grant, valid := model.OpenAIConnection(token)
		if !ok || !valid {
			c.AbortWithStatus(http.StatusUnauthorized)
			return
		}
		if grant.FullMCP {
			c.Set(model.RoleContextKey, model.RoleAdministrator)
			return
		}
		if r.Method != http.MethodPost || !externalMCPToolAllowed(tools.GetTool("knowledge")) {
			c.AbortWithStatus(http.StatusUnauthorized)
			return
		}
		c.Abort()
		r.Body = http.MaxBytesReader(c.Writer, r.Body, 64<<10)
		handler.ServeHTTP(c.Writer, r.WithContext(context.WithValue(r.Context(), connectorContext{}, grant)))
	}
}
