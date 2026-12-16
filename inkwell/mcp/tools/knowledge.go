package tools

import (
	"context"
	"encoding/json"

	"github.com/icha-senpai/note/inkwell/model"
)

func editorialNoteSchema() Property {
	return Property{Type: "array", Description: "Private to the manuscript, excluded from publication. Omit to preserve; [] clears. Quote and zero-based Unicode start apply to sections only.", Items: &Property{Type: "object", Required: []string{"title"}, Properties: map[string]Property{
		"id": {Type: "string"}, "title": {Type: "string"}, "text": {Type: "string"}, "category": {Type: "string"}, "priority": {Type: "string", Enum: []string{"normal", "low", "high"}}, "done": {Type: "boolean"}, "quote": {Type: "string"}, "start": {Type: "integer"},
	}}}
}

func init() {
	report := Property{Type: "object", Description: "Database report definition without revision, drill or page", Properties: map[string]Property{
		"row": {Type: "string"}, "column": {Type: "string"}, "measure": {Type: "string"}, "dateField": {Type: "string"}, "period": {Type: "string"}, "from": {Type: "string"}, "through": {Type: "string"}, "capture": {Type: "string"},
	}}
	filter := Property{Type: "object", Required: []string{"field", "op"}, Properties: map[string]Property{
		"field": {Type: "string", Description: "Stable property ID"},
		"op":    {Type: "string", Enum: []string{"eq", "ne", "gt", "gte", "lt", "lte", "contains", "present", "missing", "error", "incoming", "outgoing"}},
		"value": {AnyOf: []Property{{Type: "string"}, {Type: "number"}, {Type: "boolean"}}, Description: "Typed comparison or optional relation endpoint ID"},
	}}
	query := Property{Type: "object", Description: "Structured query, replacing top-level scope. Summary and groups cover all pages.", Properties: map[string]Property{
		"localCollectionID": {Type: "string", Description: "Use a saved collection's overrides for an ad hoc query. Omit when saving a collection."},
		"databaseID":        {Type: "string", Description: "Native database ID to restrict kind record to a single database."},
		"filters":           {Type: "array", Items: &filter}, "matchAny": {Type: "boolean", Description: "OR rather than AND"},
		"document": {Type: "string"}, "kind": {Type: "string"}, "typeID": {Type: "string"}, "search": {Type: "string"},
		"captureState": {Type: "string", Enum: []string{"inbox", "filed", "archived"}, Description: "Optional for kind capture. Search matches title and body."},
		"relation":     {Type: "string", Description: "For kind relationship, filter by relation field ID or use native to query database links."},
		"from":         {Type: "string", Description: "For kind relationship, source object ID"},
		"to":           {Type: "string", Description: "For kind relationship, target object ID"},
		"order":        {Type: "string", Description: "Sort field ID, missing last"}, "descending": {Type: "boolean"},
		"group": {Type: "string", Description: "Group by scalar field ID"}, "measure": {Type: "string", Description: "Numeric field ID for sum, average, minimum and maximum"},
	}}
	register(&Tool{
		Name:        "knowledge",
		Description: "Notebook-scoped properties and directional relationships. Get returns object, fields, effective values, origins, incoming/outgoing links and latest revision. Define reusable fields, set or clear explicit values, link or unlink by field ID. Mutations require revision. Query filters by document, kind, title/ID, field, exact value or outgoing target; 100 per page. History returns newest first. At replays metadata, not old document content.",
		InputSchema: ToolSchema{Type: "object", Required: []string{"action", "notebook"}, Properties: map[string]Property{
			"captureParent":  {Type: "string", Description: "Optional same-notebook parent document ID for preview_capture and file_capture. Omit for root. Review captureDocument.parentPath and repeat the same parent when applying or resuming."},
			"embedPastPins":  {Type: "boolean", Description: "preview_embed: list retained pins for the same document, placement and source with embedMode pinned. Repeat with embedVersion and page to preview the saved content, then apply with revision and plan. Works without a live source."},
			"embedVersions":  {Type: "boolean", Description: "List retained source document versions for an embed, 32 date groups per page."},
			"embedVersion":   {Type: "string", Description: "Pin a retained version by ID. Repeat page with preview_embed and apply_embed; inspect selectedMarkdown before applying. Read embed.pinnedVersion for the saved version ID and creation time in Unix seconds."},
			"includeSources": {Type: "boolean", Description: "Current record queries only. Include separate boundSource properties on each visible record. Use its ID to edit the source explicitly."},
			"action":         {Type: "string", Description: "preview_capture: pass saved inbox object ID. Review captureDocument including resume. file_capture: repeat object with revision and plan to create a plain text document and file the capture, or finish an interrupted filing.", Enum: []string{"preview_capture", "file_capture", "templates", "save_template", "preview_template", "create_from_template", "editor_layout", "save_editor_layout", "embed_sources", "embed", "preview_embed", "apply_embed", "preview_change", "apply_change", "provenance", "dashboard_copies", "preview_dashboard", "save_dashboard", "export_kit", "preview_kit", "apply_kit", "resume_kit", "time_log", "time_change", "dashboard", "tasks", "set_task", "get", "query", "history", "define", "set", "clear", "set_local", "clear_local", "link", "unlink", "schema", "preview_type", "assign", "preview_formula", "collection", "rule", "preview_run", "run", "runs", "workspace", "save_workspace", "home", "health", "capture", "manuscripts", "save_manuscript", "editorial"}},
			"template": {Type: "object", Description: "save_template: full definition and current revision. Omit id to create. templates optionally accepts document to read source Markdown.", Properties: map[string]Property{
				"id": {Type: "string"}, "name": {Type: "string"}, "markdown": {Type: "string", Description: "Ordinary Markdown with optional {{title}} and {{date}}."}, "default": {Type: "boolean"}, "archived": {Type: "boolean"},
			}},
			"templateID":     {Type: "string", Description: "preview_template with templateTitle. For create_from_template repeat both with revision, plan and document set to templateDocument.id."},
			"templateTitle":  {Type: "string", Description: "New document title without a path."},
			"templateParent": {Type: "string", Description: "Optional parent document ID in this notebook. Omit for notebook root. Review templateDocument.parentPath and repeat the parent ID on create_from_template."},
			"editorLayout": {Type: "object", Description: "editor_layout: object is document ID or omit for notebook. save_editor_layout replaces this scope with revision; empty settings inherit and default uses app settings.", Properties: map[string]Property{
				"width":   {Type: "string", Enum: []string{"", "default", "narrow", "standard", "wide"}},
				"font":    {Type: "string", Enum: []string{"", "default", "serif", "sans", "mono"}},
				"spacing": {Type: "string", Enum: []string{"", "default", "compact", "relaxed", "double"}},
			}},
			"embedMode":      {Type: "string", Enum: []string{"live", "pinned"}, Description: "preview_embed: document plus target source block to append, or object placement ID to update. Repeat with plan and revision for apply_embed. Read with embed, document and object."},
			"operation":      {Type: "string", Enum: []string{"set", "clear", "set_local", "clear_local", "link", "unlink", "assign"}, Description: "preview_change: supply normal operation arguments; review impact on the selected object. Repeat with apply_change, revision and plan in this channel."},
			"pageSize":       {Type: "integer", Description: "history and provenance: 1-100 entries, newest first. Pass nextPage as page, revision as at, and repeat pageSize. History without either paging argument returns all events; kind=capture selects capture edits only. Provenance requires field.id and accepts collectionID. Default page size 25."},
			"checkpointName": {Type: "string", Description: "Preview the current layout, filtered reports and document excerpts with preview_dashboard. Repeat name and dashboard controls with the returned plan for save_dashboard (manage)."},
			"verifyCopies":   {Type: "boolean", Description: "dashboard_copies: verify every saved dashboard body against its content ID and widget definitions. Returns verified entries and damagedCopyIDs without recalculating live data."},
			"explain":        {Type: "boolean", Description: "provenance only: return calculation steps for one computed field at the specified revision instead of change history. Omit paging. Inputs are actual reads, including outgoing relation counts."},
			"kit": {Type: "object", Description: "Export definitions only. Preview with ordered destination database IDs and starter or exported JSON. Apply with identical kit and returned revision and plan. Resume only a previously reviewed interrupted install.", Properties: map[string]Property{
				"importHistory":  {Type: "boolean", Description: "preview_kit: list this notebook's database import receipts and saved mappings."},
				"rollbackImport": {Type: "string", Description: "Grouped import document ID. Preview then apply to clear all unchanged group records, keeping schemas."},
				"import": {Type: "object", Description: "Instead of definition: inspect with preview_kit, then preview and apply with newDocument and optional ordered column overrides. XLSX data is base64.", Properties: map[string]Property{
					"profile": {Type: "string"}, "allowDuplicate": {Type: "boolean"},
					"allTables":    {Type: "boolean", Description: "Import all workbook sheets, a SQLite snapshot with foreign keys or a set of named CSV tables with reciprocal relations."},
					"stream":       importStreamProperty,
					"liveFormulas": {Type: "boolean", Description: "XLSX: translate supported consistent same-row numeric formulas verified against every saved result. Check import.formulas before applying."},
					"tables":       {Type: "array", Items: &Property{Type: "object", Required: []string{"name", "data"}, Properties: map[string]Property{"name": {Type: "string"}, "data": {Type: "string"}, "columns": {Type: "array", Description: "Ordered CSV overrides. No title generates numbered titles. Use original headers for joins.", Items: &Property{Type: "object", Required: []string{"name", "type"}, Properties: map[string]Property{"name": {Type: "string"}, "type": {Type: "string", Enum: []string{"title", "skip", "text", "number", "date", "checkbox", "url", "email", "phone", "select", "mSelect"}}}}}}}},
					"relations":    {Type: "array", Items: &Property{Type: "object", Properties: map[string]Property{"from": {Type: "string"}, "to": {Type: "string"}, "columns": {Type: "array", Items: &Property{Type: "string"}}, "keys": {Type: "array", Items: &Property{Type: "string"}}, "multiple": {Type: "boolean"}}}},
					"links":        {Type: "array", Description: "Zero-based source column, existing notebook database ID and optional match field ID (default title)", Items: &Property{Type: "object", Properties: map[string]Property{"column": {Type: "integer"}, "database": {Type: "string"}, "field": {Type: "string"}}}},
					"format":       {Type: "string", Enum: []string{"csv", "tsv", "semicolon", "pipe", "json", "xlsx", "sqlite", "trello"}}, "data": {Type: "string"}, "sheet": {Type: "string"}, "noHeader": {Type: "boolean"}, "inspect": {Type: "boolean"},
					"listSheets":     {Type: "boolean", Description: "With inspect and base64 xlsx or sqlite, list sheets or tables without reading rows."},
					"generateTitles": {Type: "boolean", Description: "Generate numbered titles from newDocument instead of mapping a source column to title."},
					"columns":        {Type: "array", Items: &Property{Type: "object", Properties: map[string]Property{"name": {Type: "string"}, "type": {Type: "string", Enum: []string{"title", "skip", "text", "number", "date", "checkbox", "url", "email", "phone", "select", "mSelect"}}}}},
				}},
				"newDocument": {Type: "string", Description: "Instead of databases, give a new document title to create all destinations. Apply returns kit.document and kit.impact[].database IDs."},
				"parentID":    {Type: "string", Description: "Optional same-notebook parent document ID with newDocument. Omit for notebook root. Review kit.parentPath and repeat parentID when applying."},
				"databases":   {Type: "array", Items: &Property{Type: "string"}}, "starter": {Type: "string", Enum: []string{"projects", "reading"}}, "definition": {Type: "string"},
			}},
			"timeChange": {Type: "object", Required: []string{"operation"}, Description: "time_change with notebook and revision from time_log. Start/log by record:databaseID:itemID. Stop/void by entry id. Totals in milliseconds exclude running and voided entries.", Properties: map[string]Property{
				"operation": {Type: "string", Enum: []string{"start", "stop", "log", "void"}}, "record": {Type: "string"}, "id": {Type: "string"}, "minutes": {Type: "integer"},
			}},
			"dashboard": {Type: "object", Description: "Transient controls for dashboard. Filter peers on same database version using filterWidget ID, cell ID and report revision.", Properties: map[string]Property{
				"copy": {Type: "string", Description: "Use a dashboard_copies ID alone to reopen the saved layout and frozen results."},
				"from": {Type: "string"}, "through": {Type: "string"}, "capture": {Type: "string"}, "filterWidget": {Type: "string"}, "cell": {Type: "string"}, "revision": {Type: "string"},
			}},
			"taskState": {Type: "string", Enum: []string{"open", "done", "custom"}, Description: "tasks: optional state, search, document and page. set_task: open or done, object = task ID, revision = task revision. Writes the source checklist; requires manage."},
			"editorial": {Type: "object", Description: "Use with manuscriptID and latest revision. Accept pins a manuscript-only revision; originals are not modified.", Required: []string{"section", "operation"}, Properties: map[string]Property{
				"section": {Type: "string", Description: "Section ID from draft.sections"}, "operation": {Type: "string", Enum: []string{"comment", "suggest", "reply", "resolve", "reopen", "accept", "reject", "reanchor"}},
				"id": {Type: "string", Description: "Thread ID for all but comment and suggest"}, "hash": {Type: "string", Description: "Current section hash for comment, suggest or reanchor"},
				"start": {Type: "integer", Description: "Zero-based Unicode code point offset in section Markdown"}, "quote": {Type: "string", Description: "Exact passage, empty for insertion"},
				"text": {Type: "string", Description: "Comment, reply or proposed replacement. Empty replacement deletes the passage."},
			}},
			"manuscriptID":    {Type: "string", Description: "For manuscripts: retrieve a draft, assembled Markdown, counts and version history. Omit to list."},
			"includeImages":   {Type: "boolean", Description: "Opt in on manuscripts reads to embed current notebook-referenced JPEG and PNG images in draft.html. Inspect imagesIncluded, imagesOmitted and warnings."},
			"restoreRevision": {Type: "string", Description: "For save_manuscript with manuscriptID instead of manuscript. Reapply a past outline and pinned sections at current revision."},
			"restoreSection":  {Type: "string", Description: "Optional saved section ID for restoreRevision. Restore just this section, including its pin and reviews, keeping the rest of the current outline."},
			"manuscript": {Type: "object", Description: "Full outline. Omit id to create. Section IDs and hashes come from draft. To refresh a changed pin supply its liveHash as hash.", Required: []string{"title", "sections"}, Properties: map[string]Property{
				"id": {Type: "string"}, "title": {Type: "string"}, "goal": {Type: "integer"}, "archived": {Type: "boolean"},
				"editorialNotes": editorialNoteSchema(),
				"emptyFolders":   {Type: "array", Description: "Empty outline folders. Index counts preceding sections. Omit to preserve; [] clears.", Items: &Property{Type: "object", Required: []string{"name", "index"}, Properties: map[string]Property{"name": {Type: "string"}, "index": {Type: "integer"}}}},
				"sources": {Type: "array", Description: "Reusable references scoped to this manuscript. Omit to preserve existing entries. IDs are stable 1-64 character alphanumeric keys with optional underscores and hyphens.", Items: &Property{Type: "object", Required: []string{"id", "title"}, Properties: map[string]Property{
					"id": {Type: "string"}, "title": {Type: "string"}, "author": {Type: "string"}, "date": {Type: "string"}, "identifier": {Type: "string"},
				}}},
				"layout": {Type: "object", Description: "Print and offline HTML settings", Properties: map[string]Property{
					"paper": {Type: "string", Enum: []string{"A4", "A5", "Letter", ""}}, "font": {Type: "string", Enum: []string{"serif", "sans-serif", "monospace", ""}},
					"size": {Type: "integer", Description: "8-24 pt"}, "margin": {Type: "integer", Description: "8-45 mm"}, "spacing": {Type: "integer", Description: "100-240 percent"},
					"byline": {Type: "string"}, "contents": {Type: "boolean"}, "breaks": {Type: "boolean"}, "references": {Type: "boolean"},
				}},
				"sections": {Type: "array", Items: &Property{Type: "object", Required: []string{"object"}, Properties: map[string]Property{
					"id": {Type: "string"}, "object": {Type: "string", Description: "Document, block or capture ID"}, "heading": {Type: "string"}, "notes": {Type: "string"}, "citation": {Type: "string"},
					"editorialNotes": editorialNoteSchema(),
					"folder":         {Type: "string", Description: "Outline group, not included in publication"}, "scene": {Type: "boolean", Description: "Display as a scene in the writing outline"},
					"citations": {Type: "array", Description: "Ordered source references. Omit to preserve; [] clears.", Items: &Property{Type: "object", Required: []string{"source"}, Properties: map[string]Property{"source": {Type: "string"}, "locator": {Type: "string"}}}},
					"stage":     {Type: "string", Enum: []string{"draft", "review", "revised", "final"}}, "goal": {Type: "integer"}, "exclude": {Type: "boolean"}, "pinned": {Type: "boolean"}, "hash": {Type: "string"},
				}}},
			}},
			"capture": {Type: "object", Description: "Save a complete inbox entry. Omit object to create; supply capture ID as object to edit, file, archive or restore. Filing associates a document without rewriting it.", Required: []string{"text"}, Properties: map[string]Property{
				"title": {Type: "string"}, "text": {Type: "string"}, "origin": {Type: "string", Description: "Optional original notebook object ID; immutable"},
				"state": {Type: "string", Enum: []string{"inbox", "filed", "archived"}}, "filedUnder": {Type: "string", Description: "Document ID for filed items. Omit to restore to the inbox."},
			}},
			"workspace": {Type: "object", Description: "Complete notebook configuration for save_workspace. Discover object and collection IDs via query and branch IDs via document_branch.", Properties: map[string]Property{
				"home":      {Type: "string", Description: "Empty for existing behavior, dashboard, or a shortcut destination"},
				"shortcuts": {Type: "array", Items: &Property{Type: "string"}, Description: "Ordered object IDs, collection:ID or branch:documentID:branchID"},
				"panels":    {Type: "array", Items: &Property{Type: "string"}, Description: "Ordered saved collection IDs"},
				"widgets": {Type: "array", Description: "Ordered dashboard widgets. Omission preserves existing; [] clears. Omit id on new entries.", Items: &Property{Type: "object", Required: []string{"name", "object"}, Properties: map[string]Property{
					"id": {Type: "string"}, "name": {Type: "string"}, "object": {Type: "string", Description: "Document/block ID or database:ID for report widgets"}, "wide": {Type: "boolean"}, "height": {Type: "integer", Description: "140-800 pixels"},
					"style": {Type: "string", Enum: []string{"bars", "metric", "pivot"}}, "metric": {Type: "string", Enum: []string{"count", "values", "sum", "average", "minimum", "maximum", "errors"}}, "report": report, "compare": report,
				}}},
				"layout":  {Type: "string", Enum: []string{"", "list", "grid"}},
				"name":    {Type: "string", Description: "Optional name for this saved version. Read workspace history to find previous configurations."},
				"accent":  {Type: "string", Enum: []string{"", "teal", "amber", "blue", "rose"}},
				"compact": {Type: "boolean"}, "paused": {Type: "boolean", Description: "Use default notebook navigation without discarding the custom home or panels."},
			}},
			"rule": {Type: "object", Description: "Save a field automation. Manual runs use all matching objects; change watches one directly edited field and acts only on that object.", Required: []string{"name", "collectionID", "trigger", "field", "value"}, Properties: map[string]Property{
				"id": {Type: "string"}, "name": {Type: "string"}, "collectionID": {Type: "string"}, "trigger": {Type: "string", Enum: []string{"manual", "change", "button", "schedule"}},
				"start":        {Type: "string", Description: "Schedule start RFC3339. Save disabled, preview_run, then submit identical rule enabled with plan and revision."},
				"everyMinutes": {Type: "integer", Description: "0 once or 1-525600 minutes. Button rules require a single-database record collection and object record ID on preview_run and run."},
				"watch":        {Type: "string"}, "field": {Type: "string"}, "disabled": {Type: "boolean"},
				"value": {AnyOf: []Property{{Type: "string"}, {Type: "number"}, {Type: "boolean"}}},
			}},
			"ruleID": {Type: "string", Description: "Rule to preview_run, run or filter runs"},
			"runID":  {Type: "string", Description: "Instead of ruleID: preview_run and run to undo a previous execution"},
			"plan":   {Type: "string", Description: "For run supply the plan and revision from preview_run in this client"},
			"query":  query, "drill": filter,
			"collectionID": {Type: "string", Description: "Run a saved query or project its overrides on get/history. Required with object, field.id and revision for set_local (provide value) or clear_local (revert to source)."},
			"collection": {Type: "object", Description: "Save a named live query; omit ID to create, supply complete definition to update or archive", Required: []string{"name", "query"}, Properties: map[string]Property{
				"id": {Type: "string"}, "name": {Type: "string"}, "archived": {Type: "boolean"}, "query": query,
				"localFields": {Type: "array", Items: &Property{Type: "string"}, Description: "Writable scalar property IDs supporting collection-only overrides. Source values remain the fallback."},
			}},
			"typeID": {Type: "string", Description: "Type to preview, assign or filter (includes descendants). Empty to remove assignment."},
			"schema": {Type: "object", Description: "Full type template for schema. Omit id to create. Defaults do not replace explicit values.", Properties: map[string]Property{
				"id": {Type: "string"}, "name": {Type: "string"}, "parent": {Type: "string"}, "role": {Type: "string"}, "layout": {Type: "string", Enum: []string{"", "grid", "list"}},
				"fields": {Type: "array", Items: &Property{Type: "object", Properties: map[string]Property{
					"field": {Type: "string", Description: "Stable field ID"}, "default": {AnyOf: []Property{{Type: "string"}, {Type: "number"}, {Type: "boolean"}}},
				}}},
			}},
			"notebook": {Type: "string", Description: "Open notebook ID"},
			"object":   {Type: "string", Description: "Document or block ID, or a typed resource ID returned by query. Omit for notebook. Use query kind to discover referenced assets, Canvas boards, databases, records and cards."},
			"revision": {Type: "string", Description: "Latest revision from get"},
			"at":       {Type: "string", Description: "Optional historical revision for read operations"},
			"field": {Type: "object", Properties: map[string]Property{
				"id":   {Type: "string", Description: "Existing field ID; omit to define a new field"},
				"name": {Type: "string"}, "type": {Type: "string", Enum: []string{"text", "number", "boolean", "date", "relation"}},
				"inherit": {Type: "boolean", Description: "Inherit from document then notebook"},
				"formula": {Type: "string", Description: `Optional computed field. Use field("ID"), count("relationID"), arithmetic, comparisons, choose, coalesce, present, days, length, contains, abs, min, max, round. Test with preview_formula before define.`},
			}},
			"value":            {AnyOf: []Property{{Type: "string"}, {Type: "boolean"}, {Type: "number"}}, Description: "Typed value; dates use YYYY-MM-DD"},
			"target":           {Type: "string", Description: "Target object ID in this notebook. With embed_sources, list placements referencing this block, including document and role (live or pinned)."},
			"embedAfter":       {Type: "string", Description: "For new passages, insert after this block in document. Omit to append. Repeat the placement on apply."},
			"embedReplacement": {Type: "string", Description: "For an existing placement, supply the current source as target and a different source block as embedReplacement. Preview and apply with the same mode and replacement."},
			"kind":             {Type: "string", Enum: []string{"notebook", "document", "block", "asset", "database", "canvas", "record", "card", "relationship", "capture", "external", "isolated", "duplicate", "resource", "formula", "endpoint", "shortcut", "passage", "pin", "canvasGraph", "canvasTarget", "canvasLink"}, Description: "Use relationship to query link properties. Health also distinguishes unresolved live passages, pins, invalid Canvas graphs, unresolved targets and changed database links. Unresolved means outside this notebook or unavailable, not necessarily deleted."},
			"document":         {Type: "string"}, "search": {Type: "string"}, "page": {Type: "integer"},
			"healthScan": {Type: "string", Description: "health: repeat health.scan when filtering or requesting nextPage. Changed findings require a fresh scan. Search matches resource labels or IDs."},
		}},
		OutputSchema: structuredOutputSchema(), EffectScope: EffectScopeLocal,
		ActionEffects:  mergeEffectMaps(effectMap(ToolEffects{LocalRead: true}, "preview_capture", "templates", "preview_template", "editor_layout", "embed_sources", "embed", "preview_embed", "preview_change", "provenance", "dashboard_copies", "preview_dashboard", "export_kit", "preview_kit", "time_log", "dashboard", "tasks", "get", "query", "history", "preview_type", "preview_formula", "runs", "preview_run", "workspace", "home", "health", "manuscripts"), effectMap(ToolEffects{LocalWrite: true}, "file_capture", "save_template", "create_from_template", "save_editor_layout", "apply_embed", "apply_change", "save_dashboard", "apply_kit", "resume_kit", "time_change", "set_task", "define", "set", "clear", "set_local", "clear_local", "link", "unlink", "schema", "assign", "collection", "rule", "run", "save_workspace", "capture", "save_manuscript", "editorial")),
		ContextHandler: knowledgeHandler,
	})
}

func redactCapture(c *model.NotebookCapture) {
	if c == nil {
		return
	}
	c.Title = redactSensitiveText(c.Title)
	c.Text = redactSensitiveText(c.Text)
}

func redactRule(r *model.KnowledgeRule) {
	r.Name = redactSensitiveText(r.Name)
	if value, ok := r.Value.(string); ok {
		r.Value = redactSensitiveText(value)
	}
}

func redactRuns(runs []model.KnowledgeRun) {
	for i := range runs {
		runs[i].Name = redactSensitiveText(runs[i].Name)
		for j, c := range runs[i].Changes {
			if value, ok := c.Before.(string); ok {
				runs[i].Changes[j].Before = redactSensitiveText(value)
			}
			if value, ok := c.After.(string); ok {
				runs[i].Changes[j].After = redactSensitiveText(value)
			}
		}
	}
}

func redactCollection(c *model.KnowledgeCollection) {
	c.Name = redactSensitiveText(c.Name)
	c.Query.Search = redactSensitiveText(c.Query.Search)
	for i, f := range c.Query.Filters {
		if text, ok := f.Value.(string); ok {
			c.Query.Filters[i].Value = redactSensitiveText(text)
		}
	}
}

func redactSchema(s *model.KnowledgeSchema) {
	s.Name = redactSensitiveText(s.Name)
	s.Role = redactSensitiveText(s.Role)
	for i, v := range s.Fields {
		if text, ok := v.Default.(string); ok {
			s.Fields[i].Default = redactSensitiveText(text)
		}
	}
}

func redactCalculation(steps []model.CalculationStep) {
	for i := range steps {
		step := &steps[i]
		step.Name = redactSensitiveText(step.Name)
		step.Formula = redactSensitiveText(step.Formula)
		step.State.Value = redactDatabaseDelta(step.State.Value)
		step.State.Error = redactSensitiveText(step.State.Error)
	}
}

func knowledgeHandler(ctx context.Context, args map[string]any) (CallToolResult, error) {
	raw, err := json.Marshal(args)
	var req model.KnowledgeRequest
	if err != nil || json.Unmarshal(raw, &req) != nil {
		return errorResult("invalid knowledge request"), nil
	}
	if req.Action == "describe_database" || req.Action == "memberships" || req.Action == "preview_cells" || req.Action == "apply_cells" {
		return errorResult("use the database describe or memberships action"), nil
	}
	result, err := model.Knowledge(req, invocationSource(ctx))
	if err != nil {
		return errorResult(err.Error()), nil
	}
	if d := result.CaptureDocument; d != nil {
		d.Title, d.Text = redactSensitiveText(d.Title), redactSensitiveText(d.Text)
		for i := range result.Objects {
			redactKnowledgeObject(&result.Objects[i])
		}
		return structuredTextResult("knowledge "+req.Action, map[string]any{"notebook": result.Notebook, "revision": result.Revision, "captureDocument": d, "plan": result.Plan, "objects": result.Objects}), nil
	}
	if result.Templates != nil || result.TemplateDocument != nil {
		for i := range result.Templates {
			t := &result.Templates[i]
			t.Name, t.Markdown = redactSensitiveText(t.Name), redactSensitiveText(t.Markdown)
		}
		if d := result.TemplateDocument; d != nil {
			d.Title, d.Markdown = redactSensitiveText(d.Title), redactSensitiveText(d.Markdown)
		}
		return structuredTextResult("knowledge "+req.Action, map[string]any{"notebook": result.Notebook, "revision": result.Revision, "templates": result.Templates, "templateSource": redactSensitiveText(result.TemplateSource), "templateDocument": result.TemplateDocument, "plan": result.Plan}), nil
	}
	if result.EditorLayout != nil {
		return structuredTextResult("knowledge "+req.Action, map[string]any{"notebook": result.Notebook, "revision": result.Revision, "editorLayout": result.EditorLayout}), nil
	}
	if req.Action == "embed_sources" {
		for i := range result.Objects {
			redactKnowledgeObject(&result.Objects[i])
		}
		return structuredTextResult("knowledge embed_sources", map[string]any{"objects": result.Objects, "nextPage": result.NextPage, "notebook": result.Notebook}), nil
	}
	if e := result.Embed; e != nil {
		e.Markdown = redactSensitiveText(e.Markdown)
		e.LiveMarkdown = redactSensitiveText(e.LiveMarkdown)
		e.SelectedMarkdown = redactSensitiveText(e.SelectedMarkdown)
		e.HTML = ""
		return structuredTextResult("knowledge "+req.Action, map[string]any{"notebook": result.Notebook, "revision": result.Revision, "plan": result.Plan, "embed": e}), nil
	}
	if impact := result.Impact; impact != nil {
		for i := range impact.Values {
			delta := &impact.Values[i]
			for _, state := range []*model.PropertyState{&delta.Before, &delta.After} {
				state.Value = redactDatabaseDelta(state.Value)
				state.Error = redactSensitiveText(state.Error)
			}
		}
		redactRuns(result.Runs)
		return structuredTextResult("knowledge "+req.Action, map[string]any{"notebook": result.Notebook, "revision": result.Revision, "plan": result.Plan, "impact": impact, "runs": result.Runs}), nil
	}
	if result.Kit != nil {
		k := result.Kit
		for i := range k.History {
			r := &k.History[i]
			r.Name = redactSensitiveText(r.Name)
			r.Profile = redactSensitiveText(r.Profile)
			for j := range r.Headers {
				r.Headers[j] = redactSensitiveText(r.Headers[j])
			}
			for j := range r.Columns {
				r.Columns[j].Name = redactSensitiveText(r.Columns[j].Name)
			}
		}
		if k.Import != nil {
			for i := range k.Import.Tables {
				t := &k.Import.Tables[i]
				t.Name = redactSensitiveText(t.Name)
				t.Sample = nil
				for j := range t.Columns {
					t.Columns[j].Name = redactSensitiveText(t.Columns[j].Name)
				}
				for n := range t.Headers {
					t.Headers[n] = redactSensitiveText(t.Headers[n])
				}
			}
			for i := range k.Import.Relations {
				r := &k.Import.Relations[i]
				r.From = redactSensitiveText(r.From)
				r.To = redactSensitiveText(r.To)
				for n := range r.Columns {
					r.Columns[n] = redactSensitiveText(r.Columns[n])
				}
				for n := range r.Keys {
					r.Keys[n] = redactSensitiveText(r.Keys[n])
				}
			}
			k.Import.Headers = nil
			k.Import.CSV = ""
			k.Import.Sample = nil
			for i := range k.Import.Links {
				k.Import.Links[i] = redactSensitiveText(k.Import.Links[i])
			}
			for i := range k.Import.Columns {
				k.Import.Columns[i].Name = redactSensitiveText(k.Import.Columns[i].Name)
			}
			for i := range k.Import.Sheets {
				k.Import.Sheets[i] = redactSensitiveText(k.Import.Sheets[i])
			}
		}
		if redactSensitiveText(k.Definition) != k.Definition {
			return errorResult("kit contains sensitive text; review locally"), nil
		}
		return structuredTextResult("knowledge "+req.Action, map[string]any{"notebook": result.Notebook, "revision": result.Revision, "kit": k}), nil
	}
	if req.Action == "time_log" || req.Action == "time_change" {
		return structuredTextResult("knowledge "+req.Action, map[string]any{"notebook": result.Notebook, "revision": result.Revision, "timeLog": result.TimeLog}), nil
	}
	if req.Action == "tasks" || req.Action == "set_task" {
		for i := range result.Tasks {
			t := &result.Tasks[i]
			t.Title = redactSensitiveText(t.Title)
			t.Path = redactSensitiveText(t.Path)
		}
		return structuredTextResult("knowledge "+req.Action, map[string]any{"notebook": result.Notebook, "tasks": result.Tasks, "total": result.Total}), nil
	}
	for i := range result.Destinations {
		result.Destinations[i].Title = redactSensitiveText(result.Destinations[i].Title)
	}
	redactWorkspace := func(w *model.NotebookWorkspace) {
		w.Name = redactSensitiveText(w.Name)
		for i := range w.Widgets {
			w.Widgets[i].Name = redactSensitiveText(w.Widgets[i].Name)
		}
	}
	redactWorkspace(&result.Workspace)
	if req.Action == "dashboard_copies" {
		for i := range result.DashboardCopies {
			result.DashboardCopies[i].Name = redactSensitiveText(result.DashboardCopies[i].Name)
		}
		return structuredTextResult("dashboard checkpoints", map[string]any{"notebook": result.Notebook, "dashboardCopies": result.DashboardCopies, "damagedCopies": result.DamagedCopies, "damagedCopyIDs": result.DamagedCopyIDs}), nil
	}
	if req.Action == "dashboard" || result.DashboardCopy != nil {
		if result.DashboardCopy != nil {
			result.DashboardCopy.Name = redactSensitiveText(result.DashboardCopy.Name)
		}
		for i := range result.Widgets {
			w := &result.Widgets[i]
			w.Excerpt = redactSensitiveText(w.Excerpt)
			for j := range w.Checkpoints {
				w.Checkpoints[j].Name = redactSensitiveText(w.Checkpoints[j].Name)
			}
			redactReport(w.Report)
			redactReport(w.Compare)
		}
		return structuredTextResult("knowledge dashboard", map[string]any{"notebook": result.Notebook, "revision": result.Revision, "workspace": result.Workspace, "widgets": result.Widgets, "dashboardCopy": result.DashboardCopy, "plan": result.Plan}), nil
	}
	if result.Health != nil {
		for i := range result.Health.Issues {
			result.Health.Issues[i].Label = redactSensitiveText(result.Health.Issues[i].Label)
		}
	}
	for i := range result.Manuscripts {
		result.Manuscripts[i].Title = redactSensitiveText(result.Manuscripts[i].Title)
		result.Manuscripts[i].Layout.Byline = redactSensitiveText(result.Manuscripts[i].Layout.Byline)
	}
	if d := result.Draft; d != nil {
		redactNotes := func(notes []model.EditorialNote) {
			for i := range notes {
				n := &notes[i]
				n.Title = redactSensitiveText(n.Title)
				n.Category = redactSensitiveText(n.Category)
				n.Text = redactSensitiveText(n.Text)
				n.Quote = redactSensitiveText(n.Quote)
			}
		}
		redactNotes(d.EditorialNotes)
		d.Layout.Byline = redactSensitiveText(d.Layout.Byline)
		d.Title = redactSensitiveText(d.Title)
		d.Markdown = redactSensitiveText(d.Markdown)
		for i := range d.EmptyFolders {
			d.EmptyFolders[i].Name = redactSensitiveText(d.EmptyFolders[i].Name)
		}
		for i := range d.Sources {
			src := &d.Sources[i]
			src.Title = redactSensitiveText(src.Title)
			src.Author = redactSensitiveText(src.Author)
			src.Date = redactSensitiveText(src.Date)
			src.Identifier = redactSensitiveText(src.Identifier)
		}
		for i := range d.Sections {
			p := &d.Sections[i]
			p.Heading = redactSensitiveText(p.Heading)
			p.Folder = redactSensitiveText(p.Folder)
			p.Notes = redactSensitiveText(p.Notes)
			redactNotes(p.EditorialNotes)
			p.Citation = redactSensitiveText(p.Citation)
			for j := range p.Citations {
				p.Citations[j].Locator = redactSensitiveText(p.Citations[j].Locator)
			}
			p.Markdown = redactSensitiveText(p.Markdown)
			p.LiveMarkdown = redactSensitiveText(p.LiveMarkdown)
			for j := range p.Threads {
				t := &p.Threads[j]
				t.Quote = redactSensitiveText(t.Quote)
				t.Replacement = redactSensitiveText(t.Replacement)
				for k := range t.Messages {
					t.Messages[k].Text = redactSensitiveText(t.Messages[k].Text)
				}
			}
		}
		d.HTML = d.PublicationHTML()
	}
	redactRuns(result.Runs)
	for i := range result.Rules {
		redactRule(&result.Rules[i])
	}
	for i := range result.Collections {
		redactCollection(&result.Collections[i])
	}
	for i, g := range result.Groups {
		if text, ok := g.Key.(string); ok {
			result.Groups[i].Key = redactSensitiveText(text)
		}
	}
	for i := range result.Schemas {
		redactSchema(&result.Schemas[i])
	}
	for i := range result.Fields {
		result.Fields[i].Name = redactSensitiveText(result.Fields[i].Name)
		result.Fields[i].Formula = redactSensitiveText(result.Fields[i].Formula)
	}
	for i := range result.Objects {
		redactKnowledgeObject(&result.Objects[i])
	}
	if req.Action == "provenance" {
		if req.Explain {
			redactCalculation(result.Calculation)
			return structuredTextResult("property calculation", map[string]any{"notebook": result.Notebook, "revision": result.Revision, "total": result.Total, "calculation": result.Calculation}), nil
		}
		for i := range result.Provenance {
			e := &result.Provenance[i]
			e.Before.Value = redactDatabaseDelta(e.Before.Value)
			e.After.Value = redactDatabaseDelta(e.After.Value)
			e.Before.Error = redactSensitiveText(e.Before.Error)
			e.After.Error = redactSensitiveText(e.After.Error)
		}
		return structuredTextResult("property provenance", map[string]any{"notebook": result.Notebook, "revision": result.Revision, "fields": result.Fields, "provenance": result.Provenance, "total": result.Total, "nextPage": result.NextPage}), nil
	}
	for i := range result.History {
		event := &result.History[i]
		if t := event.Template; t != nil {
			t.Name, t.Markdown = redactSensitiveText(t.Name), redactSensitiveText(t.Markdown)
		}
		redactLayout(event.RecordLayout)
		redactDatabaseAction(event.DatabaseAction)
		if event.Workspace != nil {
			redactWorkspace(event.Workspace)
		}
		redactCapture(event.Capture)
		if event.Rule != nil {
			redactRule(event.Rule)
		}
		redactRuns(event.Runs)
		if event.Collection != nil {
			redactCollection(event.Collection)
		}
		if event.Schema != nil {
			redactSchema(event.Schema)
		}
		event.Field.Name = redactSensitiveText(event.Field.Name)
		event.Field.Formula = redactSensitiveText(event.Field.Formula)
		if text, ok := event.Value.(string); ok {
			event.Value = redactSensitiveText(text)
		}
	}
	return structuredTextResult("knowledge "+req.Action, map[string]any{"notebook": result.Notebook, "revision": result.Revision, "objects": result.Objects, "fields": result.Fields, "schemas": result.Schemas, "total": result.Total, "nextPage": result.NextPage, "history": result.History, "previewID": result.PreviewID, "collections": result.Collections, "summary": result.Summary, "groups": result.Groups, "rules": result.Rules, "runs": result.Runs, "plan": result.Plan, "access": result.Access, "client": result.Client, "workspace": result.Workspace, "destinations": result.Destinations, "health": result.Health, "manuscripts": result.Manuscripts, "draft": result.Draft}), nil
}

func redactKnowledgeObject(obj *model.KnowledgeObject) {
	if obj.BoundSource != nil {
		redactKnowledgeObject(obj.BoundSource)
	}
	redactCapture(obj.Capture)
	obj.Title = redactSensitiveText(obj.Title)
	obj.NativeID = redactSensitiveText(obj.NativeID)
	obj.Role = redactSensitiveText(obj.Role)
	for k, v := range obj.Properties {
		if text, ok := v.(string); ok {
			obj.Properties[k] = redactSensitiveText(text)
		}
	}
}
