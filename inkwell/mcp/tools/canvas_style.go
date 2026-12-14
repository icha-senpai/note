// Scribli - Refactor your thinking
// SPDX-License-Identifier: AGPL-3.0-or-later

package tools

import (
	"strings"

	"github.com/icha-senpai/note/inkwell/model"
)

func canvasHasID(items []any, raw any) bool {
	id, _ := raw.(string)
	if id == "" {
		return false
	}
	for _, item := range items {
		if m, ok := item.(map[string]any); ok && m["id"] == id {
			return true
		}
	}
	return false
}

func canvasStyle(args map[string]any, scope model.CanvasStorage, id string, canvas map[string]any) (CallToolResult, error) {
	style, _ := args["style"].(map[string]any)
	node, _ := style["node"].(string)
	edge, _ := style["edge"].(string)
	if (node == "") == (edge == "") || len(style) < 2 {
		return errorResult("choose one Canvas item and its style"), nil
	}
	key, target := "nodes", node
	if edge != "" {
		key, target = "edges", edge
	}
	var item map[string]any
	for _, raw := range canvasArray(canvas[key]) {
		m, _ := raw.(map[string]any)
		if m["id"] == target {
			if item != nil {
				return errorResult("ambiguous Canvas ID"), nil
			}
			item = m
		}
	}
	if item == nil {
		return errorResult("Canvas item not found"), nil
	}
	meta, ok := item["scribli"].(map[string]any)
	if !ok && item["scribli"] != nil {
		return errorResult("unsupported Canvas metadata"), nil
	}
	if meta == nil {
		meta = map[string]any{}
	}
	for k, v := range style {
		text, isText := v.(string)
		switch {
		case k == "node" && node != "" || k == "edge" && edge != "":
		case node != "" && k == "shape" && (text == "card" || text == "round" || text == "ellipse" || text == "diamond"):
			meta[k] = text
		case edge != "" && k == "label" && isText && len(text) <= 512 && !strings.ContainsAny(text, "\r\n\x00"):
			item[k] = text
		case edge != "" && (k == "fromEnd" || k == "toEnd") && (text == "arrow" || text == "none"):
			item[k] = text
		case edge != "" && k == "stroke" && (text == "solid" || text == "dashed" || text == "dotted"):
			meta[k] = text
		case edge != "" && k == "width":
			n, ok := v.(float64)
			if !ok || n < 1 || n > 8 || float64(int(n)) != n {
				return errorResult("connector width must be 1 to 8"), nil
			}
			meta[k] = n
		default:
			return errorResult("invalid Canvas style"), nil
		}
	}
	item["scribli"] = meta
	touchCanvas(canvas, id)
	if err := writeCanvas(scope, id, canvas, false, args["revision"]); err != nil {
		return errorResult(err.Error()), nil
	}
	return structuredTextResult("Canvas style saved", map[string]any{"action": "style", "id": id, "canvas": canvas}), nil
}
