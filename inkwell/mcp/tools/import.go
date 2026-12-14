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
	"path/filepath"

	"github.com/icha-senpai/note/inkwell/model"
	"github.com/icha-senpai/note/inkwell/util"
)

var ImportTool = &Tool{
	Name:        "import",
	Description: "Import operations (absolute local paths). Actions: md(notebook, path, targetPath?), sy(notebook, path, targetPath?) — .sy.zip, data(path) — full backup zip.",
	InputSchema: ToolSchema{
		Type: "object",
		Properties: map[string]Property{
			"action":     {Type: "string", Description: "Operation", Enum: []string{"md", "sy", "data"}},
			"notebook":   {Type: "string", Description: "Notebook ID (for md, sy)"},
			"path":       {Type: "string", Description: "Absolute local file path"},
			"targetPath": {Type: "string", Description: "Target internal filesystem path (for md, sy; default /). This is the ID-based path like /2022...ws.sy, not hPath."},
		},
		Required: []string{"action"},
	},
	OutputSchema:  structuredOutputSchema(),
	EffectScope:   EffectScopeLocal,
	ActionEffects: effectMap(ToolEffects{LocalRead: true, LocalWrite: true}, "md", "sy", "data"),
	Handler:       importHandler,
}

func init() {
	register(ImportTool)
}

func importHandler(args map[string]any) (CallToolResult, error) {
	action, _ := args["action"].(string)
	switch action {
	case "md":
		return importMd(args)
	case "sy":
		return importSy(args)
	case "data":
		return importData(args)
	}
	return CallToolResult{
		Content: []ContentItem{{Type: "text", Text: "unknown action '" + action + "', expected one of: [md, sy, data]"}},
		IsError: true,
	}, nil
}

func importMd(args map[string]any) (CallToolResult, error) {
	notebook, _ := args["notebook"].(string)
	filePath, _ := args["path"].(string)
	if filePath == "" {
		return CallToolResult{Content: []ContentItem{{Type: "text", Text: "path is required"}}, IsError: true}, nil
	}
	if notebook == "" {
		return CallToolResult{Content: []ContentItem{{Type: "text", Text: "notebook is required"}}, IsError: true}, nil
	}
	absPath, err := filepath.Abs(filePath)
	if err != nil {
		return CallToolResult{Content: []ContentItem{{Type: "text", Text: "resolve path failed: " + err.Error()}}, IsError: true}, nil
	}
	targetPath, _ := args["targetPath"].(string)
	if targetPath == "" {
		targetPath = "/"
	}
	if err := model.ImportFromLocalPath(notebook, absPath, targetPath); err != nil {
		return CallToolResult{Content: []ContentItem{{Type: "text", Text: "import md failed: " + err.Error()}}, IsError: true}, nil
	}
	util.PushReloadFiletree()
	return structuredTextResult("markdown imported to notebook "+notebook, map[string]any{
		"action":     "md",
		"notebook":   notebook,
		"path":       absPath,
		"targetPath": targetPath,
	}), nil
}

func importSy(args map[string]any) (CallToolResult, error) {
	notebook, _ := args["notebook"].(string)
	filePath, _ := args["path"].(string)
	if filePath == "" {
		return CallToolResult{Content: []ContentItem{{Type: "text", Text: "path is required"}}, IsError: true}, nil
	}
	if notebook == "" {
		return CallToolResult{Content: []ContentItem{{Type: "text", Text: "notebook is required"}}, IsError: true}, nil
	}
	absPath, err := filepath.Abs(filePath)
	if err != nil {
		return CallToolResult{Content: []ContentItem{{Type: "text", Text: "resolve path failed: " + err.Error()}}, IsError: true}, nil
	}
	targetPath, _ := args["targetPath"].(string)
	if targetPath == "" {
		targetPath = "/"
	}
	if err := model.ImportSY(absPath, notebook, targetPath); err != nil {
		return CallToolResult{Content: []ContentItem{{Type: "text", Text: "import sy failed: " + err.Error()}}, IsError: true}, nil
	}
	util.PushReloadFiletree()
	return structuredTextResult("sy archive imported to notebook "+notebook, map[string]any{
		"action":     "sy",
		"notebook":   notebook,
		"path":       absPath,
		"targetPath": targetPath,
	}), nil
}

func importData(args map[string]any) (CallToolResult, error) {
	filePath, _ := args["path"].(string)
	if filePath == "" {
		return CallToolResult{Content: []ContentItem{{Type: "text", Text: "path is required"}}, IsError: true}, nil
	}
	absPath, err := filepath.Abs(filePath)
	if err != nil {
		return CallToolResult{Content: []ContentItem{{Type: "text", Text: "resolve path failed: " + err.Error()}}, IsError: true}, nil
	}
	if err := model.ImportData(absPath); err != nil {
		return CallToolResult{Content: []ContentItem{{Type: "text", Text: "import data failed: " + err.Error()}}, IsError: true}, nil
	}
	return structuredTextResult("data backup imported", map[string]any{
		"action": "data",
		"path":   absPath,
	}), nil
}
