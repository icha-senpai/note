// Scribli - Refactor your thinking
// SPDX-License-Identifier: AGPL-3.0-or-later

package tools

import (
	"encoding/json"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/icha-senpai/note/inkwell/av"
	"github.com/icha-senpai/note/inkwell/model"
)

func TestHistoricalRollupReadback(t *testing.T) {
	table := &av.Table{BaseInstance: &av.BaseInstance{}, Columns: []*av.TableColumn{{BaseInstanceField: &av.BaseInstanceField{ID: "sum", Type: av.KeyTypeRollup}}}}
	for _, rollup := range []*av.ValueRollup{{Unavailable: true}, {}, {Contents: []*av.Value{{Type: av.KeyTypeNumber, Number: &av.ValueNumber{IsNotEmpty: true}}}}} {
		value := &av.Value{Type: av.KeyTypeRollup, KeyID: "sum", Rollup: rollup}
		table.Rows = append(table.Rows, &av.TableRow{Cells: []*av.TableCell{{BaseValue: &av.BaseValue{ValueType: av.KeyTypeRollup, Value: value}}}})
	}
	rows := databaseRenderedRows(nil, table)
	for i, want := range []any{nil, []any{}, []any{float64(0)}} {
		cell := rows[i]["cells"].([]map[string]any)[0]
		if !reflect.DeepEqual(cell["typed"], want) || (cell["unavailable"] == true) != (i == 0) {
			t.Fatalf("wrong rollup state: %+v", cell)
		}
	}
}

func TestDatabaseColorDiscovery(t *testing.T) {
	// Exercise the serialized tools/list schema, including local references.
	raw, err := json.Marshal(GetTool("database").InputSchema)
	if err != nil {
		t.Fatal(err)
	}
	var schema ToolSchema
	if err = json.Unmarshal(raw, &schema); err != nil {
		t.Fatal(err)
	}
	validator, err := CompileToolValidator(&Tool{InputSchema: schema})
	if err != nil {
		t.Fatal(err)
	}
	number := map[string]any{"content": 0.0, "isNotEmpty": true}
	leaf := map[string]any{"column": "cost", "operator": "=", "value": map[string]any{"type": "number", "number": number}}
	group := map[string]any{"combination": "and", "filters": []any{leaf}, "value": nil, "operator": "", "column": ""}
	rule := map[string]any{"id": "free", "enabled": true, "color": "#ff8800", "filter": group}
	args := map[string]any{"action": "preview_cells", "batch": map[string]any{"revision": "current", "schema": map[string]any{"action": "colors", "viewID": "gallery", "colors": []any{rule}}}}
	if err = validator.ValidateInput(args); err != nil {
		t.Fatal(err)
	}
	number["content"] = "0"
	if validator.ValidateInput(args) == nil {
		t.Fatal("nested numeric filter accepted a string")
	}
	number["content"] = 0.0
	leaf["operator"] = "unknown"
	if validator.ValidateInput(args) == nil {
		t.Fatal("unknown operator advertised as valid")
	}
}

func TestRequestDiscovery(t *testing.T) {
	// Some models double as responses. These fields are derived, desktop-only,
	// or (for widgets) deliberately excluded from persisted definitions.
	excluded := map[string][]string{
		"knowledge":                           {"access"},
		"knowledge.capture":                   {"created", "updated", "source"},
		"knowledge.manuscript.sections":       {"threads", "liveHash", "liveMarkdown", "words", "markdown", "changed", "missing"},
		"knowledge.workspace.widgets.report":  {"explainItem", "drill", "revision", "page"},
		"knowledge.workspace.widgets.compare": {"explainItem", "drill", "revision", "page"},
		"document_branch.discussion":          {"section"},
	}
	databaseFields := []string{"checkpointID", "historyCapture", "spatial", "databaseAction", "recordLayout", "databaseRevision", "itemID", "project", "report", "includeLinks", "includeIncoming", "includeItems", "batch"}
	var check func(string, reflect.Type, map[string]Property)
	check = func(path string, typ reflect.Type, props map[string]Property) {
		t.Helper()
		for i := 0; i < typ.NumField(); i++ {
			field := typ.Field(i)
			if field.Anonymous {
				check(path, field.Type, props)
				continue
			}
			key, _, _ := strings.Cut(field.Tag.Get("json"), ",")
			if key == "" || key == "-" {
				continue
			}
			name := path + "." + key
			prop, ok := props[key]
			if slices.Contains(excluded[path], key) {
				if ok {
					t.Errorf("unexpected writable field %s", name)
				}
				continue
			}
			if path == "knowledge" && (key == "databaseName" || key == "databaseBlock") {
				alias := map[string]string{"databaseName": "name", "databaseBlock": "blockID"}[key]
				name = "database." + alias
				prop, ok = GetTool("database").InputSchema.Properties[alias]
			} else if path == "knowledge" && slices.Contains(databaseFields, key) {
				name = "database." + key
				prop, ok = GetTool("database").InputSchema.Properties[key]
			}
			if !ok {
				t.Errorf("missing %s", name)
				continue
			}
			ft := field.Type
			for ft.Kind() == reflect.Pointer || ft.Kind() == reflect.Slice && prop.Items != nil {
				if ft.Kind() == reflect.Slice {
					prop = *prop.Items
				}
				ft = ft.Elem()
			}
			if ft.Kind() == reflect.Struct && prop.Ref == "" {
				check(name, ft, prop.Properties)
			}
		}
	}
	check("knowledge", reflect.TypeOf(model.KnowledgeRequest{}), GetTool("knowledge").InputSchema.Properties)
	check("study", reflect.TypeOf(model.StudyRequest{}), GetTool("study").InputSchema.Properties)
	check("document_branch", reflect.TypeOf(model.BranchRequest{}), GetTool("document_branch").InputSchema.Properties)
}

func TestStudyChannelParity(t *testing.T) {
	study := GetTool("study")
	if study == nil {
		t.Fatal("missing study tool")
	}
	for _, action := range study.InputSchema.Properties["action"].Enum {
		write := (model.StudyRequest{Action: action}).Writes()
		if effect, ok := study.EffectsFor(action); !ok || effect != (ToolEffects{LocalRead: !write, LocalWrite: write}) {
			t.Errorf("study.%s: MCP effects %+v disagree with HTTP write=%t", action, effect, write)
		}
	}
}

// HTTP uses KnowledgeRead for read-only accounts; MCP uses the advertised
// effects. A new operation must not be writable through just one boundary.
func TestKnowledgeChannelParity(t *testing.T) {
	knowledge, database := GetTool("knowledge"), GetTool("database")
	if knowledge == nil || database == nil {
		t.Fatal("missing knowledge or database tool")
	}
	check := func(tool *Tool, action, operation string) {
		t.Helper()
		effect, ok := tool.EffectsFor(action)
		read := model.KnowledgeRead(operation)
		if !ok || !slices.Contains(tool.InputSchema.Properties["action"].Enum, action) ||
			effect != (ToolEffects{LocalRead: read, LocalWrite: !read}) {
			t.Errorf("%s.%s does not match knowledge HTTP %s (read=%t): %+v", tool.Name, action, operation, read, effect)
		}
	}
	for _, action := range knowledge.InputSchema.Properties["action"].Enum {
		if slices.Contains([]string{"access", "openai_grant", "openai_grant_document", "openai_grant_full", "openai_status", "openai_revoke"}, action) {
			t.Errorf("desktop-only control advertised over MCP: %s", action)
		}
		check(knowledge, action, action)
	}
	for _, action := range []string{"memberships", "preview_cells", "apply_cells", "record", "preview_record", "apply_record", "save_record_layout", "save_database_action", "save_project", "save_spatial_canvas"} {
		check(database, action, action)
	}
	for action, operation := range map[string]string{
		"describe": "describe_database", "report": "database_report",
		"project": "database_project", "spatial": "database_spatial",
		"save_checkpoint": "save_database_checkpoint", "recover_checkpoint": "recover_database_checkpoint",
		"verify_checkpoints":        "verify_database_checkpoints",
		"preview_retire_checkpoint": "preview_retire_checkpoint",
		"retire_checkpoint":         "retire_checkpoint",
		"rebuild_checkpoint":        "rebuild_database_checkpoint",
		"create":                    "create_database", "search": "query",
	} {
		check(database, action, operation)
	}
}
