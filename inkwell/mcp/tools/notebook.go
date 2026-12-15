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

package tools

import (
	"fmt"
	"strings"
	"time"

	"github.com/icha-senpai/note/inkwell/model"
	"github.com/icha-senpai/note/inkwell/sql"
	"github.com/icha-senpai/note/inkwell/util"
)

var NotebookTool = &Tool{
	Name:        "notebook",
	Description: "Notebook management. Actions: list(), removed(), preview_restore(historyPath), restore(historyPath, plan), recovery_status() (read-only local metadata checks, not authentication; check scanComplete before interpreting count), open(id), close(id), create(name), rename(id, name), remove(id), set_icon(id, icon), random_icon(id?).",
	InputSchema: ToolSchema{
		Type: "object",
		Properties: map[string]Property{
			"action":      {Type: "string", Description: "imports lists notebook migration receipts. preview_import_archive(id) reviews moving an unchanged import to history; archive_import(id, plan) applies.", Enum: []string{"list", "removed", "preview_restore", "restore", "recovery_status", "open", "close", "create", "rename", "remove", "set_icon", "random_icon", "imports", "preview_import_archive", "archive_import"}},
			"historyPath": {Type: "string", Description: "Deleted notebook path from removed. Use preview_restore first. An occupied destination cannot be restored."},
			"plan":        {Type: "string", Description: "For restore, repeat historyPath and plan from preview_restore. Restores original IDs. Open-state histories reload the workspace."},
			"id":          {Type: "string", Description: "Notebook ID (for open, close, rename, remove, set_icon, random_icon)"},
			"name":        {Type: "string", Description: "Notebook name (for create, rename)"},
			"icon":        {Type: "string", Description: "Notebook icon (for set_icon). Emoji hex codepoint like \"1f4ca\", emoji character like \"📊\", custom image path like \"1/custom-icon.png\", or dynamic icon URL like \"api/icon/getDynamicIcon?type=8&color=%23d23f31&content=Scribli&id=xxx\""},
		},
		Required: []string{"action"},
	},
	OutputSchema: structuredOutputSchema(),
	EffectScope:  EffectScopeLocal,
	ActionEffects: mergeEffectMaps(
		effectMap(ToolEffects{LocalRead: true}, "list", "recovery_status", "removed", "preview_restore", "imports", "preview_import_archive"),
		effectMap(ToolEffects{LocalStateWrite: true}, "open", "close"),
		effectMap(ToolEffects{LocalWrite: true}, "create", "rename", "remove", "set_icon", "random_icon", "restore", "archive_import"),
	),
	Handler: notebookHandler,
}

func init() {
	register(NotebookTool)
}

func notebookHandler(args map[string]any) (CallToolResult, error) {
	action, _ := args["action"].(string)
	switch action {
	case "imports":
		items, err := model.NotebookImports()
		if err != nil {
			return errorResult(err.Error()), nil
		}
		for i := range items {
			items[i].Name = redactSensitiveText(items[i].Name)
		}
		return structuredTextResult("Notebook imports", map[string]any{"imports": items}), nil
	case "preview_import_archive", "archive_import":
		id, _ := args["id"].(string)
		plan, _ := args["plan"].(string)
		if (action == "archive_import") != (plan != "") {
			return errorResult("supply the reviewed plan only when applying"), nil
		}
		r, err := model.ReviewNotebookImport(id, plan)
		if err != nil {
			return errorResult(err.Error()), nil
		}
		r.Name = redactSensitiveText(r.Name)
		return structuredTextResult("Notebook "+action, map[string]any{"receipt": r}), nil
	case "removed":
		items, err := model.GetNotebookHistory()
		if err != nil {
			return errorResult(err.Error()), nil
		}
		for _, group := range items {
			for _, item := range group.Items {
				item.Title = redactSensitiveText(item.Title)
			}
		}
		return structuredTextResult("Removed notebooks", map[string]any{"histories": items}), nil
	case "preview_restore", "restore":
		p, _ := args["historyPath"].(string)
		plan, _ := args["plan"].(string)
		var report *model.NotebookRestore
		var err error
		if action == "preview_restore" {
			report, err = model.PreviewNotebookRestore(p)
		} else {
			report, err = model.RestoreNotebookHistory(p, plan)
		}
		if err != nil {
			return errorResult(err.Error()), nil
		}
		return structuredTextResult("Notebook "+action, map[string]any{"recovery": report}), nil
	case "recovery_status":
		status := model.EncryptedNotebookStatus()
		for _, box := range status["boxes"].([]map[string]any) {
			box["name"] = redactSensitiveText(box["name"].(string))
		}
		return structuredTextResult("Notebook recovery metadata inspected", status), nil
	case "list":
		return notebookList(args)
	case "open":
		return notebookOpen(args)
	case "close":
		return notebookClose(args)
	case "create":
		return notebookCreate(args)
	case "rename":
		return notebookRename(args)
	case "remove":
		return notebookRemove(args)
	case "set_icon":
		return notebookSetIcon(args)
	case "random_icon":
		return notebookRandomIcon(args)
	}
	return CallToolResult{
		Content: []ContentItem{{Type: "text", Text: "unknown action '" + action + "', expected one of: [list, open, close, create, rename, remove, set_icon, random_icon]"}},
		IsError: true,
	}, nil
}

func notebookList(args map[string]any) (CallToolResult, error) {
	notebooks, err := model.ListNotebooks()
	if err != nil {
		return CallToolResult{Content: []ContentItem{{Type: "text", Text: "list notebooks failed: " + err.Error()}}, IsError: true}, nil
	}

	var sb strings.Builder
	sb.WriteString(fmt.Sprintf("Notebooks (%d):\n\n", len(notebooks)))
	items := make([]map[string]any, 0, len(notebooks))
	for _, nb := range notebooks {
		sb.WriteString(fmt.Sprintf("- %s (id: %s, icon: %s, closed: %v)\n", nb.Name, nb.ID, nb.Icon, nb.Closed))
		items = append(items, notebookSummary(nb))
	}
	return structuredTextResult(sb.String(), map[string]any{
		"action": "list",
		"count":  len(items),
		"items":  items,
	}), nil
}

func notebookCreate(args map[string]any) (CallToolResult, error) {
	name, _ := args["name"].(string)
	if name == "" {
		return CallToolResult{Content: []ContentItem{{Type: "text", Text: "name is required"}}, IsError: true}, nil
	}

	id, err := model.CreateBox(name)
	if err != nil {
		return CallToolResult{Content: []ContentItem{{Type: "text", Text: "create notebook failed: " + err.Error()}}, IsError: true}, nil
	}

	if box := model.Conf.Box(id); nil != box {
		evt := util.NewCmdResult("createnotebook", 0, util.PushModeBroadcast)
		evt.Data = map[string]any{"box": box}
		util.PushEvent(evt)
	}

	return structuredTextResult("notebook created: "+name+" (id: "+id+")", map[string]any{
		"action": "create",
		"id":     id,
		"name":   name,
	}), nil
}

func notebookRename(args map[string]any) (CallToolResult, error) {
	id, _ := args["id"].(string)
	name, _ := args["name"].(string)
	if id == "" || name == "" {
		return CallToolResult{Content: []ContentItem{{Type: "text", Text: "id and name are required"}}, IsError: true}, nil
	}

	reclose := false
	if box := model.Conf.GetBox(id); box != nil && box.Closed {
		if _, err := model.Mount(id); err != nil {
			return CallToolResult{Content: []ContentItem{{Type: "text", Text: "rename notebook failed: notebook is closed and could not be opened: " + err.Error()}}, IsError: true}, nil
		}
		reclose = true
	}
	if err := model.RenameBox(id, name); err != nil {
		if reclose {
			model.Unmount(id)
			time.Sleep(1 * time.Second)
			sql.FlushQueue()
		}
		return CallToolResult{Content: []ContentItem{{Type: "text", Text: "rename notebook failed: " + err.Error()}}, IsError: true}, nil
	}
	if reclose {
		model.Unmount(id)
		time.Sleep(1 * time.Second)
		sql.FlushQueue()
	}

	evt := util.NewCmdResult("renamenotebook", 0, util.PushModeBroadcast)
	evt.Data = map[string]any{"box": id}
	util.PushEvent(evt)

	return structuredTextResult("notebook renamed: "+id+" -> "+name, map[string]any{
		"action":   "rename",
		"id":       id,
		"name":     name,
		"reopened": reclose,
	}), nil
}

func notebookRemove(args map[string]any) (CallToolResult, error) {
	id, _ := args["id"].(string)
	if id == "" {
		return CallToolResult{Content: []ContentItem{{Type: "text", Text: "id is required"}}, IsError: true}, nil
	}

	if err := model.RemoveBox(id); err != nil {
		return CallToolResult{Content: []ContentItem{{Type: "text", Text: "remove notebook failed: " + err.Error()}}, IsError: true}, nil
	}

	evt := util.NewCmdResult("removeBox", 0, util.PushModeBroadcast)
	evt.Data = map[string]any{"box": id}
	util.PushEvent(evt)

	return structuredTextResult("notebook removed: "+id, map[string]any{
		"action": "remove",
		"id":     id,
	}), nil
}

func notebookOpen(args map[string]any) (CallToolResult, error) {
	id, _ := args["id"].(string)
	if id == "" {
		return CallToolResult{Content: []ContentItem{{Type: "text", Text: "id is required"}}, IsError: true}, nil
	}

	existed, err := model.Mount(id)
	if err != nil {
		return CallToolResult{Content: []ContentItem{{Type: "text", Text: "open notebook failed: " + err.Error()}}, IsError: true}, nil
	}

	if box := model.Conf.Box(id); nil != box {
		evt := util.NewCmdResult("mount", 0, util.PushModeBroadcast)
		evt.Data = map[string]any{
			"box":     box,
			"existed": existed,
		}
		util.PushEvent(evt)
	}

	time.Sleep(1 * time.Second)
	sql.FlushQueue()

	return structuredTextResult("notebook opened: "+id, map[string]any{
		"action":  "open",
		"id":      id,
		"existed": existed,
	}), nil
}

func notebookClose(args map[string]any) (CallToolResult, error) {
	id, _ := args["id"].(string)
	if id == "" {
		return CallToolResult{Content: []ContentItem{{Type: "text", Text: "id is required"}}, IsError: true}, nil
	}

	model.Unmount(id)

	time.Sleep(1 * time.Second)
	sql.FlushQueue()

	return structuredTextResult("notebook closed: "+id, map[string]any{
		"action": "close",
		"id":     id,
	}), nil
}

func notebookSetIcon(args map[string]any) (CallToolResult, error) {
	id, _ := args["id"].(string)
	icon, _ := args["icon"].(string)
	if id == "" {
		return CallToolResult{Content: []ContentItem{{Type: "text", Text: "id is required"}}, IsError: true}, nil
	}

	exists := false
	if notebooks, err := model.ListNotebooks(); err == nil {
		for _, nb := range notebooks {
			if nb.ID == id {
				exists = true
				break
			}
		}
	}
	if !exists {
		return CallToolResult{Content: []ContentItem{{Type: "text", Text: "notebook not found: " + id}}, IsError: true}, nil
	}

	if err := model.SetBoxIcon(id, icon); err != nil {
		return CallToolResult{Content: []ContentItem{{Type: "text", Text: err.Error()}}, IsError: true}, nil
	}
	util.PushReloadFiletree()

	return structuredTextResult("notebook icon set: "+id+" -> "+icon, map[string]any{
		"action": "set_icon",
		"id":     id,
		"icon":   icon,
	}), nil
}

func notebookRandomIcon(args map[string]any) (CallToolResult, error) {
	id, _ := args["id"].(string)

	notebooks, err := model.ListNotebooks()
	if err != nil {
		return CallToolResult{Content: []ContentItem{{Type: "text", Text: "list notebooks failed: " + err.Error()}}, IsError: true}, nil
	}

	targets := notebooks
	if id != "" {
		var found bool
		for _, nb := range notebooks {
			if nb.ID == id {
				targets = []*model.Box{nb}
				found = true
				break
			}
		}
		if !found {
			return CallToolResult{Content: []ContentItem{{Type: "text", Text: "notebook not found: " + id}}, IsError: true}, nil
		}
	}
	if len(targets) == 0 {
		return CallToolResult{Content: []ContentItem{{Type: "text", Text: "no notebooks to update"}}, IsError: true}, nil
	}

	var sb strings.Builder
	items := make([]map[string]any, 0, len(targets))
	sb.WriteString(fmt.Sprintf("Randomized icons for %d notebook(s):\n", len(targets)))
	for _, nb := range targets {
		oldIcon := nb.Icon
		newIcon := randomEmoji()
		if err := model.SetBoxIcon(nb.ID, newIcon); err != nil {
			util.PushReloadFiletree()
			return CallToolResult{Content: []ContentItem{{Type: "text", Text: err.Error()}}, IsError: true}, nil
		}
		sb.WriteString(fmt.Sprintf("- %s (id: %s): %s -> %s\n", nb.Name, nb.ID, oldIcon, newIcon))
		items = append(items, map[string]any{
			"id":      nb.ID,
			"name":    nb.Name,
			"oldIcon": oldIcon,
			"newIcon": newIcon,
		})
	}

	util.PushReloadFiletree()

	return structuredTextResult(sb.String(), map[string]any{
		"action": "random_icon",
		"count":  len(items),
		"items":  items,
	}), nil
}

func notebookSummary(nb *model.Box) map[string]any {
	if nb == nil {
		return map[string]any{}
	}
	return map[string]any{
		"id":     nb.ID,
		"name":   nb.Name,
		"icon":   nb.Icon,
		"closed": nb.Closed,
	}
}
