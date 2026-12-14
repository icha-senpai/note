// SPDX-License-Identifier: AGPL-3.0-or-later

// Standalone Electron fixture. Only test grants from stdin; never print notes or grants.
package main

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"reflect"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

type localTransport string

func (token localTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	req := r.Clone(r.Context())
	req.Header.Set("Authorization", "Bearer "+string(token))
	return http.DefaultTransport.RoundTrip(req)
}

func check(ok bool, stage string) {
	if !ok {
		fmt.Fprintln(os.Stderr, "connector check failed:", stage)
		os.Exit(1)
	}
}

func main() {
	var input struct {
		Port             int
		Token, Scope, ID string
	}
	check(json.NewDecoder(os.Stdin).Decode(&input) == nil && input.Port > 0 && input.Token != "", "fixture")
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	client := mcp.NewClient(&mcp.Implementation{Name: "Scribli QA", Version: "1"}, nil)
	session, err := client.Connect(ctx, &mcp.StreamableClientTransport{
		Endpoint:             fmt.Sprintf("http://127.0.0.1:%d/mcp/openai", input.Port),
		DisableStandaloneSSE: true,
		HTTPClient: &http.Client{Transport: localTransport(input.Token), CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		}},
	}, nil)
	check(err == nil, "initialize")
	defer session.Close()
	list, err := session.ListTools(ctx, nil)
	if input.Scope == "full" {
		check(err == nil && len(list.Tools) > 2, "full discovery")
		reply, err := session.CallTool(ctx, &mcp.CallToolParams{Name: "document", Arguments: map[string]string{"action": "get", "id": input.ID}})
		check(err == nil && !reply.IsError, "full document read")
		data, ok := reply.StructuredContent.(map[string]any)
		check(ok && data["id"] == input.ID, "full document identity")
		return
	}
	check(err == nil && len(list.Tools) == 2 && list.NextCursor == "", "discovery")
	for _, tool := range list.Tools {
		a := tool.Annotations
		check(a != nil && a.ReadOnlyHint && a.OpenWorldHint != nil && !*a.OpenWorldHint && tool.OutputSchema != nil, "tool contract")
	}
	call := func(name, key, value string) map[string]any {
		reply, err := session.CallTool(ctx, &mcp.CallToolParams{Name: name, Arguments: map[string]string{key: value}})
		check(err == nil && !reply.IsError && len(reply.Content) == 1, name)
		text, ok := reply.Content[0].(*mcp.TextContent)
		var data map[string]any
		check(ok && json.Unmarshal([]byte(text.Text), &data) == nil && reflect.DeepEqual(data, reply.StructuredContent), "text parity")
		return data
	}
	rows, ok := call("search", "query", "Research")["results"].([]any)
	check(ok && len(rows) == 1, "search scope")
	row, ok := rows[0].(map[string]any)
	check(ok && row["id"] == input.ID && row["url"] == "scribli://blocks/"+input.ID, "citation")
	doc := call("fetch", "id", input.ID)
	meta, ok := doc["metadata"].(map[string]any)
	check(ok && meta["scope"] == input.Scope && doc["url"] == row["url"] && doc["id"] == input.ID, "fetch scope")
	text, ok := doc["text"].(string)
	check(ok && meta["textSHA256"] == fmt.Sprintf("%x", sha256.Sum256([]byte(text))), "digest")
}
