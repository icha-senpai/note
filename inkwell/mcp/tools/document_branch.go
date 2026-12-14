package tools

import (
	"context"
	"encoding/json"
	"unicode/utf8"

	"github.com/icha-senpai/note/inkwell/model"
)

func init() {
	register(&Tool{
		Name:        "document_branch",
		Description: "Document proposals. list, create(name), get(branch), checkpoints(snapshot?), recover(checkpoint,name,snapshot?) as a new draft. With branch and revision: save(edits), resolve(resolutions), rename(name), duplicate(name), archive, restore, rebase, reject, merge(selected), checkpoint (encrypted copy eligible for configured sync and snapshots). Merge requests local review only. For conflicts echo current and currentSignature.",
		InputSchema: ToolSchema{
			Type:     "object",
			Required: []string{"action", "document", "notebook"},
			Properties: map[string]Property{
				"action": {Type: "string", Enum: []string{"list", "create", "get", "save", "merge", "reject", "rename", "duplicate", "archive", "restore", "resolve", "rebase", "checkpoint", "checkpoints", "recover", "resource", "discuss", "preview_restore"}},
				"version": {Type: "object", Description: "preview_restore reads historical text changes. Repeat version with create, revision, selected historical block IDs and a new name. Approval stays local.", Required: []string{"type"}, Properties: map[string]Property{
					"type": {Type: "string", Enum: []string{"history", "snapshot"}}, "path": {Type: "string", Description: "File history path"},
					"id": {Type: "string", Description: "Snapshot file ID"}, "snapshot": {Type: "string", Description: "Repository index ID"}, "notebook": {Type: "string"},
				}},
				"block": {Type: "string", Description: "Containing block for resource read or discussion"},
				"discussion": {Type: "object", Required: []string{"operation"}, Properties: map[string]Property{
					"operation": {Type: "string", Enum: []string{"comment", "suggest", "reply", "resolve", "reject", "reopen", "reanchor", "stage", "stage_selected"}, Description: "discuss requires block, branch, revision. Stage creates a proposal only. stage_selected combines non-overlapping suggestions from one block."},
					"id":        {Type: "string", Description: "Existing thread ID for follow-ups"},
					"hash":      {Type: "string", Description: "Block currentSignature for comment, suggest or reanchor"},
					"start":     {Type: "integer", Description: "Zero-based Unicode code point offset in current"},
					"quote":     {Type: "string"}, "text": {Type: "string", Description: "Message or replacement text"},
				}},
				"resource": {Type: "object", Required: []string{"kind", "source"}, Properties: map[string]Property{
					"kind": {Type: "string", Enum: []string{"asset", "canvas", "database"}}, "source": {Type: "string", Description: "Exact reference from the block resources list"},
				}},
				"checkpoint": {Type: "string", Description: "Checkpoint ID returned by checkpoints"},
				"snapshot":   {Type: "string", Description: "Optional local repository index ID; omit for synced data"},
				"document":   {Type: "string", Description: "Document root ID"},
				"notebook":   {Type: "string", Description: "Notebook ID"},
				"branch":     {Type: "string", Description: "Branch ID returned by list or create"},
				"name":       {Type: "string", Description: "Unique branch name"},
				"revision":   {Type: "string", Description: "Latest branch revision returned by get, create or save"},
				"edits": {Type: "array", Items: &Property{Type: "object", Properties: map[string]Property{
					"clientID": {Type: "string", Description: "Optional distinct draft: alias for a new insertion, usable as after by later insertions in the same save."},
					"id":       {Type: "string", Description: "Block ID; omit for insert"}, "text": {Type: "string", Description: "Replacement or insertion content"},
					"action": {Type: "string", Enum: []string{"update", "delete", "insert", "move", "reset", "resource"}},
					"resource": {Type: "object", Required: []string{"kind", "source", "hash", "content"}, Properties: map[string]Property{
						"kind": {Type: "string", Enum: []string{"asset", "canvas", "database"}}, "source": {Type: "string"}, "hash": {Type: "string", Description: "Current SHA-256 from resource read"}, "content": {Type: "string", Description: "Base64 of the proposed resource bytes"},
					}},
					"target": {Type: "string", Description: "Destination container ID for move or insert. Defaults to document root."},
					"after":  {Type: "string", Description: "Predecessor in target container; empty for first"},
					"format": {Type: "string", Enum: []string{"text", "markdown"}},
				}}},
				"resolutions": {Type: "array", Items: &Property{Type: "object", Required: []string{"id", "current", "choice"}, Properties: map[string]Property{
					"id": {Type: "string"}, "current": {Type: "string"}, "signature": {Type: "string", Description: "Copy currentSignature from get"},
					"choice": {Type: "string", Enum: []string{"current", "base", "proposed", "custom", "restore"}},
					"after":  {Type: "string"}, "text": {Type: "string"}, "format": {Type: "string", Enum: []string{"text", "markdown"}},
				}}},
				"selected": {Type: "array", Items: &Property{Type: "string"}, Description: "Pending block IDs for review, historical IDs for create with version, or open suggestion IDs for discuss with stage_selected."},
			},
		},
		OutputSchema:   structuredOutputSchema(),
		EffectScope:    EffectScopeLocal,
		ActionEffects:  mergeEffectMaps(effectMap(ToolEffects{LocalRead: true}, "get", "list", "checkpoints", "resource", "preview_restore"), effectMap(ToolEffects{LocalWrite: true}, "discuss", "create", "save", "merge", "reject", "resolve", "archive", "restore", "duplicate", "rename", "rebase", "checkpoint", "recover")),
		ContextHandler: documentBranchHandler,
	})
}

func documentBranchHandler(ctx context.Context, args map[string]any) (CallToolResult, error) {
	action, _ := args["action"].(string)
	data, err := json.Marshal(args)
	var req model.BranchRequest
	if err != nil || json.Unmarshal(data, &req) != nil {
		return errorResult("invalid branch request"), nil
	}
	op := action
	if action == "merge" {
		op = "request"
	}
	req.Source = invocationSource(ctx)
	result, err := model.DocumentBranches(op, req)
	if err != nil {
		return errorResult(err.Error()), nil
	}
	if r := result.Resource; r != nil {
		out := map[string]any{"action": action, "kind": r.Kind, "hash": r.Hash, "size": len(r.Content)}
		for name, data := range map[string][]byte{"current": r.Content, "base": r.Original, "proposed": r.Proposed} {
			if data != nil && utf8.Valid(data) {
				out[name] = redactSensitiveText(string(data))
			}
		}
		return structuredTextResult("Branch resource metadata and redacted UTF-8 content", out), nil
	}
	for key, name := range result.Branches {
		result.Branches[key] = redactSensitiveText(name)
	}
	for i := range result.Blocks {
		r := &result.Blocks[i]
		for j := range r.Threads {
			t := &r.Threads[j]
			t.Quote, t.Replacement = redactSensitiveText(t.Quote), redactSensitiveText(t.Replacement)
			for k := range t.Messages {
				t.Messages[k].Text = redactSensitiveText(t.Messages[k].Text)
			}
		}
		r.Base, r.Current, r.Proposed = redactSensitiveText(r.Base), redactSensitiveText(r.Current), redactSensitiveText(r.Proposed)
	}
	message := "document branch " + action
	for i := range result.Checkpoints {
		result.Checkpoints[i].Name = redactSensitiveText(result.Checkpoints[i].Name)
	}
	if action == "merge" {
		message = "Review requested. No document changes applied."
	}
	return structuredTextResult(message, map[string]any{"action": action, "branches": result.Branches, "branch": result.Branch, "revision": result.Revision, "blocks": result.Blocks, "requested": result.Requested, "reviews": result.Reviews, "archived": result.Archived, "activity": result.Activity, "checkpoint": result.Checkpoint, "checkpoints": result.Checkpoints}), nil
}
