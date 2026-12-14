// Scribli - Refactor your thinking
// SPDX-License-Identifier: AGPL-3.0-or-later

package mcp

import (
	"context"
	"encoding/json"
	"net"
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/icha-senpai/note/kernel/mcp/tools"
	"github.com/icha-senpai/note/kernel/model"
	mcpsdk "github.com/modelcontextprotocol/go-sdk/mcp"
)

type connectorContext struct{}

// This server deliberately has no registry observer, API bridge, or generic
// knowledge tool. Its only operations are the two read-only connector tools.
func openAIEndpoint() gin.HandlerFunc {
	server := newServer()
	for _, name := range []string{"search", "fetch"} {
		param, description := "query", "Find up to 50 documents by title or path in the connected Scribli notebook."
		if name == "fetch" {
			param, description = "id", "Read one document as Markdown using its search result ID."
		}
		server.AddTool(&mcpsdk.Tool{Name: name, Description: description, Annotations: &mcpsdk.ToolAnnotations{ReadOnlyHint: true},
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
					output = map[string]any{"id": d.ID, "title": d.Title, "url": d.URL, "text": d.Text}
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
		if !ok || !valid || !externalMCPToolAllowed(tools.GetTool("knowledge")) {
			c.AbortWithStatus(http.StatusUnauthorized)
			return
		}
		r.Body = http.MaxBytesReader(c.Writer, r.Body, 64<<10)
		handler.ServeHTTP(c.Writer, r.WithContext(context.WithValue(r.Context(), connectorContext{}, grant)))
	}
}
