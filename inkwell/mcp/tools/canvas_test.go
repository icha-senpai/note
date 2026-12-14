// Scribli - Refactor your thinking
// Copyright (c) 2020-present, Scribli
//
// This program is free software: you can redistribute it and/or modify
// it under the terms of the GNU Affero General Public License as published by
// the Free Software Foundation, either version 3 of the License, or
// (at your option) any later version.

package tools

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/icha-senpai/note/inkwell/model"
	"github.com/icha-senpai/note/inkwell/util"
)

func TestCanvasToolCreateGetAddAndList(t *testing.T) {
	originalDataDir := util.DataDir
	util.DataDir = filepath.Join(t.TempDir(), "data")
	t.Cleanup(func() {
		util.DataDir = originalDataDir
	})

	canvasID := "20260814120000-abcdefg"
	result, err := canvasHandler(map[string]any{
		"action": "create",
		"id":     canvasID,
		"title":  "Research Board",
	})
	if err != nil {
		t.Fatal(err)
	}
	if result.IsError || !result.HasStructuredContent() {
		t.Fatalf("unexpected create result: %#v", result)
	}

	result, err = canvasHandler(map[string]any{
		"action": "add_node",
		"id":     canvasID,
		"node": map[string]any{
			"type": "text",
			"text": "Start here",
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	if result.IsError {
		t.Fatalf("unexpected add_node result: %#v", result)
	}
	content := result.StructuredContent.(map[string]any)
	canvas := content["canvas"].(map[string]any)
	nodes := canvas["nodes"].([]any)
	if len(nodes) != 1 {
		t.Fatalf("nodes length = %d, want 1", len(nodes))
	}

	result, err = canvasHandler(map[string]any{
		"action": "get",
		"id":     canvasID,
	})
	if err != nil {
		t.Fatal(err)
	}
	if result.IsError || !result.HasStructuredContent() {
		t.Fatalf("unexpected get result: %#v", result)
	}

	result, err = canvasHandler(map[string]any{"action": "list"})
	if err != nil {
		t.Fatal(err)
	}
	if result.IsError {
		t.Fatalf("unexpected list result: %#v", result)
	}
	content = result.StructuredContent.(map[string]any)
	if content["count"] != 1 {
		t.Fatalf("count = %#v, want 1", content["count"])
	}
}

func TestCanvasGraphGuardAndDiscovery(t *testing.T) {
	old := util.DataDir
	util.DataDir = t.TempDir()
	t.Cleanup(func() { util.DataDir = old })
	scope := model.CanvasStorage("")
	id := "20260814120000-abcdefg"
	body := `{"nodes":[{"id":"a","text":"Draft","scribli":{"refID":"record:books:one"}},{"id":"b","text":"Draft"}],"edges":[{"id":"e","fromNode":"a","toNode":"b","label":"Depends on","scribli":{"relationship":"original"}}]}`
	if err := scope.Write(id, []byte(body), true); err != nil {
		t.Fatal(err)
	}
	for _, invalid := range []string{
		`{"nodes":[]}`, `{"nodes":{},"edges":[]}`, `{"nodes":null,"edges":[]}`,
		strings.Replace(body, `"id":"b"`, `"id":"a"`, 1),
		strings.Replace(body, `"toNode":"b"`, `"toNode":"unknown"`, 1),
		strings.Replace(body, `"id":"e"`, `"id":" "`, 1),
		strings.Replace(body, `"edges":[`, `"edges":[{"id":"e","fromNode":"a","toNode":"b"},`, 1),
	} {
		var board map[string]any
		if err := json.Unmarshal([]byte(invalid), &board); err != nil {
			t.Fatal(err)
		}
		result, err := canvasHandler(map[string]any{"action": "update", "id": id, "canvas": board})
		if err != nil || !result.IsError {
			t.Fatal("accepted invalid replacement", invalid)
		}
	}
	for _, tc := range []struct {
		scope, query string
		total        int
	}{
		{"boards", "draft", 0}, {"cards", "DRAFT", 1}, {"cards", "books:one", 1}, {"connectors", "draft", 0},
		{"connectors", "original", 1}, {"all", "depends on", 1}, {"all", "not present", 0},
	} {
		result, err := canvasHandler(map[string]any{"action": "list", "searchIn": tc.scope, "search": tc.query})
		if err != nil || result.IsError || result.StructuredContent.(map[string]any)["total"] != tc.total {
			t.Fatal(tc, result, err)
		}
	}
	if raw, err := scope.Read(id); err != nil || string(raw) != body {
		t.Fatal("inspection or rejected write altered board")
	}
}

func TestCanvasLibraryScan(t *testing.T) {
	original := util.DataDir
	util.DataDir = t.TempDir()
	t.Cleanup(func() { util.DataDir = original })
	scope := model.CanvasStorage("")
	first, second := "20260814120000-abcdefg", "20260814120001-abcdefg"
	for _, id := range []string{second, first} {
		if err := scope.Write(id, []byte(`{"scribli":{"title":"Draft","updated":"2026-08-14"},"nodes":[{"text":"alpha"}],"edges":[]}`), true); err != nil {
			t.Fatal(err)
		}
	}
	q := map[string]any{"action": "list", "search": "draft", "pageSize": 1}
	get := func(wantError bool) map[string]any {
		t.Helper()
		r, err := canvasHandler(q)
		if err != nil || r.IsError != wantError {
			t.Fatalf("list: %+v %v", r, err)
		}
		if wantError {
			return nil
		}
		return r.StructuredContent.(map[string]any)
	}
	page := get(false)
	if page["items"].([]map[string]any)[0]["id"] != first {
		t.Fatal("unstable tie break")
	}
	q["page"] = 2
	get(true)
	q["scan"] = page["scan"]
	if get(false)["items"].([]map[string]any)[0]["id"] != second {
		t.Fatal("lost second board")
	}
	q["search"] = "dra"
	get(true)
	q["search"] = "draft"
	if err := scope.Write(first, []byte(`{"scribli":{"title":"Draft","updated":"2026-08-14"},"nodes":[{"text":"bravo"}],"edges":[]}`), false); err != nil {
		t.Fatal(err)
	}
	get(true)
}

func TestCanvasRecordPlacement(t *testing.T) {
	board := map[string]any{"nodes": []any{}, "edges": []any{}}
	node, err := placeCanvasRecord(board, map[string]any{"x": 0, "y": -12}, "box", "first", "First")
	if err != nil || node["x"] != float64(0) || node["y"] != float64(-12) {
		t.Fatal(node, err)
	}
	id := node["id"]
	node["scribli"].(map[string]any)["future"] = "preserve"
	edge := map[string]any{"fromNode": "other", "toNode": id, "scribli": map[string]any{"relationship": "native"}}
	board["edges"] = []any{edge}
	args := map[string]any{"replaceNode": id}
	before := canvasRevision(board)
	for _, bad := range []map[string]any{args, {"replaceNode": ""}, {"replaceNode": true}, {"replaceNode": "missing"}} {
		if _, err = placeCanvasRecord(board, bad, "box", "second", "Second"); err == nil || canvasRevision(board) != before {
			t.Fatal("changed protected graph", bad)
		}
	}
	delete(edge, "scribli")
	if _, err = placeCanvasRecord(board, args, "different", "second", "Second"); err == nil {
		t.Fatal("reassigned notebook")
	}
	replaced, err := placeCanvasRecord(board, args, "box", "second", "Second")
	if err != nil || replaced["id"] != id || replaced["text"] != "Second" || replaced["scribli"].(map[string]any)["future"] != "preserve" || len(canvasArray(board["nodes"])) != 1 {
		t.Fatal(replaced, err)
	}
}

func TestCanvasToolAddsScribliNodeMetadata(t *testing.T) {
	originalDataDir := util.DataDir
	util.DataDir = filepath.Join(t.TempDir(), "data")
	t.Cleanup(func() {
		util.DataDir = originalDataDir
	})

	canvasID := "20260814121000-bcdefgh"
	if result, err := canvasHandler(map[string]any{
		"action": "create",
		"id":     canvasID,
		"title":  "Agent Board",
	}); err != nil || result.IsError {
		t.Fatalf("unexpected create result: %#v, err=%v", result, err)
	}

	result, err := canvasHandler(map[string]any{
		"action":     "add_scribli_node",
		"id":         canvasID,
		"kind":       "database",
		"databaseID": "20260814121100-cdefghi",
		"viewID":     "view-table",
		"label":      "Roadmap DB",
		"x":          float64(64),
		"y":          float64(128),
	})
	if err != nil {
		t.Fatal(err)
	}
	if result.IsError || !result.HasStructuredContent() {
		t.Fatalf("unexpected add_scribli_node result: %#v", result)
	}
	content := result.StructuredContent.(map[string]any)
	node := content["node"].(map[string]any)
	if node["type"] != "text" || node["text"] != "Roadmap DB" {
		t.Fatalf("unexpected node display payload: %#v", node)
	}
	metadata := node["scribli"].(map[string]any)
	if metadata["kind"] != "database" || metadata["databaseID"] != "20260814121100-cdefghi" || metadata["viewID"] != "view-table" {
		t.Fatalf("unexpected scribli metadata: %#v", metadata)
	}
}

func TestCanvasToolCreateAndEmbedExposesWriteAction(t *testing.T) {
	action := CanvasTool.InputSchema.Properties["action"]
	found := false
	for _, allowed := range action.Enum {
		if allowed == "create_and_embed" {
			found = true
			break
		}
	}
	if !found {
		t.Fatalf("canvas action enum missing create_and_embed: %#v", action.Enum)
	}

	effects, ok := CanvasTool.EffectsFor("create_and_embed")
	if !ok || !effects.LocalWrite {
		t.Fatalf("create_and_embed effects = %#v, ok=%v; want LocalWrite", effects, ok)
	}
}

func TestCanvasToolCreateAndEmbedDoesNotWriteWhenEmbedTargetMissing(t *testing.T) {
	originalDataDir := util.DataDir
	util.DataDir = filepath.Join(t.TempDir(), "data")
	t.Cleanup(func() {
		util.DataDir = originalDataDir
	})

	canvasID := "20260814123000-defghij"
	result, err := canvasHandler(map[string]any{
		"action":        "create_and_embed",
		"id":            canvasID,
		"title":         "Embedded Board",
		"kind":          "query",
		"query":         "canvas planning",
		"embedParentID": "20260814123100-efghijk",
	})
	if err != nil {
		t.Fatal(err)
	}
	if !result.IsError {
		t.Fatalf("expected missing embed target to fail: %#v", result)
	}
	if len(result.Content) == 0 || !strings.Contains(result.Content[0].Text, "parent block not found") {
		t.Fatalf("unexpected error result: %#v", result.Content)
	}

	path, err := model.CanvasStorage("").Path(canvasID)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = os.Stat(path); !os.IsNotExist(err) {
		t.Fatalf("canvas file should not be written on embed failure, stat err=%v", err)
	}
}

func TestCanvasPublicationChecksDisk(t *testing.T) {
	old := util.DataDir
	util.DataDir = t.TempDir()
	t.Cleanup(func() { util.DataDir = old })
	id := "20260814121000-bcdefgh"
	scope := model.CanvasStorage("")
	board := map[string]any{"nodes": []any{}, "edges": []any{}}
	if err := writeCanvas(scope, id, board, true, nil); err != nil {
		t.Fatal(err)
	}
	previous, err := readCanvas(scope, id)
	if err != nil {
		t.Fatal(err)
	}
	revision := canvasRevision(previous)
	other := []byte(`{"nodes":[],"edges":[],"future":9007199254740993}`)
	if err = scope.Write(id, other, false); err != nil {
		t.Fatal(err)
	}
	if err = writeCanvas(scope, id, previous, false, revision); err == nil {
		t.Fatal("late competing change overwritten")
	}
	if err = writeCanvas(scope, id, previous, true, nil); err == nil {
		t.Fatal("creation replaced existing board")
	}
	if res, e := canvasDelete(map[string]any{"id": id, "revision": revision}, scope); e != nil || !res.IsError {
		t.Fatal("late competing change deleted", e)
	}
	if data, e := scope.Read(id); e != nil || string(data) != string(other) {
		t.Fatal("competing bytes changed", e)
	}
	current, err := readCanvas(scope, id)
	if err != nil {
		t.Fatal(err)
	}
	check := checkCanvasRevision(id, canvasRevision(current))
	results := make(chan error, 2)
	go func() { results <- scope.DeleteChecked(id, check) }()
	go func() {
		results <- scope.WriteChecked(id, []byte(`{"nodes":[],"edges":[],"winner":true}`), false, check)
	}()
	first, second := <-results, <-results
	if (first == nil) == (second == nil) {
		t.Fatal("expected exactly one winning writer", first, second)
	}
	if data, e := scope.Read(id); !os.IsNotExist(e) && (e != nil || string(data) != `{"nodes":[],"edges":[],"winner":true}`) {
		t.Fatal("unexpected winning generation", e)
	}
}

func TestCanvasStyleConcurrentChanges(t *testing.T) {
	old := util.DataDir
	util.DataDir = t.TempDir()
	t.Cleanup(func() { util.DataDir = old })
	created, err := canvasHandler(map[string]any{"action": "create"})
	if err != nil || created.IsError {
		t.Fatal(err, created)
	}
	id := created.StructuredContent.(map[string]any)["id"]
	added, err := canvasHandler(map[string]any{"action": "add_node", "id": id, "node": map[string]any{"text": "Review"}})
	if err != nil || added.IsError {
		t.Fatal(err, added)
	}
	data := added.StructuredContent.(map[string]any)
	node := data["node"].(map[string]any)["id"]
	if node == nil || node == "" {
		t.Fatal("missing generated node ID")
	}
	run := func(style map[string]any) bool {
		r, e := canvasHandler(map[string]any{"action": "style", "id": id, "revision": data["revision"], "style": style})
		return e == nil && !r.IsError
	}
	if run(map[string]any{"node": node, "shape": "round", "stroke": "dotted"}) {
		t.Fatal("mixed node and edge properties accepted")
	}
	results := make(chan bool, 2)
	for _, shape := range []string{"diamond", "ellipse"} {
		go func() { results <- run(map[string]any{"node": node, "shape": shape}) }()
	}
	if <-results == <-results {
		t.Fatal("expected exactly one writer to succeed")
	}
}

func TestCanvasEmbedMarkdown(t *testing.T) {
	markdown := canvasEmbedMarkdown("20260814124000-fghijkl")
	if markdown != "```scribli-canvas\n20260814124000-fghijkl\n```" {
		t.Fatalf("unexpected embed markdown: %q", markdown)
	}
}
