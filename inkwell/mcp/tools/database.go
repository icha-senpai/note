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
	"context"
	"encoding/json"
	"fmt"
	"strings"

	"github.com/icha-senpai/note/inkwell/av"
	"github.com/icha-senpai/note/inkwell/model"
	"github.com/icha-senpai/note/third_party/forks/lute/ast"
)

func databaseColorFilterSchema() ToolSchema {
	text := Property{Type: "object", Properties: map[string]Property{"content": {Type: "string"}}}
	date := Property{Type: "object", Description: "Unix milliseconds. Set isNotEmpty for the start and isNotEmpty2 for a range end.", Properties: map[string]Property{
		"content": {Type: "integer"}, "content2": {Type: "integer"}, "isNotEmpty": {Type: "boolean"}, "isNotEmpty2": {Type: "boolean"},
		"hasEndDate": {Type: "boolean"}, "isNotTime": {Type: "boolean"},
	}}
	relative := Property{Type: "object", Properties: map[string]Property{
		"count": {Type: "integer"}, "unit": {Type: "integer", Description: "0 day, 1 week, 2 month, 3 year"},
		"direction": {Type: "integer", Description: "-1 before, 0 this, 1 after"},
	}}
	return ToolSchema{Type: "object", AnyOf: []ToolSchema{
		{Required: []string{"column", "operator", "value"}, Properties: map[string]Property{
			"column":       {Type: "string", Description: "Field ID from describe"},
			"operator":     {Type: "string", Enum: []string{"=", "!=", ">", ">=", "<", "<=", "Contains", "Does not contains", "Is empty", "Is not empty", "Starts with", "Ends with", "Is between", "Is true", "Is false"}},
			"quantifier":   {Type: "string", Enum: []string{"", "Any", "All", "None"}},
			"relativeDate": relative, "relativeDate2": relative,
			"value": {Type: "object", Required: []string{"type"}, Description: "Match the field type even for empty checks. Supply the corresponding typed comparison value.", Properties: map[string]Property{
				"type":  {Type: "string", Enum: []string{"block", "text", "number", "date", "created", "updated", "select", "mSelect", "checkbox", "url", "email", "phone"}},
				"block": text, "text": text, "url": text, "email": text, "phone": text,
				"date": date, "created": date, "updated": date,
				"number":   {Type: "object", Description: "Set isNotEmpty true even for zero.", Properties: map[string]Property{"content": {Type: "number"}, "isNotEmpty": {Type: "boolean"}}},
				"checkbox": {Type: "object", Properties: map[string]Property{"checked": {Type: "boolean"}}},
				"mSelect":  {Type: "array", Items: &text, Description: "Option names as content, for both select and mSelect."},
			}},
		}},
		{Required: []string{"combination", "filters"}, Properties: map[string]Property{
			"combination": {Type: "string", Enum: []string{"and", "or"}},
			"filters":     {Type: "array", Description: "One or more conditions or nested groups.", Items: &Property{Ref: "#/$defs/colorFilter"}},
		}},
	}}
}

func databaseLayouts() []string {
	var names []string
	for _, layout := range av.Layouts() {
		names = append(names, string(layout))
	}
	return names
}

var importStreamProperty = Property{Type: "object", Description: "Part of one delimited append job. Use a stable 64-character lowercase hex source digest, one-based part and total. Inspect returns completed progress at the current revision.", Required: []string{"job", "part", "total"}, Properties: map[string]Property{"job": {Type: "string"}, "part": {Type: "integer"}, "total": {Type: "integer"}}}

var DatabaseTool = &Tool{
	Name:        "database",
	Description: "Attribute view (database) operations. Actions: create(name, id?, blockID?), search(keyword), get(id), render(id, viewID?, query?, page=1, pageSize=50), keys(id), key_add(id, name, type, icon?, prev?), key_remove(id, keyID, removeRelationDest?), item_add(id, blockID?, content?, viewID?, groupID?, previousID?, detached?, ignoreDefaultFill?), item_remove(id, itemIDs comma-separated), item_update(id, keyID, itemID, value as JSON string), view_list(id), view_add(id, name?, layout?), view_remove(id, viewID), view_update(id, viewID, name?, desc?, icon?, pageSize?, hideName?), view_layout(id, blockID, layout) changes a bound view's layout, view_group(id, blockID, keyID?, order?, hideEmpty?) sets grouping/group-by on a bound view (empty keyID clears), unused(), clean(id?).",
	InputSchema: ToolSchema{
		Type: "object",
		Defs: map[string]ToolSchema{"colorFilter": databaseColorFilterSchema()},
		Properties: map[string]Property{
			"includeLinks":    {Type: "boolean", Description: "In describe, return notebook-visible database links with relationship IDs for knowledge get/set/history."},
			"includeItems":    {Type: "boolean", Description: "Include native item IDs, titles and hierarchies keyed by parent field ID in describe, independent of view filters."},
			"includeIncoming": {Type: "boolean", Description: "In describe, scan this notebook for fields and views referencing this database. Check incoming.unavailable before interpreting missing references."},
			"action":          {Type: "string", Description: "describe(notebook, id?) returns supported schema, native revision, fields, views and anchors. memberships(notebook, blockID) lists native records for a document or block. render/history/snapshot return typed cells. render(id, blockID) uses that placement's view. view_select(id, blockID, viewID) changes only that placement. Record forms, project, save_project, report, preview_cells and apply_cells require notebook and id.", Enum: []string{"verify_checkpoints", "recover_checkpoint", "rebuild_checkpoint", "save_checkpoint", "spatial", "save_spatial_canvas", "save_database_action", "record", "save_record_layout", "preview_record", "apply_record", "save_project", "project", "report", "preview_cells", "apply_cells", "describe", "memberships", "create", "search", "get", "render", "history", "snapshot", "keys", "key_add", "key_remove", "item_add", "item_remove", "item_update", "view_list", "view_select", "view_add", "view_remove", "view_update", "view_layout", "view_group", "unused", "clean"}},
			"checkpointName":  {Type: "string", Description: "save_checkpoint requires notebook, id, checkpointName and reviewed databaseRevision. Retain exact native bytes for report.capture or project.baseline; manage access required."},
			"historyCapture":  {Type: "string", Description: "save_checkpoint only: select an ordinary capture from report.historyWindows and pass that report's revision as databaseRevision. Omit to keep live data."},
			"spatial": {Type: "object", Description: "Live notebook record graph or offline coordinates. Graph focus accepts a full record ID. Latitude and longitude require numeric field IDs.", Required: []string{"mode"}, Properties: map[string]Property{
				"mode": {Type: "string", Enum: []string{"graph", "map"}}, "search": {Type: "string"}, "relation": {Type: "string"}, "focus": {Type: "string"}, "depth": {Type: "integer", Description: "1 to 4 hops"}, "latitude": {Type: "string"}, "longitude": {Type: "string"},
			}},
			"plan": {Type: "string", Description: "save_spatial_canvas requires the spatial.plan from this channel and identical graph selection. verify_checkpoints(notebook,id) returns checkpointAudit.copies and missing. For recover_checkpoint, give an unnamed copy's plan, revision as databaseRevision, and checkpointName. For rebuild_checkpoint, supply a missing entry's plan and revision as databaseRevision. Only recreates an absent payload from exactly matching live or historical bytes."},
			"databaseAction": {Type: "object", Description: "Save with notebook revision and databaseRevision. Field IDs reference native text, number or checkbox fields.", Required: []string{"name", "trigger", "field", "value"}, Properties: map[string]Property{
				"id": {Type: "string"}, "name": {Type: "string"}, "trigger": {Type: "string", Enum: []string{"manual", "button", "schedule"}}, "disabled": {Type: "boolean"}, "field": {Type: "string"}, "matchAny": {Type: "boolean"},
				"start": {Type: "string", Description: "Schedule RFC3339 start. Save disabled, preview_cells with actionID, then repeat unchanged with disabled false and top-level plan from batch.plan."}, "everyMinutes": {Type: "integer", Description: "0 for once, otherwise 1 to 525600 minutes"},
				"value": {AnyOf: []Property{{Type: "string"}, {Type: "number"}, {Type: "boolean"}}},
				"filters": {Type: "array", Items: &Property{Type: "object", Required: []string{"field", "op"}, Properties: map[string]Property{
					"field": {Type: "string"}, "op": {Type: "string", Enum: []string{"eq", "ne", "gt", "gte", "lt", "lte", "contains", "present", "missing", "error"}}, "value": {AnyOf: []Property{{Type: "string"}, {Type: "number"}, {Type: "boolean"}}},
				}}},
			}},
			"databaseRevision": {Type: "string", Description: "For save_record_layout, database.revision from describe, plus top-level notebook revision. Use record with itemID then preview_record and apply_record with itemID, notebook revision and batch."},
			"recordLayout": {Type: "object", Required: []string{"mode", "sections"}, Properties: map[string]Property{
				"mode": {Type: "string", Enum: []string{"inline", "dialog", "wide"}},
				"sections": {Type: "array", Items: &Property{Type: "object", Required: []string{"fields"}, Properties: map[string]Property{
					"name": {Type: "string"}, "tab": {Type: "string"}, "fields": {Type: "array", Items: &Property{Type: "object", Required: []string{"id"}, Properties: map[string]Property{
						"id": {Type: "string"}, "required": {Type: "boolean"}, "readOnly": {Type: "boolean"}, "when": {Type: "string", Description: "Unconditional checkbox field ID; missing never matches"}, "unchecked": {Type: "boolean"},
					}}},
				}}},
			}},
			"revision": {Type: "string", Description: "For save_project: top-level notebook revision from project, plus database revision inside project. Omit project on reads to reuse saved fields."},
			"project": {Type: "object", Required: []string{"schedule"}, Description: "Schedule field IDs: date schedule, self-relation predecessors, checkbox milestone/completed, text/select owner and numeric hours. Optional baseline capture. Move previews return revision and changes for preview_cells then apply_cells.", Properties: map[string]Property{
				"schedule": {Type: "string"}, "predecessors": {Type: "string"}, "milestone": {Type: "string"}, "completed": {Type: "string"}, "owner": {Type: "string"}, "hours": {Type: "string"}, "baseline": {Type: "string"},
				"repeat": {Type: "string", Description: "Text/select field with daily, weekdays, weekly, biweekly, monthly, quarterly or yearly"}, "advance": {Type: "boolean", Description: "With move and revision instead of days: advance one occurrence and reopen completed task"},
				"move": {Type: "string", Description: "Item ID to shift by calendar days, with revision"}, "revision": {Type: "string"}, "days": {Type: "integer"}, "cascade": {Type: "boolean", Description: "Push overlapping unfinished successors after their latest predecessor"},
			}},
			"report": {Type: "object", Description: "All-record pivot; {} discovers captures and count. Row and column are scalar field IDs. Measure is number or checkbox. Only use numeric stats when values > 0. Drill with returned cell ID or total and report revision.", Properties: map[string]Property{
				"row": {Type: "string"}, "column": {Type: "string"}, "measure": {Type: "string"}, "period": {Type: "string", Enum: []string{"day", "week", "month", "quarter", "year"}},
				"dateField": {Type: "string", Description: "Date, created or updated field ID. Inclusive local dates apply to range starts. Created and updated use record timestamps in the selected database revision, not linked document dates. These also support row and column grouping."}, "from": {Type: "string", Description: "YYYY-MM-DD"}, "through": {Type: "string", Description: "YYYY-MM-DD"},
				"capture": {Type: "string"}, "revision": {Type: "string"}, "drill": {Type: "string"}, "page": {Type: "integer"},
				"explainItem": {Type: "string", Description: "Explain a single record's formula. Send item ID, measure (computed field ID), exact revision and optional capture without filters or drill. Returns calculation steps instead of totals."},
			}},
			"batch": {Type: "object", Required: []string{"revision"}, Properties: map[string]Property{
				"transfer": {Type: "object", Description: "Use preview_cells to export or inspect CSV/TSV. For update or append, map each column by field ID, itemID, title or empty string to ignore. Repeat with plan through apply_cells.", Required: []string{"mode", "format"}, Properties: map[string]Property{
					"mode": {Type: "string", Enum: []string{"export", "inspect", "update", "append"}}, "format": {Type: "string", Enum: []string{"csv", "tsv"}}, "data": {Type: "string"},
					"includeFormulas":  {Type: "boolean", Description: "Export only: add read-only formula results and separate error columns."},
					"stream":           importStreamProperty,
					"allowDuplicate":   {Type: "boolean", Description: "Confirm duplicate source rows reported by inspect for this sequential append."},
					"includeRelations": {Type: "boolean", Description: "Export only: add JSON arrays of stored record:databaseID:itemID links, without resolving targets."},
					"fields":           {Type: "array", Items: &Property{Type: "string"}}, "match": {Type: "string", Description: "Update only: itemID or distinct text, email or number field ID"}, "clearBlank": {Type: "boolean"}, "encoded": {Type: "boolean", Description: "Decode Scribli exported text escapes"},
				}},
				"actionID": {Type: "string", Description: "Execute saved action instead of explicit changes. Use preview_cells then apply_cells with plan."}, "itemID": {Type: "string", Description: "Required only for button actions"},
				"revision": {Type: "string", Description: "Native database revision from describe"},
				"schema": {Type: "object", Description: "Review a single field change instead of cell edits. Apply and undo require manage. Convert copies to a new field, retaining the original. Validate takes keyID and validation instead of name.", Required: []string{"action"}, Properties: map[string]Property{
					"action": {Type: "string", Enum: []string{"create", "rename", "convert", "validate", "formula", "colors", "format", "view_query", "view_columns", "calendar", "projection"}},
					"projection": {Type: "object", Description: "Replace settings on viewID with matching kind. Use field IDs. Omit measure for count, supply a numeric field for sum.", Properties: map[string]Property{
						"kind": {Type: "string", Enum: databaseLayouts()[4:]}, "category": {Type: "string"}, "measure": {Type: "string"}, "series": {Type: "string"},
						"relation": {Type: "string"}, "date": {Type: "string"}, "latitude": {Type: "string"}, "longitude": {Type: "string"},
						"chart": {Type: "string", Enum: []string{"bar", "line", "pie"}}, "widget": {Type: "string", Enum: []string{"list", "timeline", "pivot"}},
						"widgets": {Type: "array", Description: "Dashboard: 1-12 ordered widgets with unique IDs. Height in pixels, 140-800. Use field IDs.", Items: &Property{Type: "object", Properties: map[string]Property{
							"id": {Type: "string"}, "name": {Type: "string"}, "wide": {Type: "boolean"}, "height": {Type: "integer"},
							"style":   {Type: "string", Enum: []string{"bar", "line", "pie", "pivot", "metric", "list", "timeline"}},
							"measure": {Type: "string"}, "category": {Type: "string"}, "series": {Type: "string"}, "date": {Type: "string"},
						}}},
					}},
					"viewID":  {Type: "string", Description: "Native view ID for colors, view_query, view_columns or calendar from describe.database.views"},
					"dateKey": {Type: "string", Description: "calendar: date, created or updated field ID in this view. Empty string returns to the first eligible column. Read effectiveDateKey to verify."},
					"columns": {Type: "array", Items: &Property{Type: "string"}, Description: "view_columns: list every saved view column ID exactly once in display order, including hidden fields. Omit to preserve order."},
					"hidden":  {Type: "array", Items: &Property{Type: "string"}, Description: "view_columns: replace hidden field IDs. Omit to preserve visibility or send [] to show all. Hiding does not restrict access."},
					"filters": {Type: "array", Description: "view_query: replace this view's scalar filters. Top-level conditions use AND. Supply one explicit group for OR. [] clears; omit to preserve.", Items: &Property{Ref: "#/$defs/colorFilter"}},
					"sorts": {Type: "array", Description: "view_query: replace sort priority in order, one entry per field ID. [] clears; omit to preserve.", Items: &Property{Type: "object", Required: []string{"column", "order"}, Properties: map[string]Property{
						"column": {Type: "string"}, "order": {Type: "string", Enum: []string{"ASC", "DESC"}},
					}}},
					"colors": {Type: "array", Description: "Ordered, first matching rule wins. Use [] to clear this view. Native filter has column, operator and typed value, or combination and filters.", Items: &Property{Type: "object", Required: []string{"id", "enabled", "color", "filter"}, Properties: map[string]Property{
						"id": {Type: "string"}, "enabled": {Type: "boolean"}, "color": {Type: "string", Description: "#RRGGBB"}, "filter": {Ref: "#/$defs/colorFilter"},
					}}},
					"numberFormat": {Type: "string", Description: "For format with keyID: empty string, commas, percent or supported currency code (USD, EUR etc.)"},
					"formula":      {Type: "string", Description: "Create with name and type number/text/checkbox, or update with action formula and keyID. Use field(\"ID\"), count(\"relationID\"), choose, coalesce and arithmetic. Preview returns samples."},
					"validation": {Type: "object", Description: "Replace field rules. Use {} to remove them.", Properties: map[string]Property{
						"maxLinks":  {Type: "integer", Description: "Maximum links per item on this side of a relation; omit for unlimited."},
						"hierarchy": {Type: "boolean", Description: "Self-relations only: one optional parent per item, no cycles."},
						"unique":    {Type: "boolean"}, "minimum": {Type: "number"}, "maximum": {Type: "number"}, "integer": {Type: "boolean"}, "maxLength": {Type: "integer"},
					}},
					"name": {Type: "string"}, "keyID": {Type: "string", Description: "Source field for rename or convert"},
					"newID": {Type: "string", Description: "For create and convert, omit on preview then supply the returned batch.fieldID on apply."},
					"type":  {Type: "string", Enum: []string{"text", "number", "checkbox", "date", "url", "email", "phone", "select", "mSelect", "rollup"}},
					"lookup": {Type: "object", Description: "For create with type rollup. Describe the related database for its revision and operators by field ID. Empty operator returns the linked values.", Required: []string{"relationID", "databaseID", "revision", "fieldID", "operator"}, Properties: map[string]Property{
						"relationID": {Type: "string"}, "databaseID": {Type: "string"}, "revision": {Type: "string"}, "fieldID": {Type: "string"}, "operator": {Type: "string"},
					}},
					"options": {Type: "array", Description: "Required only for select or mSelect", Items: &Property{Type: "string"}},
				}},
				"plan":       {Type: "string", Description: "Required for apply_cells; repeat preview input with its plan"},
				"undo":       {Type: "boolean", Description: "Restore the latest batch at this revision instead of supplying changes"},
				"undoStream": {Type: "string", Description: "With undo:true review all consecutive parts of this streamed job digest. Returns one title per removed row. Applying requires manage access."},
				"changes": {Type: "array", Items: &Property{Type: "object", Required: []string{"itemID", "keyID"}, Properties: map[string]Property{
					"itemID": {Type: "string"}, "keyID": {Type: "string"}, "clear": {Type: "boolean"}, "value": {Description: "Text, contact string, number, checkbox, existing option names (one for select), or a date range in Unix milliseconds.", OneOf: []Property{{Type: "number"}, {Type: "string"}, {Type: "boolean"}, {Type: "array", Items: &Property{Type: "string"}}, {Type: "object", Required: []string{"start"}, Properties: map[string]Property{"start": {Type: "number"}, "end": {Type: "number"}, "dateOnly": {Type: "boolean"}}}}},
				}}},
			}},
			"notebook":           {Type: "string", Description: "Required for describe and memberships. For create, selects the open notebook's storage and requires manage access. For search, restricts results to placed databases in that notebook."},
			"created":            {Type: "string", Description: "History version time in Unix seconds for history. Uncaptured data is unavailable, not live."},
			"snapshot":           {Type: "string", Description: "Repository index ID for snapshot; returns the saved default view."},
			"layout":             {Type: "string", Description: "Native view layout for view_add or view_layout", Enum: databaseLayouts()},
			"viewID":             {Type: "string", Description: "View ID (for render, item_add, view_remove, view_update)"},
			"copyViewID":         {Type: "string", Description: "view_add: duplicate this view with its settings and the same records, instead of supplying layout"},
			"desc":               {Type: "string", Description: "View description (for view_update)"},
			"order":              {Type: "string", Description: "Group order for view_group: asc/desc (default asc)", Enum: []string{"asc", "desc"}},
			"hideEmpty":          {Type: "boolean", Description: "Hide empty groups (for view_group) or hide the database name (for view_update)"},
			"hideName":           {Type: "boolean", Description: "Hide the attribute view name on the view (for view_update)"},
			"keyword":            {Type: "string", Description: "Search keyword (for search)"},
			"id":                 {Type: "string", Description: "Attribute view ID (optional for create, required for get, render, keys, key_add, key_remove, item_add, item_remove, item_update, view_list, view_add, view_remove, view_update, view_layout, view_group, clean)"},
			"query":              {Type: "string", Description: "Filter query (for render)"},
			"page":               {Type: "number", Description: "Page number (default 1)"},
			"pageSize":           {Type: "number", Description: "Results per page (default 50 for render; also sets page size for view_update)"},
			"name":               {Type: "string", Description: "Database name (for create) or key name (for key_add)"},
			"type":               {Type: "string", Description: "Key type: block/text/number/date/select/mSelect/url/email/phone/mAsset/template/created/updated/checkbox/relation/rollup/lineNumber (for key_add)"},
			"icon":               {Type: "string", Description: "Key icon (for key_add, optional)"},
			"prev":               {Type: "string", Description: "Previous key ID for ordering (for key_add, optional)"},
			"keyID":              {Type: "string", Description: "Key ID (for key_remove, item_update)"},
			"removeRelationDest": {Type: "boolean", Description: "Also remove related data in linked databases (for key_remove, optional)"},
			"blockID":            {Type: "string", Description: "Block ID — for create = block to bind; item_add = row block to bind; view_layout/view_group = bound block owning the target view"},
			"content":            {Type: "string", Description: "Block column text content (for item_add, optional)"},
			"groupID":            {Type: "string", Description: "Group ID for positioning (for item_add, optional)"},
			"previousID":         {Type: "string", Description: "Previous item for item_add, or previous view for view_update. Empty moves the view to the beginning."},
			"detached":           {Type: "boolean", Description: "Create detached row (for item_add, optional)"},
			"ignoreDefaultFill":  {Type: "boolean", Description: "Skip filling default values (for item_add, optional)"},
			"itemID":             {Type: "string", Description: "Item ID (for item_update)"},
			"itemIDs":            {Type: "string", Description: "Comma-separated item IDs (for item_remove)"},
			"value":              {Type: "string", Description: "JSON value for the cell (for item_update)"},
			"redactSecrets": {
				Type:        "boolean",
				Description: "Redact likely credentials/tokens from read responses. Defaults to true.",
			},
		},
		Required: []string{"action"},
	},
	OutputSchema: structuredOutputSchema(),
	EffectScope:  EffectScopeLocal,
	ActionEffects: mergeEffectMaps(
		effectMap(ToolEffects{LocalRead: true}, "preview_retire_checkpoint", "verify_checkpoints", "spatial", "preview_cells", "project", "record", "preview_record"),
		effectMap(ToolEffects{LocalWrite: true}, "retire_checkpoint"),
		effectMap(ToolEffects{LocalRead: true}, "preview_removal"),
		effectMap(ToolEffects{LocalWrite: true}, "recover_checkpoint", "rebuild_checkpoint", "save_spatial_canvas", "apply_cells", "save_project", "save_record_layout", "apply_record", "save_database_action"),
		effectMap(ToolEffects{LocalRead: true}, "report", "describe", "memberships", "search", "get", "render", "history", "snapshot", "keys", "view_list", "unused"),
		effectMap(ToolEffects{LocalWrite: true}, "save_checkpoint", "create", "key_add", "key_remove", "item_add", "item_remove", "item_update", "view_select", "view_add", "view_remove", "view_update", "view_layout", "view_group", "clean"),
	),
	ContextHandler: databaseHandler,
}

func init() {
	props := DatabaseTool.InputSchema.Properties
	action := props["action"]
	action.Enum = append(action.Enum, "preview_retire_checkpoint", "retire_checkpoint", "preview_removal")
	props["operation"] = Property{Type: "string", Enum: []string{"key_remove", "item_remove", "clean"}, Description: "preview_removal: choose the action, supply its target arguments and notebook (omit notebook for shared clean). Repeat those arguments with action set to the operation and the returned plan."}
	props["action"] = action
	props["checkpointID"] = Property{Type: "string", Description: "Saved report checkpoint ID. preview_retire_checkpoint returns remaining aliases, bytes and plan. Repeat notebook, id and checkpointID with plan for retire_checkpoint."}
	register(DatabaseTool)
}

func redactDatabaseDelta(value any) any {
	switch v := value.(type) {
	case map[string]any:
		for key, item := range v {
			v[key] = redactDatabaseDelta(item)
		}
	case string:
		return redactSensitiveText(v)
	case []any:
		for i, item := range v {
			v[i] = redactDatabaseDelta(item)
		}
	}
	return value
}

func redactReport(report *model.DatabaseReport) {
	if report == nil {
		return
	}
	redactCalculation(report.Calculation)
	for i := range report.Checkpoints {
		report.Checkpoints[i].Name = redactSensitiveText(report.Checkpoints[i].Name)
	}
	for i := range report.Cells {
		c := &report.Cells[i]
		c.Row.Value = redactDatabaseDelta(c.Row.Value)
		c.Column.Value = redactDatabaseDelta(c.Column.Value)
	}
	for i := range report.Records {
		rec := &report.Records[i]
		rec.Title = redactSensitiveText(rec.Title)
		rec.Error = redactSensitiveText(rec.Error)
	}
}

func redactLayout(layout *model.RecordLayout) {
	if layout == nil {
		return
	}
	for i := range layout.Sections {
		section := &layout.Sections[i]
		section.Name = redactSensitiveText(section.Name)
		section.Tab = redactSensitiveText(section.Tab)
	}
}

func redactDatabaseLinks(links []model.DatabaseLink) {
	for i := range links {
		link := &links[i]
		link.FromTitle = redactSensitiveText(link.FromTitle)
		link.ToTitle = redactSensitiveText(link.ToTitle)
		link.FieldName = redactSensitiveText(link.FieldName)
		link.BackName = redactSensitiveText(link.BackName)
	}
}

func redactDatabaseAction(a *model.DatabaseAction) {
	if a == nil {
		return
	}
	a.Name = redactSensitiveText(a.Name)
	a.Value = redactDatabaseDelta(a.Value)
	for i := range a.Filters {
		a.Filters[i].Value = redactDatabaseDelta(a.Filters[i].Value)
	}
}

func databaseHandler(ctx context.Context, args map[string]any) (CallToolResult, error) {
	source := invocationSource(ctx)
	action, _ := args["action"].(string)
	if action == "preview_removal" || action == "key_remove" || action == "item_remove" || action == "clean" {
		var q model.DatabaseRemoval
		raw, err := json.Marshal(args)
		if err != nil || json.Unmarshal(raw, &q) != nil {
			return errorResult("invalid removal request"), nil
		}
		apply := action != "preview_removal"
		if apply {
			q.Operation = action
		}
		if apply && q.Plan == "" && action == "item_remove" && q.Notebook == "" && !strings.Contains(q.ItemIDs, ",") {
			return databaseItemRemove(args)
		}
		impact, err := model.ReviewDatabaseRemoval(q, source, apply)
		if err != nil {
			return errorResult(err.Error()), nil
		}
		return structuredTextResult("database "+action, map[string]any{"action": action, "id": q.ID, "impact": impact, "plan": impact.Plan, "ids": impact.IDs, "count": impact.Rows}), nil
	}
	switch action {
	case "record", "preview_record", "apply_record", "save_record_layout", "save_database_action":
		notebook, _ := args["notebook"].(string)
		id, _ := args["id"].(string)
		req := model.KnowledgeRequest{Notebook: notebook, Object: "database:" + id, Action: action}
		req.ItemID, _ = args["itemID"].(string)
		req.Revision, _ = args["revision"].(string)
		req.DatabaseRevision, _ = args["databaseRevision"].(string)
		req.Plan, _ = args["plan"].(string)
		for key, dest := range map[string]any{"recordLayout": &req.RecordLayout, "batch": &req.Batch, "databaseAction": &req.DatabaseAction} {
			data, err := json.Marshal(args[key])
			if err != nil || json.Unmarshal(data, dest) != nil {
				return errorResult("invalid " + key), nil
			}
		}
		res, err := model.Knowledge(req, source)
		if err != nil {
			return errorResult(err.Error()), nil
		}
		out := map[string]any{"action": action, "id": id, "revision": res.Revision}
		if res.Database != nil {
			if len(res.Database.Actions) > 0 {
				redactDatabaseAction(&res.Database.Actions[0])
				out["databaseAction"] = res.Database.Actions[0]
			}
			redactLayout(res.Database.RecordLayout)
			out["recordLayout"] = res.Database.RecordLayout
		}
		if p := res.Record; p != nil {
			p.Title = redactSensitiveText(p.Title)
			for i := range p.Buttons {
				p.Buttons[i].Name = redactSensitiveText(p.Buttons[i].Name)
			}
			redactLayout(&p.Layout)
			redactDatabaseLinks(p.Links)
			for key, cell := range p.Cells {
				cell.Value = redactDatabaseDelta(cell.Value)
				cell.Error = redactSensitiveText(cell.Error)
				p.Cells[key] = cell
			}
			out["record"] = p
		}
		if res.Batch != nil {
			for i := range res.Batch.Changes {
				d := &res.Batch.Changes[i]
				d.Before, d.After = redactDatabaseDelta(d.Before), redactDatabaseDelta(d.After)
			}
			out["batch"] = res.Batch
		}
		return structuredTextResult("database "+action, out), nil
	case "spatial", "save_spatial_canvas":
		box, _ := args["notebook"].(string)
		id, _ := args["id"].(string)
		plan, _ := args["plan"].(string)
		var q model.SpatialRequest
		raw, err := json.Marshal(args["spatial"])
		if err != nil || json.Unmarshal(raw, &q) != nil {
			return errorResult("invalid spatial request"), nil
		}
		op := action
		if op == "spatial" {
			op = "database_spatial"
		}
		res, err := model.Knowledge(model.KnowledgeRequest{Action: op, Notebook: box, Object: "database:" + id, Spatial: &q, Plan: plan}, source)
		if err != nil {
			return errorResult(err.Error()), nil
		}
		view := res.Spatial
		view.Name = redactSensitiveText(view.Name)
		for i := range view.Nodes {
			view.Nodes[i].Title = redactSensitiveText(view.Nodes[i].Title)
		}
		redactDatabaseLinks(view.Links)
		return structuredTextResult("database "+action, map[string]any{"id": id, "action": action, "spatial": view}), nil
	case "project", "save_project":
		notebook, _ := args["notebook"].(string)
		id, _ := args["id"].(string)
		var project *model.ProjectRequest
		data, err := json.Marshal(args["project"])
		if err != nil || json.Unmarshal(data, &project) != nil {
			return errorResult("invalid project"), nil
		}
		revision, _ := args["revision"].(string)
		op := "database_project"
		if action == "save_project" {
			op = action
		}
		res, err := model.Knowledge(model.KnowledgeRequest{Action: op, Notebook: notebook, Object: "database:" + id, Project: project, Revision: revision}, source)
		if err != nil {
			return errorResult(err.Error()), nil
		}
		if action == "save_project" {
			return structuredTextResult("project saved", map[string]any{"id": id, "action": action, "revision": res.Revision, "project": res.Database.Project}), nil
		}
		for i := range res.Project.Checkpoints {
			res.Project.Checkpoints[i].Name = redactSensitiveText(res.Project.Checkpoints[i].Name)
		}
		for _, task := range res.Project.Tasks {
			task.Title = redactSensitiveText(task.Title)
			task.Owner = redactSensitiveText(task.Owner)
		}
		for _, load := range res.Project.Workload {
			load.Owner = redactSensitiveText(load.Owner)
		}
		return structuredTextResult("database project", map[string]any{"action": action, "id": id, "project": res.Project, "revision": res.Revision}), nil
	case "preview_retire_checkpoint", "retire_checkpoint":
		box, _ := args["notebook"].(string)
		id, _ := args["id"].(string)
		label, _ := args["checkpointID"].(string)
		plan, _ := args["plan"].(string)
		res, err := model.Knowledge(model.KnowledgeRequest{Action: action, Notebook: box, Object: "database:" + id, CheckpointID: label, Plan: plan}, source)
		if err != nil {
			return errorResult(err.Error()), nil
		}
		return structuredTextResult("checkpoint retention", map[string]any{"action": action, "id": id, "retention": res.Retention}), nil
	case "save_checkpoint", "verify_checkpoints", "recover_checkpoint", "rebuild_checkpoint":
		notebook, _ := args["notebook"].(string)
		id, _ := args["id"].(string)
		name, _ := args["checkpointName"].(string)
		revision, _ := args["databaseRevision"].(string)
		plan, _ := args["plan"].(string)
		op := map[string]string{"save_checkpoint": "save_database_checkpoint", "verify_checkpoints": "verify_database_checkpoints", "recover_checkpoint": "recover_database_checkpoint", "rebuild_checkpoint": "rebuild_database_checkpoint"}[action]
		capture, _ := args["historyCapture"].(string)
		res, err := model.Knowledge(model.KnowledgeRequest{Action: op, Notebook: notebook, Object: "database:" + id, CheckpointName: name, DatabaseRevision: revision, Plan: plan, HistoryCapture: capture}, source)
		if err != nil {
			return errorResult(err.Error()), nil
		}
		if res.CheckpointAudit != nil {
			return structuredTextResult("database checkpoint verification", map[string]any{"action": action, "id": id, "checkpointAudit": res.CheckpointAudit}), nil
		}
		res.Checkpoint.Name = redactSensitiveText(res.Checkpoint.Name)
		return structuredTextResult("database checkpoint", map[string]any{"action": action, "id": id, "checkpoint": res.Checkpoint}), nil
	case "report":
		notebook, _ := args["notebook"].(string)
		id, _ := args["id"].(string)
		var report model.ReportRequest
		data, err := json.Marshal(args["report"])
		if err != nil || json.Unmarshal(data, &report) != nil {
			return errorResult("invalid report"), nil
		}
		res, err := model.Knowledge(model.KnowledgeRequest{Action: "database_report", Notebook: notebook, Object: "database:" + id, Report: &report}, source)
		if err != nil {
			return errorResult(err.Error()), nil
		}
		redactReport(res.Report)
		return structuredTextResult("database report", map[string]any{"action": action, "id": id, "report": res.Report}), nil
	case "preview_cells", "apply_cells":
		notebook, _ := args["notebook"].(string)
		id, _ := args["id"].(string)
		data, err := json.Marshal(args["batch"])
		var batch model.DatabaseBatch
		if err != nil || json.Unmarshal(data, &batch) != nil {
			return errorResult("invalid database batch"), nil
		}
		res, err := model.Knowledge(model.KnowledgeRequest{Action: action, Notebook: notebook, Object: "database:" + strings.TrimPrefix(id, "database:"), Batch: &batch}, source)
		if err != nil {
			return errorResult(err.Error()), nil
		}
		if t := res.Batch.Transfer; t != nil {
			if redactSensitiveText(t.Data) != t.Data {
				return errorResult("export contains sensitive text; review locally"), nil
			}
			for i, h := range t.Headers {
				t.Headers[i] = redactSensitiveText(h)
			}
		}
		for i := range res.Batch.Samples {
			sample := &res.Batch.Samples[i]
			sample.Value = redactDatabaseDelta(sample.Value)
		}
		for i := range res.Batch.Changes {
			d := &res.Batch.Changes[i]
			d.Before = redactDatabaseDelta(d.Before)
			d.After = redactDatabaseDelta(d.After)
		}
		return structuredTextResult(fmt.Sprintf("%s: %d cells", action, len(res.Batch.Changes)), map[string]any{"action": action, "id": id, "batch": res.Batch}), nil
	case "describe", "memberships":
		notebook, _ := args["notebook"].(string)
		req := model.KnowledgeRequest{Action: "describe_database", Notebook: notebook}
		req.IncludeItems, _ = args["includeItems"].(bool)
		req.IncludeLinks, _ = args["includeLinks"].(bool)
		req.IncludeIncoming, _ = args["includeIncoming"].(bool)
		if action == "memberships" {
			req.Action = action
			req.Object, _ = args["blockID"].(string)
			if req.Object == "" {
				return errorResult("blockID required"), nil
			}
		} else if id, _ := args["id"].(string); id != "" {
			req.Object = "database:" + strings.TrimPrefix(id, "database:")
		}
		res, err := model.Knowledge(req, source)
		if err != nil {
			return errorResult(err.Error()), nil
		}
		for i := range res.Objects {
			res.Objects[i].Title = redactSensitiveText(res.Objects[i].Title)
		}
		if db := res.Database; db != nil {
			db.Name = redactSensitiveText(db.Name)
			redactDatabaseLinks(db.Links)
			redactLayout(db.RecordLayout)
			for i := range db.Actions {
				redactDatabaseAction(&db.Actions[i])
			}
			if db.Incoming != nil {
				for i := range db.Incoming.References {
					ref := &db.Incoming.References[i]
					ref.SourceName = redactSensitiveText(ref.SourceName)
					ref.OwnerName = redactSensitiveText(ref.OwnerName)
				}
			}
			for i := range db.Items {
				db.Items[i].Title = redactSensitiveText(db.Items[i].Title)
			}
			for i := range db.Views {
				db.Views[i].Name = redactSensitiveText(db.Views[i].Name)
				for _, rules := range []any{&db.Views[i].ConditionalColors, &db.Views[i].Filters, &db.Views[i].Sorts} {
					data, err := json.Marshal(rules)
					var values []any
					if err != nil || json.Unmarshal(data, &values) != nil {
						return errorResult("invalid view rules"), nil
					}
					data, err = json.Marshal(redactDatabaseDelta(values))
					if err != nil || json.Unmarshal(data, rules) != nil {
						return errorResult("invalid view rules"), nil
					}
				}
			}
			for _, field := range db.Fields {
				field.Name = redactSensitiveText(field.Name)
				field.Desc = redactSensitiveText(field.Desc)
				field.Template = redactSensitiveText(field.Template)
				field.Formula = redactSensitiveText(field.Formula)
				field.Icon = redactSensitiveText(field.Icon)
				for _, option := range field.Options {
					if option != nil {
						option.Name = redactSensitiveText(option.Name)
						option.Desc = redactSensitiveText(option.Desc)
					}
				}
			}
		}
		return structuredTextResult("database "+action, map[string]any{"action": action, "notebook": notebook, "database": res.Database, "objects": res.Objects, "total": res.Total, "revision": res.Revision}), nil
	case "create":
		return databaseCreate(args, source)
	case "search":
		return databaseSearch(args, source)
	case "get":
		return databaseGet(args)
	case "render", "history", "snapshot":
		return databaseRender(args)
	case "keys":
		return databaseKeys(args)
	case "key_add":
		return databaseKeyAdd(args)
	case "item_add":
		return databaseItemAdd(args)
	case "item_update":
		return databaseItemUpdate(args)
	case "view_list":
		return databaseViewList(args)
	case "view_select":
		id, _ := args["id"].(string)
		blockID, _ := args["blockID"].(string)
		viewID, _ := args["viewID"].(string)
		if err := model.SetDatabaseBlockView(blockID, id, viewID); err != nil {
			return errorResult(err.Error()), nil
		}
		return structuredTextResult("placement view selected", map[string]any{"action": action, "id": id, "blockID": blockID, "viewID": viewID}), nil
	case "view_add":
		return databaseViewAdd(args)
	case "view_remove":
		return databaseViewRemove(args)
	case "view_update":
		return databaseViewUpdate(args)
	case "view_layout":
		return databaseViewLayout(args)
	case "view_group":
		return databaseViewGroup(args)
	case "unused":
		return databaseUnused(args)
	}
	return CallToolResult{
		Content: []ContentItem{{Type: "text", Text: "unknown database action; see the database tool action list"}},
		IsError: true,
	}, nil
}

func databaseViewList(args map[string]any) (CallToolResult, error) {
	attrView, result, done := parseAttrViewArg(args)
	if done {
		return result, nil
	}

	var sb strings.Builder
	sb.WriteString(fmt.Sprintf("Views on '%s' (av: %s, current: %s):\n\n", attrView.Name, attrView.ID, attrView.ViewID))
	items := make([]map[string]any, 0, len(attrView.Views))
	for _, v := range attrView.Views {
		item := map[string]any{
			"id":        v.ID,
			"name":      v.Name,
			"layout":    string(v.Layout()),
			"pageSize":  v.PageSize,
			"itemCount": len(v.ItemIDs),
		}
		if v.HideAttrViewName {
			item["hideAttrViewName"] = true
		}
		if v.Icon != "" {
			item["icon"] = v.Icon
		}
		if v.Desc != "" {
			item["desc"] = v.Desc
		}
		if v.Group != nil {
			item["group"] = map[string]any{
				"field":     v.Group.Field,
				"method":    int(v.Group.Method),
				"order":     int(v.Group.Order),
				"hideEmpty": v.Group.HideEmpty,
			}
		}
		sb.WriteString(fmt.Sprintf("- %s [%s] (viewID: %s, items: %d)\n", v.Name, v.Layout(), v.ID, len(v.ItemIDs)))
		items = append(items, item)
	}
	return structuredTextResult(sb.String(), map[string]any{
		"action":        "view_list",
		"id":            attrView.ID,
		"name":          attrView.Name,
		"currentViewID": attrView.ViewID,
		"count":         len(items),
		"items":         items,
	}), nil
}

func databaseViewAdd(args map[string]any) (CallToolResult, error) {
	attrView, result, done := parseAttrViewArg(args)
	if done {
		return result, nil
	}

	layout, _ := args["layout"].(string)
	var view *av.View
	var err error
	if source, ok := args["copyViewID"]; ok {
		id, _ := source.(string)
		if id == "" || layout != "" {
			return errorResult("supply copyViewID without layout"), nil
		}
		view, err = model.DuplicateDatabaseView(attrView, id, ast.NewNodeID())
	} else {
		view, err = model.AppendDatabaseView(attrView, ast.NewNodeID(), av.LayoutType(layout))
	}
	if err != nil {
		return errorResult(err.Error()), nil
	}
	if name, _ := args["name"].(string); strings.TrimSpace(name) != "" {
		view.Name = strings.TrimSpace(name)
	}

	if attrView.ViewID == "" {
		attrView.ViewID = view.ID
	}
	if err := av.SaveAttributeView(attrView); err != nil {
		return CallToolResult{Content: []ContentItem{{Type: "text", Text: "save database failed: " + err.Error()}}, IsError: true}, nil
	}
	model.ReloadAttrView(attrView.ID)

	return structuredTextResult(fmt.Sprintf("view added: %s [%s] (viewID: %s)", view.Name, view.Layout(), view.ID), map[string]any{
		"action": "view_add",
		"id":     attrView.ID,
		"viewID": view.ID,
		"name":   view.Name,
		"layout": string(view.Layout()),
	}), nil
}

func databaseViewRemove(args map[string]any) (CallToolResult, error) {
	attrView, result, done := parseAttrViewArg(args)
	if done {
		return result, nil
	}
	viewID, _ := args["viewID"].(string)
	if viewID == "" {
		return CallToolResult{Content: []ContentItem{{Type: "text", Text: "viewID is required"}}, IsError: true}, nil
	}
	if len(attrView.Views) <= 1 {
		return CallToolResult{Content: []ContentItem{{Type: "text", Text: "cannot remove the only view"}}, IsError: true}, nil
	}

	index := -1
	for i, v := range attrView.Views {
		if v.ID == viewID {
			index = i
			break
		}
	}
	if index < 0 {
		return CallToolResult{Content: []ContentItem{{Type: "text", Text: "view not found: " + viewID}}, IsError: true}, nil
	}
	attrView.Views = append(attrView.Views[:index], attrView.Views[index+1:]...)
	if attrView.ViewID == viewID {
		attrView.ViewID = attrView.Views[0].ID
	}
	if err := av.SaveAttributeView(attrView); err != nil {
		return CallToolResult{Content: []ContentItem{{Type: "text", Text: "save database failed: " + err.Error()}}, IsError: true}, nil
	}
	model.ReloadAttrView(attrView.ID)

	return structuredTextResult("view removed: "+viewID, map[string]any{
		"action":        "view_remove",
		"id":            attrView.ID,
		"viewID":        viewID,
		"currentViewID": attrView.ViewID,
	}), nil
}

func databaseViewUpdate(args map[string]any) (CallToolResult, error) {
	attrView, result, done := parseAttrViewArg(args)
	if done {
		return result, nil
	}
	viewID, _ := args["viewID"].(string)
	if viewID == "" {
		return CallToolResult{Content: []ContentItem{{Type: "text", Text: "viewID is required"}}, IsError: true}, nil
	}
	view := attrView.GetView(viewID)
	if view == nil {
		return CallToolResult{Content: []ContentItem{{Type: "text", Text: "view not found: " + viewID}}, IsError: true}, nil
	}

	changed := map[string]any{}
	if previous, ok := args["previousID"]; ok {
		prev, valid := previous.(string)
		if !valid {
			return errorResult("expected a previous view ID"), nil
		}
		if err := model.MoveDatabaseView(attrView, viewID, prev); err != nil {
			return errorResult(err.Error()), nil
		}
		changed["previousID"] = prev
	}
	if name, exists := args["name"]; exists {
		if s, ok := name.(string); ok && strings.TrimSpace(s) != "" {
			view.Name = strings.TrimSpace(s)
			changed["name"] = view.Name
		}
	}
	if desc, exists := args["desc"]; exists {
		if s, ok := desc.(string); ok {
			view.Desc = s
			changed["desc"] = view.Desc
		}
	}
	if icon, exists := args["icon"]; exists {
		if s, ok := icon.(string); ok {
			view.Icon = s
			changed["icon"] = view.Icon
		}
	}
	if hideName, exists := args["hideName"]; exists {
		if b, ok := hideName.(bool); ok {
			view.HideAttrViewName = b
			changed["hideAttrViewName"] = b
		}
	}
	if pageSize := intArg(args, "pageSize", 0); pageSize > 0 {
		view.PageSize = pageSize
		changed["pageSize"] = pageSize
	}
	if len(changed) == 0 {
		return CallToolResult{Content: []ContentItem{{Type: "text", Text: "nothing to update; pass name, desc, icon, hideName, or pageSize"}}, IsError: true}, nil
	}

	if err := av.SaveAttributeView(attrView); err != nil {
		return CallToolResult{Content: []ContentItem{{Type: "text", Text: "save database failed: " + err.Error()}}, IsError: true}, nil
	}
	model.ReloadAttrView(attrView.ID)

	changed["action"] = "view_update"
	changed["id"] = attrView.ID
	changed["viewID"] = viewID
	return structuredTextResult("view updated: "+viewID, changed), nil
}

func databaseViewLayout(args map[string]any) (CallToolResult, error) {
	id, _ := args["id"].(string)
	if id == "" {
		return CallToolResult{Content: []ContentItem{{Type: "text", Text: "id is required"}}, IsError: true}, nil
	}
	layout, _ := args["layout"].(string)
	if layout == "" {
		return CallToolResult{Content: []ContentItem{{Type: "text", Text: "layout is required"}}, IsError: true}, nil
	}
	blockID, _ := args["blockID"].(string)

	if err := model.ChangeAttrViewLayout(blockID, id, av.LayoutType(layout)); err != nil {
		return CallToolResult{Content: []ContentItem{{Type: "text", Text: "change layout failed: " + err.Error()}}, IsError: true}, nil
	}
	return structuredTextResult(fmt.Sprintf("layout changed to %s", layout), map[string]any{
		"action":  "view_layout",
		"id":      id,
		"blockID": blockID,
		"layout":  layout,
	}), nil
}

func databaseViewGroup(args map[string]any) (CallToolResult, error) {
	id, _ := args["id"].(string)
	if id == "" {
		return CallToolResult{Content: []ContentItem{{Type: "text", Text: "id is required"}}, IsError: true}, nil
	}
	blockID, _ := args["blockID"].(string)
	keyID, _ := args["keyID"].(string)
	hideEmpty, _ := args["hideEmpty"].(bool)
	order, _ := args["order"].(string)

	group := &av.ViewGroup{
		Field:     keyID,
		Method:    av.GroupMethodValue,
		Order:     av.GroupOrderAsc,
		HideEmpty: hideEmpty,
	}
	if order == "desc" {
		group.Order = av.GroupOrderDesc
	}
	if keyID == "" {
		group = &av.ViewGroup{}
	}

	if err := model.SetAttributeViewGroup(id, blockID, group); err != nil {
		return CallToolResult{Content: []ContentItem{{Type: "text", Text: "set group failed: " + err.Error()}}, IsError: true}, nil
	}
	message := fmt.Sprintf("group set on key %s", keyID)
	if keyID == "" {
		message = "grouping cleared"
	}
	return structuredTextResult(message, map[string]any{
		"action":    "view_group",
		"id":        id,
		"blockID":   blockID,
		"keyID":     keyID,
		"order":     group.Order,
		"hideEmpty": group.HideEmpty,
	}), nil
}

func parseAttrViewArg(args map[string]any) (attrView *av.AttributeView, result CallToolResult, done bool) {
	id, _ := args["id"].(string)
	if id == "" {
		return nil, CallToolResult{Content: []ContentItem{{Type: "text", Text: "id is required"}}, IsError: true}, true
	}
	attrView, err := av.ParseAttributeView(id)
	if err != nil {
		return nil, CallToolResult{Content: []ContentItem{{Type: "text", Text: "parse database failed: " + err.Error()}}, IsError: true}, true
	}
	return attrView, CallToolResult{}, false
}

func databaseCreate(args map[string]any, source string) (CallToolResult, error) {
	name, _ := args["name"].(string)
	name = strings.TrimSpace(name)
	if name == "" {
		return CallToolResult{Content: []ContentItem{{Type: "text", Text: "name is required"}}, IsError: true}, nil
	}

	id, _ := args["id"].(string)
	id = strings.TrimSpace(id)
	if id == "" {
		id = ast.NewNodeID()
	} else if !ast.IsNodeIDPattern(id) {
		return CallToolResult{Content: []ContentItem{{Type: "text", Text: "id must be a valid Scribli block/database ID"}}, IsError: true}, nil
	}
	blockID, _ := args["blockID"].(string)
	blockID = strings.TrimSpace(blockID)
	if raw, scoped := args["notebook"]; scoped {
		box, _ := raw.(string)
		res, err := model.Knowledge(model.KnowledgeRequest{Notebook: box, Action: "create_database", Object: "database:" + id, DatabaseName: name, DatabaseBlock: blockID}, source)
		if err != nil {
			return errorResult(err.Error()), nil
		}
		return structuredTextResult("database created: "+id, map[string]any{"action": "create", "notebook": box, "id": id, "name": redactSensitiveText(name), "viewID": res.Database.CurrentView, "blockID": blockID}), nil
	}
	if av.IsAttributeViewExist(id) {
		return CallToolResult{Content: []ContentItem{{Type: "text", Text: "database already exists: " + id}}, IsError: true}, nil
	}

	attrView := av.NewAttributeView(id)
	attrView.Name = name
	if err := av.SaveAttributeView(attrView); err != nil {
		return CallToolResult{Content: []ContentItem{{Type: "text", Text: "create database failed: " + err.Error()}}, IsError: true}, nil
	}

	if blockID != "" {
		av.UpsertBlockRel(id, blockID)
	}
	model.ReloadAttrView(id)

	message := fmt.Sprintf("database created: %s (%s)", id, name)
	return structuredTextResult(message, map[string]any{
		"action":  "create",
		"id":      id,
		"name":    name,
		"viewID":  attrView.ViewID,
		"blockID": blockID,
	}), nil
}

func databaseSearch(args map[string]any, source string) (CallToolResult, error) {
	keyword, _ := args["keyword"].(string)
	if keyword == "" {
		return CallToolResult{Content: []ContentItem{{Type: "text", Text: "keyword is required"}}, IsError: true}, nil
	}

	if raw, scoped := args["notebook"]; scoped {
		box, _ := raw.(string)
		page := max(1, intArg(args, "page", 1))
		res, err := model.Knowledge(model.KnowledgeRequest{Action: "query", Notebook: box, Kind: "database", Search: keyword, Page: page}, source)
		if err != nil {
			return errorResult(err.Error()), nil
		}
		items := []map[string]any{}
		for _, obj := range res.Objects {
			items = append(items, map[string]any{"id": obj.NativeID, "name": redactSensitiveText(obj.Title), "anchors": obj.Anchors, "unavailable": obj.Unavailable, "unused": false})
		}
		next := 0
		if page*100 < res.Total {
			next = page + 1
		}
		return structuredTextResult("notebook database search", map[string]any{"action": "search", "notebook": box, "items": items, "count": len(items), "total": res.Total, "nextPage": next}), nil
	}
	results := model.SearchAttributeView(keyword, nil, "", "")
	items := make([]map[string]any, 0, len(results))
	seen := map[string]bool{}
	for _, r := range results {
		items = append(items, map[string]any{"id": r.AvID, "name": r.AvName, "hPath": r.HPath, "unused": false})
		seen[r.AvID] = true
	}
	for _, item := range databaseUnusedSearchMatches(keyword, seen) {
		items = append(items, item)
	}
	if len(items) == 0 {
		return structuredTextResult("no attribute views found", map[string]any{
			"action":  "search",
			"keyword": keyword,
			"count":   0,
			"items":   []map[string]any{},
		}), nil
	}

	var sb strings.Builder
	sb.WriteString(fmt.Sprintf("Attribute views matching '%s' (%d):\n\n", keyword, len(items)))
	for _, item := range items {
		extra := ""
		if unused, _ := item["unused"].(bool); unused {
			extra = " [unused]"
		}
		sb.WriteString(fmt.Sprintf("- %s (id: %s, hPath: %s)%s\n", item["name"], item["id"], item["hPath"], extra))
	}
	return structuredTextResult(sb.String(), map[string]any{
		"action":  "search",
		"keyword": keyword,
		"count":   len(items),
		"items":   items,
	}), nil
}

func databaseGet(args map[string]any) (CallToolResult, error) {
	id, _ := args["id"].(string)
	if id == "" {
		return CallToolResult{Content: []ContentItem{{Type: "text", Text: "id is required"}}, IsError: true}, nil
	}

	attrView := model.GetAttributeView(id)
	if attrView == nil {
		return CallToolResult{Content: []ContentItem{{Type: "text", Text: "attribute view not found: " + id}}, IsError: true}, nil
	}

	var sb strings.Builder
	sb.WriteString(fmt.Sprintf("Attribute View: %s\n\n", id))
	sb.WriteString(fmt.Sprintf("Name: %s\n", attrView.Name))
	sb.WriteString(fmt.Sprintf("Keys (%d):\n", len(attrView.KeyValues)))
	for _, kv := range attrView.KeyValues {
		sb.WriteString(fmt.Sprintf("- %s (%s): %s\n", kv.Key.Name, kv.Key.Type, kv.Key.Icon))
	}
	sb.WriteString(fmt.Sprintf("\nViews (%d):\n", len(attrView.Views)))
	for _, v := range attrView.Views {
		sb.WriteString(fmt.Sprintf("- %s (%s, pageSize: %d)\n", v.Name, v.Layout(), v.PageSize))
	}
	return structuredTextResult(sb.String(), map[string]any{
		"action": "get",
		"id":     id,
		"name":   attrView.Name,
		"keys":   databaseKeySummaries(attrView),
		"views":  databaseViewSummaries(attrView),
	}), nil
}

func databaseRender(args map[string]any) (CallToolResult, error) {
	id, _ := args["id"].(string)
	if id == "" {
		return CallToolResult{Content: []ContentItem{{Type: "text", Text: "id is required"}}, IsError: true}, nil
	}
	viewID, _ := args["viewID"].(string)
	query, _ := args["query"].(string)
	page := 1
	if v, ok := args["page"].(float64); ok {
		page = int(v)
	}
	pageSize := 50
	if v, ok := args["pageSize"].(float64); ok {
		pageSize = int(v)
	}

	if page < 1 || pageSize < 1 || pageSize > 10000 {
		return errorResult("invalid page or page size"), nil
	}
	action, _ := args["action"].(string)
	var viewable av.Viewable
	var db *av.AttributeView
	var err error
	switch action {
	case "history":
		created, _ := args["created"].(string)
		if created == "" {
			return errorResult("created is required"), nil
		}
		viewable, db, err = model.RenderHistoryAttributeView("", id, viewID, query, page, pageSize, nil, created)
	case "snapshot":
		snapshot, _ := args["snapshot"].(string)
		if snapshot == "" {
			return errorResult("snapshot is required"), nil
		}
		if viewID != "" || query != "" || args["page"] != nil || args["pageSize"] != nil {
			return errorResult("snapshot returns the saved default view without paging options"), nil
		}
		pageSize = -1
		viewable, db, err = model.RenderRepoSnapshotAttributeView(snapshot, id)
	default:
		if blockID, _ := args["blockID"].(string); blockID != "" {
			viewable, db, err = model.PreviewDatabasePlacement(blockID, id, viewID, query, page, pageSize)
		} else {
			viewable, db, err = model.PreviewDatabase(id, viewID, query, page, pageSize)
		}
	}
	if err != nil {
		return CallToolResult{Content: []ContentItem{{Type: "text", Text: "render failed: " + err.Error()}}, IsError: true}, nil
	}

	var sb strings.Builder
	sb.WriteString(fmt.Sprintf("Attribute View Render (page %d):\n\n", page))
	rows := databaseRenderedRows(args, viewable)
	for _, row := range rows {
		var values []string
		for _, cell := range row["cells"].([]map[string]any) {
			values = append(values, cell["value"].(string))
		}
		sb.WriteString(strings.Join(values, " | ") + "\n")
	}
	if viewable != nil {
		viewID = viewable.GetID()
	}
	out := map[string]any{
		"action": action,
		"spec":   db.Spec, "layout": av.RenderedLayout(viewable),
		"id":       id,
		"viewID":   viewID,
		"query":    maybeRedactSensitiveText(args, query),
		"page":     page,
		"pageSize": pageSize,
		"rows":     rows,
	}
	if table, ok := viewable.(*av.Table); ok && table.Projection != nil {
		out["projection"] = table.Projection
	}
	if table, ok := viewable.(*av.Table); ok && table.GetType() == av.LayoutTypeCalendar {
		var eligible []string
		for _, col := range table.Columns {
			if col != nil && col.BaseInstanceField != nil && av.CalendarDateType(col.Type) {
				eligible = append(eligible, col.ID)
			}
		}
		if table.Calendar != nil {
			out["dateKey"] = table.Calendar.DateKeyID
		}
		out["effectiveDateKey"] = table.Calendar.EffectiveDateKey(eligible)
	}
	return structuredTextResult(sb.String(), out), nil
}

func databaseKeys(args map[string]any) (CallToolResult, error) {
	id, _ := args["id"].(string)
	if id == "" {
		return CallToolResult{Content: []ContentItem{{Type: "text", Text: "id is required"}}, IsError: true}, nil
	}
	attrView := model.GetAttributeView(id)
	if attrView == nil {
		return CallToolResult{Content: []ContentItem{{Type: "text", Text: "attribute view not found: " + id}}, IsError: true}, nil
	}
	var sb strings.Builder
	sb.WriteString(fmt.Sprintf("Keys for %s (%s):\n\n", id, attrView.Name))
	for _, kv := range attrView.KeyValues {
		sb.WriteString(fmt.Sprintf("- %s (%s) [%s]\n", kv.Key.ID, kv.Key.Name, kv.Key.Type))
	}
	return structuredTextResult(sb.String(), map[string]any{
		"action": "keys",
		"id":     id,
		"name":   attrView.Name,
		"keys":   databaseKeySummaries(attrView),
	}), nil
}

func databaseKeyAdd(args map[string]any) (CallToolResult, error) {
	id, _ := args["id"].(string)
	name, _ := args["name"].(string)
	keyType, _ := args["type"].(string)
	if id == "" || name == "" || keyType == "" {
		return CallToolResult{Content: []ContentItem{{Type: "text", Text: "id, name and type are required"}}, IsError: true}, nil
	}
	icon, _ := args["icon"].(string)
	prev, _ := args["prev"].(string)
	keyID := ast.NewNodeID()
	if err := model.AddAttributeViewKey(id, keyID, name, keyType, icon, prev); err != nil {
		return CallToolResult{Content: []ContentItem{{Type: "text", Text: "add key failed: " + err.Error()}}, IsError: true}, nil
	}
	model.ReloadAttrView(id)
	return structuredTextResult(fmt.Sprintf("key added: %s (%s)", keyID, name), map[string]any{
		"action": "key_add",
		"id":     id,
		"keyID":  keyID,
		"name":   name,
		"type":   keyType,
	}), nil
}

func databaseItemAdd(args map[string]any) (CallToolResult, error) {
	id, _ := args["id"].(string)
	if id == "" {
		return CallToolResult{Content: []ContentItem{{Type: "text", Text: "id is required"}}, IsError: true}, nil
	}
	isDetached := false
	if v, ok := args["detached"].(bool); ok {
		isDetached = v
	}
	blockID, _ := args["blockID"].(string)
	if !isDetached && blockID == "" {
		return CallToolResult{Content: []ContentItem{{Type: "text", Text: "blockID is required for non-detached rows"}}, IsError: true}, nil
	}
	content, _ := args["content"].(string)
	viewID, _ := args["viewID"].(string)
	groupID, _ := args["groupID"].(string)
	previousID, _ := args["previousID"].(string)
	ignoreFill := false
	if v, ok := args["ignoreDefaultFill"].(bool); ok {
		ignoreFill = v
	}
	if !isDetached && !ast.IsNodeIDPattern(blockID) {
		return errorResult("invalid bound block ID"), nil
	}
	src := map[string]any{"isDetached": isDetached, "itemID": ast.NewNodeID()}
	if blockID != "" {
		src["id"] = blockID
	}
	if content != "" {
		src["content"] = content
	}
	srcs := []map[string]any{src}
	if err := model.AddAttributeViewBlock(nil, srcs, id, blockID, viewID, groupID, previousID, ignoreFill); err != nil {
		return CallToolResult{Content: []ContentItem{{Type: "text", Text: "add item failed: " + err.Error()}}, IsError: true}, nil
	}
	model.ReloadAttrView(id)
	return structuredTextResult("item added", map[string]any{
		"itemID":   src["itemID"],
		"action":   "item_add",
		"id":       id,
		"blockID":  blockID,
		"detached": isDetached,
		"viewID":   viewID,
		"groupID":  groupID,
	}), nil
}

func databaseItemRemove(args map[string]any) (CallToolResult, error) {
	id, _ := args["id"].(string)
	itemIDsStr, _ := args["itemIDs"].(string)
	if id == "" || itemIDsStr == "" {
		return CallToolResult{Content: []ContentItem{{Type: "text", Text: "id and itemIDs are required"}}, IsError: true}, nil
	}
	itemIDs := strings.Split(itemIDsStr, ",")
	for i := range itemIDs {
		itemIDs[i] = strings.TrimSpace(itemIDs[i])
	}
	if err := model.RemoveAttributeViewBlock(itemIDs, id); err != nil {
		return CallToolResult{Content: []ContentItem{{Type: "text", Text: "remove items failed: " + err.Error()}}, IsError: true}, nil
	}
	model.ReloadAttrView(id)
	return structuredTextResult(fmt.Sprintf("%d item(s) removed", len(itemIDs)), map[string]any{
		"action":  "item_remove",
		"id":      id,
		"itemIDs": itemIDs,
		"count":   len(itemIDs),
	}), nil
}

func databaseItemUpdate(args map[string]any) (CallToolResult, error) {
	id, _ := args["id"].(string)
	keyID, _ := args["keyID"].(string)
	itemID, _ := args["itemID"].(string)
	valueStr, _ := args["value"].(string)
	if id == "" || keyID == "" || itemID == "" || valueStr == "" {
		return CallToolResult{Content: []ContentItem{{Type: "text", Text: "id, keyID, itemID and value are required"}}, IsError: true}, nil
	}
	var valueData map[string]any
	if err := json.Unmarshal([]byte(valueStr), &valueData); err != nil {
		return CallToolResult{Content: []ContentItem{{Type: "text", Text: "invalid JSON value: " + err.Error()}}, IsError: true}, nil
	}
	if _, err := model.UpdateAttributeViewCell(nil, id, keyID, itemID, valueData); err != nil {
		return CallToolResult{Content: []ContentItem{{Type: "text", Text: "update cell failed: " + err.Error()}}, IsError: true}, nil
	}
	model.ReloadAttrView(id)
	return structuredTextResult("cell updated", map[string]any{
		"action": "item_update",
		"id":     id,
		"keyID":  keyID,
		"itemID": itemID,
	}), nil
}

func databaseUnused(args map[string]any) (CallToolResult, error) {
	items, err := model.UnusedAttributeViews(true)
	if err != nil {
		return CallToolResult{}, err
	}
	if len(items) == 0 {
		return structuredTextResult("no unused databases found", map[string]any{
			"action": "unused",
			"count":  0,
			"items":  []map[string]any{},
		}), nil
	}
	var sb strings.Builder
	sb.WriteString(fmt.Sprintf("Unused databases (%d):\n\n", len(items)))
	for _, item := range items {
		sb.WriteString(fmt.Sprintf("- %s (%s)\n", item.Item, item.Name))
	}
	structuredItems := make([]map[string]any, 0, len(items))
	for _, item := range items {
		structuredItems = append(structuredItems, map[string]any{"id": item.Item, "name": item.Name})
	}
	return structuredTextResult(sb.String(), map[string]any{
		"action": "unused",
		"count":  len(structuredItems),
		"items":  structuredItems,
	}), nil
}

func databaseKeySummaries(attrView *av.AttributeView) []map[string]any {
	keys := make([]map[string]any, 0, len(attrView.KeyValues))
	for _, kv := range attrView.KeyValues {
		if kv == nil || kv.Key == nil {
			continue
		}
		keys = append(keys, map[string]any{
			"id":   kv.Key.ID,
			"name": kv.Key.Name,
			"type": string(kv.Key.Type),
			"icon": kv.Key.Icon,
		})
	}
	return keys
}

func databaseViewSummaries(attrView *av.AttributeView) []map[string]any {
	views := make([]map[string]any, 0, len(attrView.Views))
	for _, view := range attrView.Views {
		if view == nil {
			continue
		}
		views = append(views, map[string]any{
			"id":         view.ID,
			"name":       view.Name,
			"layoutType": string(view.Layout()),
			"pageSize":   view.PageSize,
		})
	}
	return views
}

func databaseRenderedRows(args map[string]any, viewable av.Viewable) []map[string]any {
	rows := []map[string]any{}
	var visit func(av.Viewable, string)
	visit = func(v av.Viewable, group string) {
		var base *av.BaseInstance
		switch view := v.(type) {
		case *av.Table:
			base = view.BaseInstance
		case *av.Gallery:
			base = view.BaseInstance
		case *av.Kanban:
			base = view.BaseInstance
		default:
			return
		}
		if base != nil && len(base.Groups) > 0 {
			for _, child := range base.Groups {
				if child != nil {
					visit(child, child.GetID())
				}
			}
			return
		}
		collection, ok := v.(av.Collection)
		if !ok {
			return
		}
		fields := collection.GetFields()
		for _, item := range collection.GetItems() {
			values := map[string]*av.Value{}
			for _, value := range item.GetValues() {
				if value != nil {
					values[value.KeyID] = value
				}
			}
			cells := make([]map[string]any, 0, len(fields))
			for _, field := range fields {
				key := field.GetID()
				value := values[key]
				cell := map[string]any{"keyID": key, "valueType": string(field.GetType()), "value": maybeRedactSensitiveText(args, databaseCellDisplay(value)), "typed": databaseTypedValue(args, value)}
				if value != nil && value.Rollup != nil && value.Rollup.Unavailable {
					cell["unavailable"] = true
					cell["typed"] = nil
				}
				// Keep the existing formatted strings for older clients.
				if value != nil && value.Type == av.KeyTypeCreated && value.Created != nil && value.Created.IsNotEmpty {
					cell["timestamp"] = value.Created.Content
				} else if value != nil && value.Type == av.KeyTypeUpdated && value.Updated != nil && value.Updated.IsNotEmpty {
					cell["timestamp"] = value.Updated.Content
				}
				if value != nil && value.Computed {
					cell["computed"] = true
					if value.FormulaEmpty {
						cell["typed"] = nil
						cell["value"] = ""
					}
					if value.FormulaError != "" {
						cell["error"] = value.FormulaError
					}
				}
				cells = append(cells, cell)
			}
			row := map[string]any{"id": item.GetID(), "cells": cells}
			if base != nil && base.ItemColors[item.GetID()] != "" {
				row["color"] = base.ItemColors[item.GetID()]
			}
			if group != "" {
				row["groupID"] = group
			}
			if primary := item.GetBlockValue(); primary != nil {
				row["detached"] = primary.IsDetached
				if !primary.IsDetached && primary.Block != nil {
					row["blockID"] = primary.Block.ID
				}
			}
			rows = append(rows, row)
		}
	}
	visit(viewable, "")
	return rows
}

func databaseTypedValue(args map[string]any, v *av.Value) any {
	if v == nil {
		return nil
	}
	switch v.Type {
	case av.KeyTypeRollup:
		values := []any{}
		if v.Rollup != nil {
			for _, item := range v.Rollup.Contents {
				if item != nil && item.Type != av.KeyTypeRollup {
					values = append(values, databaseTypedValue(args, item))
				}
			}
		}
		return values
	case av.KeyTypeNumber:
		if v.Number != nil && v.Number.IsNotEmpty {
			return v.Number.Content
		}
	case av.KeyTypeCheckbox:
		if v.Checkbox != nil {
			return v.Checkbox.Checked
		}
	case av.KeyTypeDate:
		if v.Date != nil && v.Date.IsNotEmpty {
			ret := map[string]any{"start": v.Date.Content, "dateOnly": v.Date.IsNotTime}
			if v.Date.HasEndDate && v.Date.IsNotEmpty2 {
				ret["end"] = v.Date.Content2
			}
			return ret
		}
	case av.KeyTypeRelation:
		if v.Relation != nil {
			return v.Relation.BlockIDs
		}
	case av.KeyTypeSelect, av.KeyTypeMSelect:
		options := []string{}
		for _, o := range v.MSelect {
			if o != nil {
				options = append(options, maybeRedactSensitiveText(args, o.Content))
			}
		}
		return options
	default:
		return maybeRedactSensitiveText(args, v.String(false))
	}
	return nil
}

func databaseUnusedSearchMatches(keyword string, seen map[string]bool) []map[string]any {
	keyword = strings.ToLower(strings.TrimSpace(keyword))
	if keyword == "" {
		return nil
	}
	matches := []map[string]any{}
	items, err := model.UnusedAttributeViews(true)
	if err != nil {
		return nil
	}
	for _, item := range items {
		if item == nil || seen[item.Item] {
			continue
		}
		haystack := strings.ToLower(item.Item + " " + item.Name)
		if !strings.Contains(haystack, keyword) {
			continue
		}
		seen[item.Item] = true
		matches = append(matches, map[string]any{
			"id":     item.Item,
			"name":   item.Name,
			"hPath":  "",
			"unused": true,
		})
	}
	return matches
}

func databaseCellDisplay(value *av.Value) string {
	if value == nil {
		return ""
	}
	return value.String(true)
}
