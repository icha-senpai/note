# Scribli API and MCP Surface

<!-- markdownlint-disable MD013 -->

This note records the intended split between Scribli's HTTP API and MCP tool surface as of 2026-08-14.

## HTTP API

The HTTP API is the broad runtime surface used by the desktop frontend, plugins, local integrations, and authenticated automation. The registered route table in `kernel/api/router.go` covers `/api/*`, `/ws/*`, and `/es/*`.

The largest route families are:

| Family | Routes | Coverage role |
| --- | ---: | --- |
| `/api/block` | 56 | Block CRUD, movement, folding, references, DOM/Kramdown access, and block metadata |
| `/api/system` | 46 | Boot, auth, workspace, config, TLS, logging, indexing, and process controls |
| `/api/av` | 39 | Attribute view/database rendering, keys, rows, layout, grouping, and cleanup |
| `/api/filetree` | 34 | Document tree, document creation, movement, lookup, publishing access, and tree utilities |
| `/api/export` | 33 | Document, notebook, workspace, asset, preview, and package export flows |
| `/api/ai` | 27 | AI calls, embedding, MCP OAuth, agent sessions, confirmations, questions, and skills |
| `/api/notebook` | 23 | Notebook lifecycle, encryption, icons, status, and crypto backups |
| `/api/sync` | 22 | User-configured sync, manual preview, sync status, cloud file listing, and sync provider operations |
| `/api/setting` | 20 | User configuration for editor, appearance, AI, publish, snippets, and virtual refs |
| `/api/repo` | 19 | Repository keys, snapshots, tags, checkout, diff, retention, and file rollback/export |
| `/api/storage` | 19 | Local UI/session storage, recent documents, outline storage, and criteria |
| `/api/asset` | 19 | Asset upload, browse, duplicate detection, cleanup, cleanup exclusions, and metadata |
| `/api/riff` | 17 | Flashcard decks, cards, due queues, review, reset, and scheduling |
| `/api/search` | 16 | Tag/template/widget/ref/embed/block/asset search and replace |
| `/api/import` | 13 | Markdown, `.sy`, Data, Pandoc, Word, and standard Markdown imports |
| `/api/history` | 29 | Document branches, comparisons, notebook, asset, database, and workspace history |

`docs/API.md` remains a useful human-facing compatibility reference, but it is not a complete generated contract for the live router. Treat `kernel/api/router.go` as the source of truth for route existence until generated API reference work is added.

In full manual mode, `POST /api/sync/previewManualSync` with `{}` indexes local data and reads metadata from the enabled, user-configured sync provider. It returns `data.local`, `data.remote`, and `data.modified` file counts plus `data.localID` and `data.cloudID`. Send both IDs unchanged (including an empty `cloudID` for a new remote) alongside `upload` in `POST /api/sync/performSync`. Code `2` means the snapshot changed; preview again before confirming. Older callers omitting both IDs retain the original unpreviewed behavior.

`POST /api/history/diffDocVersions` is an authenticated, admin-only read. Pass `left` and `right` references for the same document. A current reference uses `type: "current"`, document `id` and optional `notebook`; history uses `type: "history"` and `path` from `getHistoryItems`; a local snapshot uses `type: "snapshot"`, `id` (fileID) and `snapshot` (indexID) from `searchRepoFile`. The response contains both previews and block IDs with `left-only`, `right-only`, `modified` or `moved` statuses. Check `large` and `fallback` before interpreting an empty change list: those previews contain text instead of marked-up block DOM. This call does not restore either version.

### Knowledge properties and relationships

Use the title menu's **Properties and relationships**, authenticated admin `POST /api/knowledge/call`, or MCP `knowledge`. The `notebook` ID is mandatory. Set `object` to a document or block ID, or omit it for the notebook itself. Each object includes `properties` keyed by stable field ID, `origins` identifying the object supplying each value, and `links` with `from`, `to` and `field`. Definitions are shared within the notebook. MCP redacts sensitive text. All writes require the latest notebook-wide `revision`; refresh and review after a conflict. Read-only mode refuses writes.

| Action | Inputs and behavior |
| --- | --- |
| `get` | Read `revision`, `fields`, `objects` and `total`. |
| `preview_change` | In **Properties and relationships**, enable **Review property and link changes before saving**. HTTP and MCP: pass `operation` (`set`, `clear`, `set_local`, `clear_local`, `link`, `unlink`, `assign`) and the normal arguments for that operation. Only local overrides accept `collectionID`. Requires permission for the underlying operation and any triggered rules. Returns `revision`, `plan` and `impact` without writing. `impact.values` covers effective before/after values, origins and formula errors on the selected object, not inherited changes across all descendants. `rules` lists triggered rule IDs. Links identify the source, field and target; new link IDs are assigned on apply. |
| `apply_change` | Repeat the reviewed arguments with the returned `revision` and `plan` in the same channel. A different value, changed effects or intervening journal write rejects the change. Inspect `impact` and `runs` for the committed results. Direct operations remain available for existing clients. |
| `provenance` | **Value history**: pass `object`, `field: {id}` and optionally `collectionID`. Returns effective changes newest first, with `before` and `after` values, errors and origins, time, source channel, action, event object and field, `previous` and `revision`. Relation changes include `link` plus incoming/outgoing combined counts. `runs` identifies associated automation and undo IDs. The source channel is not an authenticated human identity. Defaults to 25 changes (`pageSize`: 1-100). Continue using `page: nextPage` and `at` set to the first response's top-level `revision`, keeping the same scope and size. Read-only. Uses journal history and current object identity, not native document history. |
| `define` | `field: {name, type, inherit}`; include `id` to rename or change inheritance. Types: `text`, `number`, `boolean`, `date` (YYYY-MM-DD) or `relation`. A relation is directional and cannot inherit. |
| `schema` | Save a complete reusable type: `schema: {name, parent?, role?, layout?, fields: [{field, default?}]}`. Supply an existing `schema.id` to update. `parent` is a type ID, `layout` is `list`, `grid` or empty for inherited layout. Field order is parent first. Child defaults override parent defaults; inheritable notebook and document values and explicit properties take precedence. |
| `preview_type`, `assign` | Supply `typeID` or `""` to remove a type. Preview returns the projected object without persisting. Pass its `revision` to `assign`. Removing a type never removes explicit properties. A `query` with `typeID` includes descendants. |
| `preview_formula` | Supply `field: {name, type, formula}` as for `define`. The transient field ID is `previewID`; inspect `objects[0].properties[previewID]` or `objects[0].errors[previewID]`. Save via `define` without the transient ID. For revisions supply the existing computed field ID to both calls. |
| `set`, `clear` | `field: {id}` and a typed `value` for `set`. Clearing an explicit value reveals the document or notebook default if inheritance is enabled. Zero, false and empty text are explicit values. |
| `link`, `unlink` | `field: {id}` and `target` object ID in the same notebook. Removing a link uses its original direction. |
| `query` | Optional `document`, `kind` (notebook, document or block), path/ID `search`, `field: {id}`, exact `value` or outgoing `target`. One-based `page`, 100 objects per page. A newly opened notebook may still be indexing. |
| `collection` | Save a complete `collection: {name, query, archived?}` with the current notebook revision. Omit `id` to create, or provide it inside `collection` to update, archive or restore. Read the available definitions in `collections`. Archiving does not delete objects or prevent explicit queries. |
| `history` | Relevant changes, newest first. `at` on a read replays metadata up to a revision against **current** native object identities. It does not restore document contents. |

Storage: `data/<notebook>/storage/knowledge.json` is a versioned event journal with authenticated notebook-bound encryption for encrypted notebooks. It is created on first write, not on read. The journal does not modify `.sy` files, custom attributes or database cells. It is not a cross-device merge protocol: independent edits of the same journal still require workspace sync conflict review.

Computed fields use stable IDs, not display names. Example: `round(coalesce(field("ID"), 0) * 1.2)` with `ID` replaced by a numeric field ID. `count("ID")` counts outgoing links for a relation. Use `+`, `-`, `*`, `/`, comparisons, `!`, `&&`, `||`, `choose(condition, yes, no)`, `present(value)`, `coalesce(value, fallback)`, `abs`, `round`, `min`, `max`, `contains`, `length` or `days(start, end)`. Dates use calendar days. Missing inputs produce no value by default; zero and false are not missing. Evaluation uses a restricted typed expression tree, not scripts or external calls. Cycles, type mismatches, unknown references and direct writes to computed fields are rejected. Division by zero and out-of-range values produce per-field errors. Historical reads use the definitions and values at the requested revision.

**Channel attribution.** New journal events and document branch activity from Scribli's built-in agent using the native `knowledge`, `database` knowledge actions and `document_branch` tools use `agent`, distinct from external `mcp`, `http` and `local-ui`. The built-in agent still uses the notebook's MCP permissions. Source is assigned by the invocation path, not supplied in a request. Earlier `mcp` records are unchanged; they cannot reliably distinguish the two callers.

#### Study history

Open **Settings → Flashcard → Study history**, call authenticated admin `POST /api/riff/study`, or use MCP `study`. The following read-only operations inspect the existing MessagePack files in `storage/riff` without starting a review, updating predictions or rewriting cards. They do not migrate storage.

- `inventory` returns `decks` with active counts, due counts (including new cards, before daily limits) and linked reviews. `storedCards`, `storedReviews`, `bytes`, `unavailableCards` and `unlinkedReviews` describe the entire persisted collection. A missing source or a review left behind after a reset is counted, not discarded or assigned to a different card.
- `cards` returns schedules ordered by due time then stable card ID, with source block IDs, FSRS state, repetitions, lapses and logged review counts. `history` returns reviews newest first, `reviewed` in Unix seconds, original log IDs, scheduled and elapsed days, and ratings 1 (Again), 2 (Hard), 3 (Good), 4 (Easy). Both support optional `deckID` and `cardID` filters. Only available sources outside encrypted notebooks are eligible for detail rows. No block text is returned.
- Use the returned `revision` and `nextPage` as `page` to continue (50 rows per page). Reload if persisted decks, schedules or review logs change. The revision does not freeze the clock or document availability. Unreadable or unpaired files fail inspection rather than showing a partial history.

**Reset schedule** on a reviewed card uses `preview_reset` with `deckID`, `cardID` and the current collection `revision`. Repeat those fields with `action: "reset"` and the returned `plan` to apply. This creates a verified local backup before resetting the FSRS schedule. `previous` identifies the backup. The card, block and deck IDs and all review log entries stay linked. The existing `resetRiffCards` endpoint still supports direct reset by selection, notebook, tree or deck without the reviewed flow's automatic backup.

Card additions and removals stage the affected native deck and source document files together. HTTP `addRiffCards` and `removeRiffCards` wait for their own transaction result. A local pending record in `study-backups` temporarily contains the original bytes of the affected unencrypted documents and study files. Failure or interrupted commit rolls them back, refusing to replace a newer edit. This covers study membership and its source documents, not unrelated side effects in arbitrary mixed transactions or distributed synchronization.

The existing `reviewRiffCard` action stages the deck, schedule and monthly review log in one local transaction. A malformed or locked log prevents the schedule advancing. Review history remains in native MessagePack, with previous log entries carried over without re-encoding their fields.

To exercise the mixed-version path, build a prior kernel from its own source and local forks, then run `node scripts/study-compat.cjs <prior-kernel-exe>` against the current built desktop kernel. The test creates fresh workspaces and a temporary local-folder provider under `tmp`. It compares native file hashes in both directions, checks three reviews on one stable card, rejects an outdated upload preview, and synchronizes a reviewed rollback. The reference build `d65b174758` uses direct manual sync; the current build uses checked previews. This does not test a hosted provider or concurrent offline review merging.

#### Study activity and migration

**Study history → Activity and forecast**, `POST /api/riff/study` and MCP `study` action `activity` return review totals by rating and scheduled card counts. `days` defaults to 14 and supports up to 90 calendar days in either direction, including today in both lists. Dates use the kernel's local time zone. Optional `deckID` and `cardID` filter activity. New cards are counted separately, as are cards overdue before today. The forecast shows current due dates, not predictions of future ratings, daily review limits or unscheduled repetitions. Activity counts linked reviews even after a schedule reset.

The opt-in version 2 activity index is a local projection, not a conversion of the synchronized native files. Send `preview_migration` with the current `revision`, then repeat the revision and returned `plan` with `migrate`. This covers all decks regardless of active filters. Scribli verifies a local backup first and installs the index by atomic replacement under `study-backups/activity-v2.msgpack`. Original decks, schedules and logs remain authoritative. The index contains study identifiers, deck names, schedules and log data, not source document text. Protect it like the unencrypted study files. Encrypted notebook sources remain unsupported.

Activity checks the native file revision and source availability on every read. If a review, restore or older client changes the files, `index.current` becomes false and the response is computed from live files without rewriting the index. `refresh_index` with the latest `revision` rebuilds it. For a damaged or unsupported index, use `preview_rollback` then `rollback_migration` with the same revision and plan. This retires the local projection without rewinding reviews or restoring backup data. Index and backup files stay outside normal sync. This is distinct from restoring earlier schedules.

#### Local study backups

**Study history → Local study backups** acts on all decks regardless of the selected history filter. `backup` requires a `name` and the current `revision` from `inventory`. It verifies a byte-for-byte copy of the native deck metadata, FSRS schedules and monthly review logs under the workspace's `study-backups` directory, outside synchronized `data`. These local copies have the same confidentiality requirements as the original unencrypted study files. They are not a substitute for an independent workspace backup. They do not include documents, attachments or application settings.

Use `backups` to list copies. Send `preview_restore` with `backupID` and the current live `revision`. Review `changedSchedules`, current `storedReviews` and target `backup.reviews`. `restore` requires the same `revision`, `backupID` and returned `plan`. It replaces the entire study directory, reloads decks, clears review session state and returns the previous generation as `previous`, available for another reviewed restore. The restored live files participate in ordinary workspace sync. A restart between the two directory moves recovers the original directory if the replacement is not yet in place. This is not distributed rollback or a power-loss durability guarantee.

Restore requires a readable current collection and unchanged deck, card and source block identities. This avoids removing newly created cards or changing document membership behind the editor. Changed membership requires coordinated document and study recovery. Damaged copies, unknown files, competing reviews and ongoing sync prevent a restore. The backup and restore actions require write access.

#### Encrypted notebook recovery checks

**Settings → Authentication → Encrypted Notebook → Check recovery files**, authenticated `POST /api/notebook/getEncryptedNotebookStatus` and MCP `notebook` action `recovery_status` inspect local recovery metadata without opening notebooks or rebuilding missing configuration. Check `scanComplete` before interpreting `count`. `boxes` reports each known encrypted notebook's ID, name, lock state (`unlocked`), `primary` and `backup` envelope states and whether the two copies `matched`. States are `present`, `missing`, `invalid` or `unreadable`. Two structurally valid copies can still disagree.

`backupStatus` reports `consistent`, `different`, `available` (disabled local configuration), `missing`, `invalid` or `unreadable` for the workspace backup. `migrationStatus` describes the local password change record. A damaged record is treated as pending, not absent. `historyChecked` distinguishes a known file-history dependency from an incomplete scan. These checks do not authenticate a backup, enumerate remote storage or establish freshness. No passwords, wrapped keys, verifier bytes or document contents are returned.

#### Local OpenAI connection

In the desktop, open **Properties and relationships → Local OpenAI connection**. Choose **Allow for one hour**, review the scope and confirm. **Copy connection token** copies a notebook-specific bearer token. Keep it private; never put it in a prompt. The copy button is available only during this disclosure. If lost, issue a replacement. The running kernel stores a digest in memory, never a grant in the synced journal. Each notebook has at most one active grant. Grants expire after one hour, on notebook lock or close, workspace restore, kernel shutdown, replacement, explicit revocation or disabling that notebook's MCP access. Re-enabling MCP does not restore revoked grants.

Use the displayed loopback URL (`http://127.0.0.1:<kernel-port>/mcp/openai` for a normal desktop) with a local Streamable HTTP MCP client. For Codex, configure a server with this `url` and `bearer_token_env_var = "SCRIBLI_CONNECTOR_TOKEN"` pointing at a private environment variable in the client process. Do not use Scribli's general admin API token. The connector uses stateless POST requests, not the general `/mcp` tool registry. It accepts only loopback connections, requires the knowledge capability and current notebook MCP read access, and exposes two read-only tools:

- `search` with `query`: case-insensitive substring search of document titles and paths. Up to 50 matches with `id`, `title` and a local `scribli://blocks/` URL.
- `fetch` with `id`: the current document Markdown, up to 512 KiB. No attachment bytes, journal, generic API tool, write tools or access to other notebooks. Normal MCP text redaction applies but is not a guarantee that personal information is removed.

Only the local desktop can issue, inspect or revoke these grants. They authorize possession of a local token, not a verified client brand. Scribli makes no outbound calls for this endpoint. A client may share results with its model; revocation does not retract previously shared data. No hosted relay, public URL or ChatGPT cloud connectivity is provided by the loopback endpoint. Live Codex and ChatGPT interoperability must be verified separately.

#### Notebook workspace

Open **Notebook workspace** from a notebook menu or a document title menu. The latter also offers that document's branches as shortcuts. Choose destinations, pin them, select a home and add saved collections as panels. A plain click on the notebook name follows its configured home. With no home set it retains the ordinary file tree behavior. A Canvas or database opens its referencing block. Branch shortcuts contain IDs only; the private working draft must exist locally. An unavailable home opens the dashboard for repair.

Use the same `/api/knowledge/call` route or `knowledge` MCP tool. `workspace` reads the configuration, revision and resolved `destinations`; `home` resolves only the chosen home. `save_workspace` requires manage permission, the latest `revision`, and the complete `workspace` object: `home` (empty, `dashboard`, or a destination), `layout` (`list` or `grid`), `shortcuts` (up to 100 ordered destination strings) and `panels` (up to 12 ordered collection IDs). Destinations are knowledge object IDs, `collection:ID` or `branch:documentID:branchID`. Read `workspace` with `at` to review a prior configuration; availability reflects current files. Configuration saves do not modify any documents.

`health` runs an on-demand, read-only notebook scan. Inspect `health.checked`, `health.incomplete`, `health.counts`, `health.total` and `health.issues`. Optional `kind` filters findings: `resource`, `external`, `isolated`, `duplicate`, `formula`, `endpoint` or `shortcut`. `page` is one-based with up to 100 findings. An external reference is unresolved within this notebook's current index, not proof of a deleted target. Unconnected documents, repeated titles and incomplete indexes require human review. The scan does not remove, rewrite or repair anything.

Pass `health.scan` as `healthScan` when requesting `health.nextPage` or switching filters. The token covers the notebook, journal revision, scan coverage and ordered findings before filtering. A changed report requires restarting without the token; older callers can still request live pages without it. This is a fresh check, not a stored snapshot. `search` matches resource labels, object IDs and target IDs case-insensitively across pages. Category counts describe the entire scan; `total` describes the filtered list. For a resource with multiple `locations`, expand the finding in the desktop or use `get` with its `target` as `object` to inspect the current `anchors` and navigate to each referencing block.

Workspace reads include `history` with saved configurations newest first. Set optional `name`, `accent` (theme default, `teal`, `amber`, `blue` or `rose`), `compact` and `paused` on the workspace. Pausing restores default navigation without erasing the custom home. Use `workspace` with `at` to preview a version, then `save_workspace` with its configuration and the **current** revision to restore it as a new version. Previewing and loading a version into the desktop editor do not write it. Existing documents, memberships and captures are not rolled back.

#### Capture inbox

Open **Capture inbox** from a notebook, workspace or document menu. Ctrl+Enter saves the current text. Filing associates a capture with a same-notebook document and inherits its properties without inserting text into the document. The inbox supports search, editing, archive, return to inbox, version comparison and reusing historical text. A stale save leaves the draft in the editor for comparison; unsaved text is not persisted when the dialog closes.

Use the knowledge `capture` action with the latest `revision` and `capture: {text, title?, origin?, state?, filedUnder?}`. Omit `object` to create; use the returned capture ID as `object` to replace the entry. Text must be nonblank and at most 65536 UTF-8 bytes. `origin` is an immutable notebook object reference. `state` defaults to `inbox`; `filed` requires a document ID in `filedUnder`, `archived` can retain that association, and returning to `inbox` clears it. The original creation time and source channel survive edits. Edit or manage access is required for writes.

Query with `query: {kind: "capture", captureState: "inbox", search: "..."}`. Omit the state to see every status. Captures participate in saved collections, properties, links, history, workspace shortcuts and notebook encryption. Use `get` with `at` to retrieve historical text. The capture body and title are subject to MCP text redaction.

#### Writing desk

**Research sources.** In Writing desk, add a work under **Research sources**, then open **Section citations** on each passage to cite it with an optional page, chapter or timestamp. Save the manuscript to publish those changes. A cited work cannot be removed while any section still uses it, including excluded sections. Editing the work updates all its citations in the current draft. The library belongs to the manuscript, not the workspace.

For HTTP and MCP `save_manuscript`, provide `manuscript.sources` as up to 1,000 `{id, title, author?, date?, identifier?}` entries. Supply stable, unique IDs (1–64 ASCII letters, digits, hyphens or underscores, starting with a letter or digit). `identifier` is plain text such as a DOI, ISBN or URL; no lookup occurs. Each section can have up to 64 ordered `citations: [{source, locator?}]` referencing those IDs. Omitted arrays preserve existing entries; an explicit empty array clears them. The original free-text `citation` is independent. Existing notebook permissions, revision checks and encrypted storage apply.

Markdown lists only cited works in order of first use. HTML uses inline citations unless **Numbered references** is enabled, in which case each work gets one linked bibliography entry with locators at the point of use. Unused sources and excluded sections do not enter the publication. Historical versions retain their source metadata. Restoring one section brings back its historical citations, assigning a separate ID if a source changed meanwhile so other sections keep the current edition.

Open **Writing desk** from a notebook or document menu. A manuscript orders sections without moving the source blocks. Sections can reference documents, individual blocks or inbox captures. The focus view hides editorial controls, private notes and excluded sections. The Markdown download is plaintext and references existing attachments rather than bundling them.

Use `manuscripts` through the knowledge route or MCP tool to list notebook manuscripts. Pass `manuscriptID` to read `draft`, its section contents, manuscript word count, compiled `markdown`, and `history`. A missing included live source sets `complete: false` and suppresses compiled Markdown. Word counts are estimates based on source text, not generated headings or citations.

Use `save_manuscript` with the current `revision` and complete `manuscript: {id?, title, goal?, archived?, sections}`. Manage permission is required. Each section has `object`, optional `heading`, `goal`, `stage` (`draft`, `review`, `revised`, `final`), `notes`, `citation`, `pinned`, and `exclude`. New sections omit `id`. Existing sections retain their `id`, `object`, and `hash` from the draft. Reorder by changing array order. Removing a section from the outline does not remove its source. Notes are omitted from compiled output but visible to authorized knowledge readers. Citations are included in the output.

Pins store the kernel-rendered Markdown, not caller-supplied content. A changed pinned source supplies `liveMarkdown` and `liveHash` for comparison. To accept it, send `liveHash` as the section's `hash`. A stale source is rejected rather than silently replacing the reviewed version. A live section follows the current native source even in older outline previews. Read `manuscripts` with `at` to inspect a past outline and its pins, then pass `manuscriptID`, `restoreRevision` and the latest `revision` to `save_manuscript` instead of a manuscript body to restore that version as another event. These operations do not roll back documents or attachments.

`restoreSection` optionally limits `restoreRevision` to one section ID. Existing sections keep their current position; removed sections return at their previous index or the end. Other sections and current publication settings are unchanged.

**Editorial review.** Use `action: "editorial"` with `manuscriptID`, latest `revision` and an `editorial` object. Manage permission is required. `section` identifies a saved section, not the native source. For `operation: "comment"` or `"suggest"`, include its `hash`, `start` (zero-based Unicode code points in the section Markdown), exact `quote`, and `text`. Empty quote means insertion; an empty replacement means deletion. Track changes in the desktop submits the changed span as one suggestion. Submit separate suggestions for independently reviewable passages.

`draft.sections[].threads` returns IDs, states, selected text, replacements and timestamped messages with source channel. Use the thread `id` with `reply`, `resolve`, `reopen`, `reject`, `accept` or `reanchor`. Replies take `text`; reanchoring requires the new selection and hash, and suggestions require the same original quote. Acceptance pins the edited Markdown within the manuscript without writing the native source. Disjoint threads move with the text; overlapping changes become stale. Review before reattaching a stale thread. Accepted edits can be recovered through manuscript or section history. Comments, suggestions and replies are not published.

**Print layout.** `manuscript.layout` accepts `paper` (A4, A5, Letter), `font` (serif, sans-serif, monospace), `size` (8–24 points), `margin` (8–45 mm), `spacing` (100–240 percent), `byline`, `contents`, `breaks` and `references`. The last three switches create linked contents, section page breaks and deduplicated numbered references. Read `draft.html` for the self-contained print document or use **Split preview**, **Print** and **Download HTML** in the desktop. HTML exports are unencrypted, omit external links and active content, and exclude media by default. MCP renders the publication from redacted fields. `draft.warnings` identifies sections with unfinished work, open discussions, changed or unavailable sources and omitted images. Only an unavailable included live source blocks output. The preview represents the saved version; save edits to update it.

**Include local images** is a per-proof option, not a saved preference. HTTP and MCP `manuscripts` accept `manuscriptID` and `includeImages: true`. The kernel embeds re-encoded PNG and JPEG pixels in the HTML, not file metadata. Images must also be referenced by the same current native source section. Pins preserve Markdown, not past attachment bytes. Captures without native image references, absent files, unsupported formats and external images are not resolved; omitted figures retain alt text where available. `draft.imagesIncluded` and `draft.imagesOmitted` are omitted when zero. Limits: 128 distinct files, 12 MiB input and re-encoded image per file, 16 million pixels per image, 32 million decoded pixels and 24 MiB of encoded images per proof. No remote image requests. Image contents are not text-redacted. Private images require an unlocked notebook and become plaintext in the exported HTML.

#### Database explorer

Open **Database explorer** from a notebook or document menu. The document menu adds a membership filter. Choose a database to inspect its fields, views, native revision, storage spec and embedding locations. Opening an embedding navigates to its original block. Record properties target the membership, not the original document.

`POST /api/knowledge/call` accepts `action: "describe_database", notebook` for supported native field types, layouts and format version. Add `object: "database:<id>"` for that notebook's referenced database. `action: "memberships", notebook, object: "<document-or-block-id>"` returns its native record objects. MCP equivalents are `database.describe(notebook, id?)` and `database.memberships(notebook, blockID)`. These discovery calls use the notebook's current knowledge permissions and do not accept historical knowledge revisions. `database.revision` is the SHA-256 digest of the native plaintext bytes, not the knowledge journal revision. Any native save can invalidate it.

MCP `database.item_add` returns the actual `itemID`, including when already bound. `database.render` returns rows for table, calendar, gallery and Kanban; grouped rows include `groupID`. Cells expose the schema `keyID`, `valueType`, display `value` and `typed` value. Numbers preserve zero, dates use millisecond endpoints, relationships use item IDs and selects return arrays. The earlier table adapter incorrectly exposed a cell instance ID under `keyID`.

MCP `database.history(id, created, viewID?, query?, page?, pageSize?)` takes Unix seconds as a string. `database.snapshot(id, snapshot)` selects the saved default view by repository index ID. HTTP equivalents are `/api/av/renderHistoryAttributeView` and `/api/av/renderSnapshotAttributeView`. Missing captures return an error; they are not filled from live storage. Rendering these projections does not save view switches or repairs. This is sparse file history, not complete point-in-time reporting: derived values can still depend on current related resources and time.

#### Graph and locations

Database explorer > Graph and locations uses `POST /api/knowledge/call` with `notebook`, `object: "database:<id>"`, `action: "database_spatial"` and `spatial`. MCP `database` uses `action: "spatial"`, native `id`, `notebook` and the same `spatial` object. Both are live reads, not historical reconstructions.

- `{mode: "graph", focus?, depth?, relation?, search?}` starts with matching records in this database. `focus` is a full `record:<databaseID>:<itemID>`; `relation` is a native relation field ID. Traverse 1-4 hops in either direction within the notebook. Results contain nodes with minimum hop distances and canonical links with relationship IDs. Reciprocal links appear once. The desktop lets you inspect a link's properties or open either original record.
- `{mode: "map", latitude, longitude, search?}` takes distinct numeric field IDs, including numeric formulas. Valid ranges are [-90,90] and [-180,180]. Zero is valid. Unplotted records remain listed with `issue: "missing"` or `"invalid"`. No coordinates leave the workspace. The bundled land outlines are derived from [Natural Earth 1:110m land v5.1.2](https://github.com/nvkelso/natural-earth-vector/blob/v5.1.2/geojson/ne_110m_land.geojson), public domain; they are not navigation data.
- To create a Canvas snapshot, repeat a graph selection with `action: "save_spatial_canvas"` and top-level `plan` from `spatial.plan` on the same channel. Requires manage access. Limits: 250 nodes and 1,000 edges. Returns `spatial.canvasID` in the workspace library or private notebook library. Each save creates a new board. Titles and edges are snapshots; record cards open the live source. No source document or database is modified.

#### CSV and TSV transfers

Open **Database explorer > CSV and TSV**. HTTP `/api/knowledge/call` and MCP `database` use `preview_cells` with `batch: {revision, transfer: {mode, format, ...}}`. Use the native database revision. Set `format` to `csv` or `tsv`. The input is UTF-8 with one header row, quoted fields and doubled quotes. Limits: 8 MiB, 256 columns, 10,000 input records, 500,000 input cells and 10,000 mapped edits including new titles.

- `export` returns `batch.transfer` with `data`, `headers`, `rows` and an ordered `fields` mapping. Includes all records, IDs, titles and editable scalar columns, not computed results, attachments or relationships. This is not a full backup. Text that is empty, starts with a spreadsheet operator or apostrophe, contains line breaks or has outer whitespace is encoded as an apostrophe followed by a JSON string. Choose **Decode Scribli text escapes** (`encoded: true`) when reimporting this data.
- `inspect` takes `data` and suggests field IDs for unambiguous headers. Inspect and export do not write. For import, supply `fields` in file order; use `""` for ignored columns. `append` maps `title` to create detached records; new row IDs are allocated on save, never copied from input. Preview labels `row:2` etc. refer to logical records including the header. `update` requires `match` set to `itemID` or a mapped, unique text, email or number field ID. It never edits document titles. An unknown, repeated or conflicting match rejects the batch.
- Blank cells are skipped unless `clearBlank: true` on update. Use true/false or 1/0 for checkboxes, local YYYY-MM-DD or native date JSON for dates, and JSON arrays of existing names for options. Numeric values must round-trip without losing decimal precision.
- Review `batch.changes` and repeat the exact `batch` with `plan` from the preview using `apply_cells`. A revision change invalidates the plan. Use the regular reviewed batch undo at the resulting revision.

#### Field and view formatting

Use **Database explorer > Field and view formatting**, or send `batch.schema` via `preview_cells` and `apply_cells` as described below. Both formatting edits and their undo require manage access. The numeric field format is shared by all views; conditional colors apply only to the selected view. The underlying values do not change.

- `{"action":"format","keyID":"<number field ID>","numberFormat":"USD"}` changes number display. Use `""` for plain numbers, `commas`, `percent`, or a supported currency code. MCP `render` keeps the raw number in `typed` and the formatted string in `value`.
- `{"action":"colors","viewID":"<view ID>","colors":[{"id":"low","enabled":true,"color":"#e86868","filter":{"column":"<number field ID>","operator":"<","value":{"type":"number","number":{"content":1,"isNotEmpty":true}}}}]}` replaces the ordered rule list. The first enabled match wins. An empty list clears the view's rules. Use stable rule IDs for edits. Missing numeric values do not count as zero. Read `database.views[].conditionalColors` via `describe_database` (MCP `describe`); MCP rendered rows expose `color` on a match.

#### Reviewed database edits

Open **Database explorer > Bulk edit**. Select records across all native views. Preview the affected cells before applying. Clear is distinct from false, zero or an empty string. **Preview last batch undo** is available at the exact resulting revision. A newer native save invalidates the preview or undo rather than overwriting it.

**Paste spreadsheet rows** accepts plain tab-separated values with a header of unique field names or IDs. Use one line per selected row in the displayed list order, not click order. Empty cells skip the corresponding edit. Use `true`/`false` or `1`/`0` for checkboxes, Unix milliseconds for single dates, and semicolons between multiple option names. Quoted multiline cells and spreadsheet formulas are not evaluated. Ctrl+Enter previews; applying is separate.

The batch `value` accepts native numbers, booleans, text, email, phone or HTTP(S) URL strings, arrays of existing option names (exactly one for `select`), and dates such as `{"start":1801785600000,"end":1802044800000,"dateOnly":true}`. End is optional and must not precede start. Zero timestamps are reserved for unset native dates. The desktop date picker uses local time. Use `clear: true` without a value to remove a cell. Relationships, computed fields and bound document titles are not scalar edits.

For HTTP use `/api/knowledge/call` with `action: "preview_cells"`, `notebook`, `object: "database:<id>"` and `batch`. For MCP use `database.preview_cells` with `notebook`, native `id` and the same `batch`. Get the native revision and item IDs with `includeItems: true` on `describe_database` (MCP `database.describe`). These are not document IDs or knowledge journal revisions.

```json
{"revision":"<native digest>","changes":[{"itemID":"<row>","keyID":"<hours>","value":0},{"itemID":"<row>","keyID":"<note>","clear":true}]}
```

Repeat the request as `apply_cells` with the returned `batch.plan` added to the original batch. Use `{"revision":"<result digest>","undo":true}` for a separate undo preview and confirmation. Up to 10,000 distinct cells in one database can be changed together. One invalid cell rejects the batch. Permission levels are read for preview and edit for apply. Retries using a consumed revision fail stale; reread before retrying.

Recovery stores a full original file and change list under the notebook's `storage/database-recovery`, keyed by resulting digest, encrypted for encrypted notebooks. The recovery write precedes native replacement. A failed replacement can leave an unused recovery file. No automatic pruning or cross-device transaction protocol is enabled. This workflow does not change bound source documents, relationships, computed fields or schema.

#### Reviewed database fields

**Database explorer > Manage fields** creates, renames or converts fields. Conversion copies populated cells into a new field in all native views. It retains the source field and does not retarget related records, templates or filters. Invalid input rejects the entire conversion. Text-to-number conversion requires an exact decimal round trip, so `001` is rejected. Select fields require distinct option names. **Bulk edit > Preview last batch undo** also reviews field change recovery.

Use the same HTTP and MCP `preview_cells` and `apply_cells` actions with `batch.schema` instead of `batch.changes`. Preview requires read access, application and schema undo require manage. For creation and conversion, copy the preview's `batch.fieldID` into `batch.schema.newID` and its `batch.plan` into `batch.plan` when applying. Rename takes only `action`, `keyID` and `name` inside `schema`. Examples of schema objects:

```json
{"action":"create","name":"Stage","type":"select","options":["Draft","Review","Done"]}
{"action":"convert","keyID":"<source field>","name":"Estimate","type":"number"}
{"action":"rename","keyID":"<existing field>","name":"Hours"}
```

The reviewed rename keeps the field ID and can migrate direct native `.action{.Hours}` template lookups to `id_mod` references. The preview includes each rewritten template. More complex templates mentioning the old name require manual review. This protection applies to reviewed operations, not the older direct column transactions. The field conversion limit is 10,000 populated cells.

#### Field validation

Open an embedded database's settings menu, choose **Database explorer > Manage fields > Validation rules** and select the field. The preview checks all stored rows, not just those in the active view. Rule changes use the same reviewed schema flow and management permissions. Example `batch.schema` for HTTP or MCP:

```json
{"action":"validate","keyID":"<number field>","validation":{"minimum":0,"maximum":100,"integer":true,"unique":true}}
```

Text, URL, email and phone fields support `maxLength` (Unicode code points) and `unique`. Text uniqueness ignores surrounding whitespace, keeps case distinct and excludes blanks. Numeric bounds are inclusive; zero counts as a value. Rules replace the previous set; `{}` explicitly clears it. Read configured rules from `database.fields[].scribliValidation` in `describe`. Enabling rules upgrades this database to storage spec 7 so older versions that enforce the spec check cannot silently ignore them. Clearing rules does not downgrade the file. Undo restores the prior revision including its original spec.

Native saves and reviewed edits validate the resulting records. Scalar-only requests to `/api/av/batchSetAttributeViewBlockAttrs` now stage every edit before one save, so unique values can be swapped. That legacy endpoint does not provide preview or recovery, and mixed edits involving bound sources or relationships are not atomic. Use the reviewed flow for recoverable edits.

#### Typed database formulas

**Manage fields > Create formula** uses the reviewed schema flow with `batch.schema` like `{"action":"create","name":"Cost","type":"number","formula":"coalesce(field(\"<hours ID>\"), 0) * 25"}`. Use the generated `newID` and plan when applying. **Edit formula** uses `{"action":"formula","keyID":"<cost ID>","formula":"field(\"<hours ID>\") * 30"}` without `newID`. A formula cannot replace an ordinary stored field. Results are `number`, `text` or `checkbox`. Formulas require spec 8; opening a database without formulas does not upgrade it to 8.

`field("ID")` accepts number, checkbox, text, primary title, contact, date or another typed formula. `count("relation ID")` counts linked records. The expression language supports arithmetic, text concatenation, comparisons, `&&`, `||`, `!`, `choose`, `present`, `coalesce`, `min`, `max`, `abs`, `round`, `length`, `contains` and `days(start,end)` using the local calendar dates of range starts. A missing input propagates unset unless explicitly handled. Choose and boolean operators short-circuit. Name changes do not alter references. Invalid operations, missing references and cycles reject the definition. Row errors such as division by zero affect only that calculation and its dependents.

HTTP and MCP previews include `samples` for up to 20 records, independent of filters. `describe` exposes `scribliFormula` and `formula` dependencies. MCP rendered cells include `computed: true`, `typed` (null for unset/error) and optionally `error`. HTTP native cells carry `computed`, `formulaEmpty` and `formulaError` on the value. Only definitions are stored. The last public database revision can reuse results across renders and scalar edits. A changed field invalidates its direct dependents on that row; unchanged results stop propagation. The cache is memory-only, capped at 250,000 indexed/result cells and 8 MiB of text results. Rendering still assembles cells for the view. Unknown revisions, encrypted databases, schema previews and historical projections recalculate from their own data.

#### Hybrid collections and notebook tasks

The following actions use the same requests through HTTP `POST /api/knowledge/call` and MCP `knowledge`. Pass the native `notebook` ID. Desktop clients use the existing desktop knowledge route.

| Workflow | Desktop | Action and parameters | Write boundary |
| --- | --- | --- | --- |
| Configure a hybrid collection | Properties and relationships > Filters and totals > Collection-only overrides | `collection` with `collection.localFields` set to an array of writable scalar property IDs alongside the complete name and query | Manage; changing the list does not erase stored overrides |
| Read effective values | Select a saved collection | `query` with `collectionID`; `get` or `history` with `object` and `collectionID` | Read; `at` replays journal metadata. `origins[fieldID]` is `collection:<id>` for an override |
| Edit an override | Save override / Use source value | `set_local` or `clear_local` with `collectionID`, `object`, `field.id`, journal `revision` and, for set, typed `value` | Edit; archived collections are read-only. Set requires a matching source. Clear is allowed even after a filter excludes the source |
| Edit the underlying object | Source properties | `set` or `clear` without `collectionID` | Edit; the source changes everywhere it is used, but local overrides remain |
| Find checklist items | Notebook workspace > Notebook tasks | `tasks` with optional `taskState` (`open`, `done`, `custom`), `search`, `document`, `page` | Read; current notebook only, 100 results per page. Search matches task text or document path |
| Complete or reopen a checklist item | Complete in source / Reopen in source | `set_task` with `object` equal to the list item ID, `revision` from the returned task and `taskState` of `done` or `open` | Manage; writes the original task marker in a document transaction. Custom markers are read-only here. Reopen with the new task revision to reverse completion |

Overrides are stored in the notebook knowledge journal by collection, object and field. A missing override falls back to the object's effective value. False, zero and empty text are explicit values. Formulas, filters, grouping, order and totals use the projected values. Pass `query.localCollectionID` for an ad hoc view over those overrides, not when saving a definition. Source automations cannot watch or write fields designated local to their own collection. Journal history does not reconstruct old task membership or document contents.

#### Record pages and forms

Open Database explorer > Customize record page. Open an existing row through Records and sources > Record page or the embedded row's More menu. Layouts belong to the notebook and database, never to an individual placement. The native row editor and bound document title remain separate. The HTTP actions below use `/api/knowledge/call` with `notebook` and `object: "database:<id>"`. MCP uses `database` with the same action names, `notebook` and native `id`.

| Action | Contract |
| --- | --- |
| `save_record_layout` | Manage. Use `revision` (notebook) and `databaseRevision` (native) from HTTP `describe_database` or MCP `describe`. `recordLayout` contains `mode` (`inline`, `dialog`, `wide`) and ordered `sections`, each with `name`, optional `tab` and ordered `fields`. Each field references a stable scalar field `id` and optionally `required`, `readOnly`, `when` (an unconditional non-computed checkbox ID), and `unchecked`. A missing checkbox matches neither true nor false. Inline uses a dialog outside the explorer. |
| `record` | Read by `itemID`. Returns notebook `revision`, `record.revision` (database), `layout`, typed `cells` with visibility, editability and formula errors, notebook-visible `source` when available, and `links` with related record and relationship IDs. No layout means all supported scalar fields. |
| `preview_record` | Read. Supply `itemID`, notebook `revision`, and `batch: {revision,changes}` in the same typed format as `preview_cells`. Returns candidate data, deltas and `batch.plan` without saving. Only visible editable fields of that item may change. Required fields and conditions use the resulting values, including changes on other tabs. |
| `apply_record` | Edit. Replay that request with `batch.plan`. A change to either revision invalidates the review. Form plans and generic batch plans are not interchangeable. Use the existing reviewed cell undo to reverse a saved edit. |

Form visibility and required flags are presentation and form validation, not field-level access controls. Hidden data remains readable to notebook readers and is not cleared by toggling a checkbox. Native validation and notebook permissions still apply. Editing a layout never writes a database or document.

#### Project timeline and time tracking

Open Database explorer > Project timeline. HTTP actions below use `POST /api/knowledge/call` and `notebook`; for database actions pass `object: "database:<id>"` over HTTP or native `id` with the MCP `database` tool.

| Workflow | HTTP / MCP | Behavior |
| --- | --- | --- |
| View timeline | `database_project` / `database.project` | Pass `project` with stable field IDs: required `schedule` (date), optional `predecessors` (self-relation), `milestone` and `completed` (checkboxes), `owner` and `repeat` (text or select), `hours` (nonnegative number). Omit the whole object to use saved mappings. |
| Save project fields | `save_project` / `database.save_project` | Manage. Pass the top-level notebook `revision` from the project response and `project.revision` from the native projection alongside the field mapping. `describe_database` / `database.describe` exposes `database.project`. Mappings are notebook metadata; existing records and documents stay untouched. |
| Compare schedules | Same read with `project.baseline` from `project.captures` | Compare finish dates by item ID. Positive `slip` means late, negative means early, absent means no comparable dates. Milestones use the checkbox field, not inferred durations. `workload` sums remaining hours by owner, excluding completed items and counting missing estimates separately. |
| Reschedule | Same read with `project.move` (item ID), `project.revision` and signed calendar `days` | Preview only. With `cascade: true`, a delay pushes overlapping unfinished successors beyond the latest predecessor's finish day. Missing dates, broken dependencies, cycles and conflicts remain visible. Moves involving a cyclic task are rejected. |
| Advance recurrence | Same read with `move`, `revision` and `advance: true` instead of `days` | A reviewed advance shifts the same item one occurrence and reopens it when a mapped completion field is checked. Supported values: daily, weekdays, weekly, biweekly, monthly, quarterly, yearly. Month-end dates remain month-end. No unattended writes or duplicate records. |
| Apply schedule changes | `preview_cells`, then `apply_cells` over HTTP or MCP `database` | Supply `batch` with the returned native `revision` and `changes`, then include the exact preview `plan`. Edit access required to apply. Use the existing reviewed batch undo at the resulting revision. |
| Track time | `time_log` / `knowledge.time_log`, then `time_change` / `knowledge.time_change` | Use notebook scope without `object`. Pass notebook `revision` and `timeChange: {operation,record}` with `record: "record:<databaseID>:<itemID>"` for `start` or `log` (also pass `minutes`, 1-1440). `stop` or `void` takes entry `id`. One active timer per notebook. Stopped/manual totals use milliseconds. Edit access required. `at` replays prior journal state; voiding excludes an entry without erasing its history. |

#### Notebook dashboard

Database explorer > Charts and pivots > Pin to dashboard adds the displayed report definition, not a copy of its records. Notebook workspace > Customize workspace adds document or block excerpts and changes widget order, name, width and height. Changes to the arrangement take effect on Save workspace.

| Workflow | HTTP `/api/knowledge/call` and MCP `knowledge` | Contract |
| --- | --- | --- |
| Discover and edit | `workspace`, then `save_workspace` with `notebook`, returned `revision` and complete `workspace` | Manage. Up to 12 ordered `widgets`. Omission keeps existing widgets for older clients; an explicit `[]` clears the list. Restore an older configuration by reading `workspace` at its revision and saving with the current revision. |
| Add a widget | Append `{name,object}` to `workspace.widgets` for a document or block. For `object: "database:<id>"` also supply `report`, `metric`, `style` and optionally `compare` | Omit `id` on creation; keep it when editing. `wide` spans the grid; `height` is 140-800 pixels. Metric is `count`, `sum`, `values`, `average`, `minimum`, `maximum` or `errors`. Style is `metric`, `bars` or `pivot`. Use the report definition below without `drill`, `page` or `revision`. Comparisons use matching axes and measure. |
| Read dashboard | `dashboard` with `notebook`, optional `dashboard: {from,through,capture}` | Read. Returns workspace definitions and ordered `widgets` with matching IDs, live excerpts (first 2,000 characters), reports and optional comparisons. Shared bounds override primary date windows on widgets with a date field. Missing sources are `unavailable`, not zero. |
| Cross-filter | Add `filterWidget`, `cell` and `revision` to `dashboard` controls | Use the originating widget ID, cell ID and its report revision. Same-database peers on the same capture use matching item IDs, including those beyond page one. Other sources remain independent. Stale selections fail. Omit these controls to reset. |
| Historical dashboard | `dashboard` with outer `at` for a layout revision, and optionally `dashboard.capture` for a retained data version | Live-only documents and uncaptured databases are marked unavailable. Retained capture names remain discoverable. Historical layout and captured data are independent selections; no date matching or live substitution. |

#### Frozen dashboards

In **Notebook workspace**, name the current dashboard, preview it and save the reviewed results. HTTP `/api/knowledge/call` and MCP `knowledge` accept the same actions with `notebook`:

- `preview_dashboard` with `checkpointName` and optional `dashboard` controls returns the layout, widget projections, `dashboardCopy` summary and a channel-specific `plan`. A missing widget or comparison blocks capture. The preview includes the current filters, report cells, comparison results and displayed document excerpts, not full documents or private rows outside the projections.
- `save_dashboard` requires manage access and repeats the exact name and controls with the returned `plan`. Changed source revisions, excerpts, results or layout invalidate the preview. The kernel publishes the reviewed results together in one notebook-local file under `storage/dashboard-checkpoints`. Identical retries reuse the same ID. Private notebooks encrypt both the summary and payload. Maximum unencrypted payload: 64 MiB. No automatic expiry.
- `dashboard_copies` lists available IDs, names, timestamps, source counts, controls and payload sizes. `dashboard` with `dashboard: {copy: "<id>"}` reads the frozen layout and results under current notebook permissions, even if the original layout or data has changed. It does not evaluate live formulas, resolve document links or accept additional filters or a separate layout revision. `dashboard` without `copy` returns to interactive reporting. This is a frozen report, not a database backup or a distributed transaction.

#### Charts and pivots

Database explorer > Charts and pivots reads the same projection as HTTP `POST /api/knowledge/call` (`action: "database_report"`, `notebook`, `object: "database:<id>"`, `report`) and MCP `database` (`action: "report"`, `notebook`, native `id`, `report`). This is a notebook-scoped read. It does not write a definition, trigger history capture or use the active tab's filters.

- `report: {}` returns an all-record count, database revision and `captures` (saved checkpoint IDs first, then ordinary history names, newest first within each group). Pass `capture` to select exactly one retained file. No matching file means unknown, not an empty database. Captured formulas use the captured definitions. Historical drill-down is read-only in the UI.
- **Saved checkpoints > Keep current database** retains the entire live native database at the reviewed revision, not just the filtered report. HTTP `save_database_checkpoint` uses `notebook`, `object: "database:<id>"`, `checkpointName` and `databaseRevision`; MCP `database.save_checkpoint` uses the same parameters with `id` instead of `object`. Manage access required. A stale revision fails. Repeating the same name and revision returns the original `checkpoint`; different names can share the same data. Use `checkpoint.id` as `report.capture`, `project.baseline` or `dashboard.capture`. The ID covers this one database, not all databases referenced by a dashboard.
- `report.checkpoints` contains names, creation times, field and record counts, revisions and payload sizes. `checkpointBytes` counts stored files including metadata and shared payloads once; `historyBytes` counts native database files in ordinary history. `unavailableCheckpoints` counts unreadable descriptors and missing or truncated payloads. The complete payload hash is checked when selected. Checkpoints under notebook `storage/database-checkpoints` are separate from automatic history expiry and retained indefinitely. Both descriptors and data use notebook encryption in private notebooks. They are not a backup of source documents, attachments, related databases or the knowledge journal.
- Choose `row` and `column` by stable scalar field IDs (text, select, checkbox, number, date, URL, email, phone). `period` groups dates by `day`, ISO `week`, `month`, `quarter` or `year` in kernel local time. A range uses its start. `dateField` plus `from` or `through` applies inclusive `YYYY-MM-DD` bounds and reports excluded `undated` records.
- A numeric or checkbox `measure` adds `values`, `sum`, `average`, `minimum`, `maximum` and `errors` to `total` and each cell's `stats`. A checked box contributes 1, unchecked 0. When `values` is 0 the numeric aggregates are undefined; display `--`. Missing and failed dimensions are separate buckets. At most 10,000 populated cells.
- For drill-down repeat the definition with `revision`, `drill` (cell ID or `total`) and 1-based `page`. `matches` covers all pages, `records` up to 100 stable item IDs, labels, typed values and errors. Changed revisions require a refresh.
- Compare two date windows by repeating the same report with new bounds and the first revision. To compare captures, supply the other capture name and use its own revision. Match cells by ID, subtract only when both values exist. Sparse captures do not establish what happened between versions.

#### Independent placements and source properties

`/api/av/setDatabaseBlockView` takes `id` (placement block), `avID` (database) and `viewID`. MCP `database` action `view_select` takes `blockID`, `id` (database) and `viewID`. Selecting a tab changes the embedding block's view attribute, not the database default. Pass `blockID` with `id` to `/api/av/renderAttributeView` or MCP `render` to read the placement. An explicit `viewID` previews a view without persisting the choice. Filters and layout belong to a view; duplicate a view for independent settings.

**Records and sources** uses the knowledge `query` action with `{"query":{"kind":"record","databaseID":"<native ID>"},"includeSources":true}`. Membership properties and `boundSource.properties` are separate even for the same field ID. Filters and totals apply to memberships. Only current same-notebook sources are returned, with no source for detached records. To edit, use knowledge `set` or `clear` with the returned journal revision and the specific record or source `id`. Source edits are visible from other memberships without copying the values into their databases.

#### Relationship rules and calculated fields

For relation fields, `validation: {"maxLinks":1}` permits at most one target per record. Configure each direction independently; setting both reciprocal fields to one enforces one-to-one. `validation: {"hierarchy":true}` on a self-relation treats the field as an optional parent and rejects missing parents, multiple parents and cycles. **Show hierarchy** opens a root-first tree with links to record properties. With `includeItems: true`, `describe_database` / MCP `database` action `describe` returns `hierarchies[fieldID]` in tree order with `itemID`, optional `parentID` and zero-based `depth`. The hierarchy does not reorder native records.

**Manage fields > Create field > Lookup or rollup** uses the same reviewed create flow. Describe the linked database first; `operators[fieldID]` lists supported calculations. Use the empty operator for unaggregated linked values. Example `batch.schema`:

```json
{"action":"create","name":"Hours","type":"rollup","lookup":{"relationID":"<local relation field>","databaseID":"<linked database>","revision":"<linked revision>","fieldID":"<numeric field>","operator":"Sum"}}
```

The linked database must be available in the same notebook. Preview and apply both check its revision. The new column stores IDs, not copies of values. MCP `render` returns `typed` rollup values as an array, including a one-element array for a calculated total, alongside the formatted `value`. Numeric aggregates ignore unset numbers and retain zero. Checkbox percentage operators return percentages on a 0-100 scale.

`dependencies` in a database description reports outgoing field and view references. `fieldID` or `viewID` identifies the owner, `databaseID` and optional `targetID` identify the dependency. `kind` distinguishes relation, via, lookup, filter, color, sort, calendar, group and aggregate. **Where used** requests `includeIncoming: true` on `describe_database` or MCP `describe`. `incoming.references` adds `sourceID`, `sourceName`, `ownerName` and the source `revision`. Check `incoming.unavailable` for skipped databases before interpreting an empty result. This scans databases embedded in the selected notebook, not the entire workspace, and does not infer dependencies from arbitrary template expressions.

**Database links** requests `includeLinks: true`. Each `links` entry identifies two visible record endpoints, the native field, optional reciprocal field and the `relationship:` ID for the knowledge property editor. Both databases must be discoverable in this notebook. A reciprocal pair has one canonical orientation, determined by endpoint and field IDs rather than which side was edited. Incomplete reciprocal pairs are excluded. Knowledge `get`, `set`, `clear`, `assign` and `history` take the relationship ID as `object`. Use `query: {"kind":"relationship","relation":"native"}` for database links; existing relationship collections do not automatically gain new members. These are live links: historical metadata is not a reconstruction of deleted database links.

Annotations live in the notebook journal; editing them does not modify the database files. Existing links need no migration. Native cell edits assign new `scribliEdgeIDs` for newly added links, so removing and recreating a link does not restore the previous annotations. Older or external writers that discard these IDs are not covered by that guarantee.

Reciprocal cell edits, relation definition changes and row duplication that write multiple databases in one storage scope stage a local `.scribli-relations-*.pending` file next to the workspace data directory. It holds the intended file contents (ciphertext for private databases) and before/after digests. An interrupted write resumes on access to an affected database after unlock. A file matching neither digest blocks replay instead of overwriting an independent edit. This is local recovery, not a distributed transaction. The pending file is not part of sync or snapshots. Group defaults, mixed legacy batches, separate document edits and the rebuildable relation index do not share this commit boundary.

#### Resource identity

Each directional link includes an `id` shared by both endpoints. Open **Link properties** or pass that ID as `object` to inspect, type or annotate the relationship without changing either endpoint. Use `query: {kind: "relationship", relation: fieldID, from: sourceID, to: targetID}` with any combination of the three optional filters; ordinary property filters and summaries also apply. Results expose `relationship: {id, field, from, to}`. Relationships inherit notebook defaults, not endpoint values. Relationship-to-relationship links are not supported. IDs derive from the original link event, including in older journals. After unlinking, use `at` with the earlier revision to inspect annotations; linking the endpoints again starts a separate record.

Use `query` with explicit `kind: "canvas"`, `"asset"`, `"database"`, `"record"` or `"card"` to discover resources through notebook references. The original untyped query remains scoped to notebooks, documents and blocks so existing collections and automation targets do not expand. Set `document` to limit discovery to that document. The desktop exposes the same kinds and document filter in the object picker.

Use each returned `id` verbatim as `object` or relationship `target`. The separate `nativeID` identifies the underlying Canvas, database, row, attachment path or study card. `anchors` lists referencing documents and blocks. Boards and databases use typed native IDs; records and cards also include their owning database or deck ID. An asset uses its normalized path digest, not a content hash: editing the file in place preserves metadata, but renaming its path creates a separate identity. Resource discovery does not enumerate unreferenced files or other notebooks. An unresolved attachment, board or database reference can report `unavailable`; a missing database prevents a complete record query.

Shared references resolve to one object per notebook. They inherit notebook defaults, not the values of an arbitrary referring document. Records additionally inherit from their parent database, and study cards from their source document and block. `boundBlock` identifies a record's native block when present in the same notebook. Metadata writes do not change the attached file, database cells or scheduling state. Removing all references stops discovery; it does not erase the metadata journal. As with documents, `at` replays properties against current references, not historical resource contents.

#### Structured queries and collections

In **Properties and relationships**, choose the scope and open **Filters and totals**. Create conditions, choose the sort field, group and numeric measure, then apply or save the query. Selecting a group drills into matching objects. Open a collection event in **History** to inspect its definition and results at that revision. Navigating the results keeps the historical revision until **Refresh**. Historical metadata is evaluated against the current native object index.

For HTTP and MCP, use `action: "query"` with either a `collectionID` or an inline `query` object. Inside `query`, supply `kind`, `document`, `typeID`, `search`, `filters`, `matchAny`, `order`, `descending`, `group` and `measure` as needed. `order`, `group` and `measure` use stable field IDs. Conditions are `{field, op, value?}`. Supported operators: `eq`, `ne`, `gt`, `gte`, `lt`, `lte`, `contains`, `present`, `missing`, `error`, `incoming` and `outgoing`. Relationship operators optionally accept the other endpoint ID. Conditions match all by default. A top-level `drill` condition always narrows the result, including when `matchAny` is true. `at` and `page` also remain top-level.

`summary` and `groups` cover all matches before pagination. A numeric measure supplies sum, average, minimum, maximum, populated count (`values`) and calculation error count (`errors`). When `values` is zero, ignore the numeric statistics. Missing values sort last in either direction. A missing group has `key: null`; `groupError: true` identifies a calculation error instead of a missing value. For drill-down, use `eq`, `missing` or `error` respectively. Results are recomputed when requested; no background polling or remote service is required.

#### Collection automations

Open **Collection automations** in the knowledge panel. The desktop, `POST /api/knowledge/call` and MCP `knowledge` use the same event journal. A rule writes a typed explicit property, not document text. Collection filters and property IDs survive display-name changes.

| Action | Behavior |
| --- | --- |
| `rule` | Save `rule: {name, collectionID, trigger, field, value, disabled?, watch?, start?, everyMinutes?}`. Supply `id` to edit. `field` is a writable scalar field ID. Choose `manual`, `button`, `schedule` or `change`; `change` requires a different directly editable `watch` field. A disabled rule or archived collection does not run. |
| `preview_run` | Pass `ruleID` to preview all matching objects, not just the visible page. Alternatively pass `runID` to preview undo. Inspect `runs[0].changes` (object, field, before and after) and retain `plan` and `revision`. Null before or after denotes no explicit value. |
| `run` | Repeat the preview inputs with `plan` and `revision` through the same client channel. The kernel recomputes the targets and rejects changed plans, stale revisions, retries and no-op runs. Each successful run is one journal event. Undo refuses to overwrite a later edit even if it restored the same value. |
| `runs` | Newest first, optionally filtered by `ruleID`. Includes source channel, time, trigger, changes and `undoOf` where applicable. |

Change rules evaluate the edited object after a direct set, clear, link or unlink, against the current saved collection. Generated changes share the triggering event and do not retrigger rules. Undoing a triggered run reverses its generated changes only. A preview of a manual run of the same rule covers the entire matching collection.

`button` requires a saved collection with `kind: "record"` and `databaseID`. Pass the specific `object: "record:<databaseID>:<itemID>"` on both `preview_run` and `run`. Record pages show applicable buttons; other matching records are not edited.

For `schedule`, save with `disabled: true`, RFC3339 `start` and `everyMinutes` (0 for one execution, otherwise 1-525600 elapsed minutes). Preview with `preview_run`, then submit the returned rule with `disabled: false`, `plan` and `revision` through the same channel. This authorizes future matches of the saved collection, not just today's members. Pause before editing the collection or changing the schedule. The desktop displays local time; elapsed intervals do not adjust for daylight saving. The kernel checks open, unlocked notebooks every minute while running, skips read-only workspaces, and checks the authorizing channel's current manage access. Missed intervals coalesce into one latest due run. Slots and effects are journaled together, including no-op or failed evaluations. Undo does not reopen a slot. This is local execution, not distributed scheduling across independently running replicas.

#### Workspace kits

Database explorer > Workspace kits uses `/api/knowledge/call` and MCP `knowledge`. Pass `notebook` and one of:

- `export_kit`: `kit: {starter: "projects"}` or `kit: {starter: "reading"}` returns a built-in starter. `kit: {databases: [nativeID, ...]}` exports the selected schemas in that order. Include both endpoints of relations. `kit.definition` is a portable JSON string; `kit.warnings` lists omitted history-dependent settings. Review names, formulas, option labels, action constants and filter literals before sharing. Export is a definition, not a backup.
- `preview_kit`: provide `kit: {definition, databases: [targetID, ...]}` or a starter name instead of `definition`. Choose 1-12 distinct databases already referenced by this notebook. The kernel verifies field dependencies, project and layout mappings, reciprocal links and widget capacity. Inspect `kit.impact`, `kit.warnings` and `kit.plan`. No rows, documents or new databases are created.
- `apply_kit`: repeat the same request through the same channel with the top-level `revision` and `plan` from `kit.plan`. Requires manage access. A changed target revision invalidates the entire review. Fields, views, record collections, manual actions, buttons and live report widgets are added, not substituted for existing data. A field-name collision uses a collection prefix and is reported at preview. Existing conflicting custom layouts, project mappings or collection names block installation.
- `resume_kit`: finish a previously reviewed interrupted install. The local recovery file is encrypted for encrypted notebooks. Already applied revisions are skipped; a competing change is not overwritten. Recovery is local, not a distributed transaction. Notebook metadata edits and schedules wait while recovery is pending; access changes remain available.

Version 1 supports typed scalar fields, formulas, relationships, rollups, ordered and hidden view columns, value groups, sorts, calendars, scalar filters, conditional colors, record layouts, project mappings and live dashboard reports. It does not transfer records, block links, execution history, time logs, captures, notebook permissions or unattended rules. Unsupported field types and unresolved dependencies are rejected.

#### Native database actions

Database explorer > Database actions operates on native cell values, separate from collection property rules. Use `/api/knowledge/call` with `notebook` and `object: "database:<id>"`, or MCP `database` with `notebook` and native `id`. `describe_database` (MCP `describe`) returns `database.actions` and `database.executions`.

- `save_database_action` requires manage access, top-level notebook `revision`, `databaseRevision` and `databaseAction: {name, trigger, field, value, filters?, matchAny?, disabled?}`. Include `id` to edit. Trigger `manual` covers all matching rows; `button` covers one record page. Conditions use stable native IDs, typed text/number/checkbox values and collection comparison operators. Formula outputs can be conditions, not write targets.
- `preview_cells` takes `batch: {revision, actionID, itemID?}` instead of explicit changes. Only buttons take `itemID`. Inspect every proposed change; `apply_cells` requires management, the same client channel, matching revisions and the returned `batch.plan`. Generated cell updates do not recursively invoke other actions.
- The last 200 execution receipts are stored with the database in the same atomic replacement as their effects. Reviewed batch undo restores prior values and records `undoOf`, so undo of an action intentionally has a new file revision. Native actions are invoked explicitly; scheduled and change triggers operate on knowledge properties.

#### Knowledge API access

The local desktop editor can set HTTP and MCP access independently for each notebook. Both default to `manage` for compatibility with existing authenticated clients. `off` refuses knowledge requests, `read` permits reads and previews, `edit` also permits assignments, explicit values and links, and `manage` adds definitions, saved collections and automation. An edit that would trigger an automation needs manage permission; otherwise the entire edit is refused. The latest policy applies even to historical reads. Notebook locks, admin authentication and workspace read-only checks still apply. Only the desktop editor can change this policy; the MCP API fallback does not call the knowledge routes.

This setting governs the knowledge service only. It does not restrict other document APIs, independent HTTP credentials, plugins, or direct filesystem access. Use notebook encryption and OS permissions for data at rest.

### Local document branches

From the document title menu choose **Document branches**. The HTTP routes below use authenticated admin POST requests under `/api/history/`. The native MCP tool `document_branch` accepts the same fields plus `action`. Always supply `notebook` and `document` (root ID).

| Route | Action | Additional fields |
| --- | --- | --- |
| `listBranches` | `list` | Returns ID-to-name `branches`, `archived` flags and `reviews` request counts. |
| `createBranch` | `create` | Unique `name`. Captures a proposal baseline from the saved document. |
| `getBranch` | `get` | `branch` ID. Returns `revision`, `requested` IDs and `blocks` with `id`, `kind`, `base`, `current`, `proposed`, `state`, formats and structural context. |
| `saveBranch` | `save` | `edits` array. Updates proposals only. |
| `getBranchResource` | `resource` | `branch`, `revision`, `block` and a `resource` reference from that block. Reads current hash and content, plus original and proposed versions if staged. |
| `renameBranch`, `duplicateBranch` | `rename`, `duplicate` | Unique `name`. A duplicate retains the baseline and proposals, not outstanding requests. |
| `archiveBranch`, `restoreBranch` | `archive`, `restore` | Archive reversibly or reopen. Archived branches can be inspected and copied. |
| `resolveBranch` | `resolve` | `resolutions` array. Rebase selected proposals without changing the document. |
| `rebaseBranch` | `rebase` | Adopt current ordering, new blocks and completed edits. Retain outstanding proposals with their original baselines, including conflicts and missing blocks. |
| `checkpointBranch` | `checkpoint` | Save a distinct encrypted copy of the supplied branch revision in workspace data. Returns `checkpoint`. |
| `listBranchCheckpoints` | `checkpoints` | Returns `checkpoints` for this document in current data or a specified local `snapshot` index ID. Unreadable entries are marked `unavailable`. |
| `recoverBranch` | `recover` | `checkpoint`, unique `name` and optional `snapshot`. Creates a fresh unapproved branch, never replaces another draft or the document. |
| `mergeBranch` | `merge` | `selected` array of pending block IDs. **Requests review only**; does not write the document. |
| `rejectBranch` | `reject` | Dismiss the review request, preserving the draft. |
| `approveBranch` | Local review only | `selected` IDs confirmed in the local review dialog. Applies that selection. |

Except for creation and recovery, mutations require `branch` and the latest `revision`. Refetch on stale state or after an interrupted application. Edits, resolution and lifecycle changes invalidate pending requests. In the UI, enter a name before creating, renaming or copying. Select **Changes only** to narrow the review, then explicitly check the desired rows and confirm **Accept selected**. Requested rows are marked, never automatically checked.

**Save checkpoint** writes an immutable copy under `data/storage/branches/<notebook>/<document>/<checkpoint>.sbranch`. Normal workspace sync and snapshot rules apply, including `syncignore`; saving does not enable a provider or force an upload. Checkpoints use the notebook key for encrypted notebooks and the repository key for ordinary notebooks. Preserve the relevant key: resetting it can make earlier copies inaccessible. Choose **Checkpoints** to recover from current data or browse local snapshots. Recovery needs the original document in the open notebook. Checkpoints contain activity, proposals and explicitly staged resource bytes, not every linked file.

**Edit document** opens a separate visual draft. Saving submits changed blocks together rather than replacing the native document. Protected rows are read-only; use block review for moves and conflict reconciliation. An insert can supply a unique `clientID` beginning with `draft:`. Later inserts in that save can use the alias as `after`. Approve the preceding insert first or select the chain together.

**Visual editor** opens a Canvas copy in memory. Cards, connectors, templates and undo operate on the proposal; library switching, import and new asset uploads are unavailable in this mode. Database copies display all stored records, including those hidden by view filters. Rename the database and fields, add detached entries or columns, edit text, numeric, checkbox, date range, contact and select values, and undo or redo edits. Bound document titles and computed fields are read-only in the grid. **Compare source** switches to original, current and editable proposed JSON. The grid and Canvas send the same resource edits as HTTP and MCP clients, not live database or Canvas writes.

**Resource copy** stages independent copies of resources referenced by a block. Pass `edits: [{id, action: "resource", resource: {kind, source, hash, content}}]` with `kind` of `asset`, `canvas` or `database`, the exact `source` from `resources`, current SHA-256 `hash`, and base64 `content`. Repeat a block ID with different sources to stage several copies. Review `forks` for the proposed hashes. A change to any source requires fresh review of the block. Canvas and database payloads encode UTF-8 JSON. HTTP reads return base64 `content`, `original` and `proposed`. MCP reads expose size, hash and redacted UTF-8 text where available, not raw binary downloads. Approval creates separate files and changes just the selected block references; external database relations become one-way. An interrupted application can leave an unreferenced copy.

Example `edits` (replace symbolic IDs with IDs from `get`):

```json
[
  {"id":"paragraphID","format":"markdown","text":"**Revised** paragraph"},
  {"action":"insert","after":"headingID","format":"markdown","text":"- One\n- Two"},
  {"action":"move","id":"conclusionID","after":"summaryID"},
  {"action":"delete","id":"obsoleteID"}
]
```

`text` is literal single-line text; `markdown` accepts one Markdown block per edit, up to 256 KiB. New IDs are generated by Scribli. Use `reset` with an ID to drop that proposal. For moves and insertions, `target` is the destination container ID (default: document root). `after` must be a surviving child of that container, or empty for the first position. `currentParent` and `currentPrevious` describe the live position. Moves and deletes include descendants. Review a container separately from changes inside it. List items require a matching list type. Avoid cycles, empty containers and colliding destinations. Unfold headings before moving them. WYSIWYG edits use a separate local editor and update the draft field, not the live document.

For a conflict send `resolutions: [{id, current, signature, choice}]` using the exact `current` and `currentSignature` from `get`. Choose `current`, `base` (original editable content of the same kind), `proposed`, or `custom` with `text` and `format`. For missing blocks keep the current absence or choose `restore` with an optional `after` to insert editable content under a new ID. The live document is not changed by resolving. `applied` describes the live result, not a permanent merge marker.

Approval requires the top-level desktop editor and its own running kernel. Standalone kernels, ordinary browser sessions, API tokens and MCP cannot approve. This is a workflow boundary, not proof of human identity or a sandbox for software with full local access. Other existing document editing tools retain their own permissions. The `activity` list records source channel, timestamp, revision, action and selected IDs where applicable. An `approve` event records consent before the write, not proof of a successful transaction. The merge rechecks the selection under the editor transaction lock and saves pre-merge `replace` history. MCP redacts sensitive-looking text in output; review the actual content in the editor.

Branches are local proposal sets, not independent copies of all notebook resources. Files under `conf/branches/<notebook>/<document>.json` are outside sync and repository snapshots. New writes use Windows account protection for regular notebooks or authenticated encryption derived from the unlocked notebook key for encrypted notebooks. The notebook and document IDs bind the ciphertext to its context. Backups of account-protected drafts are not portable to another Windows account. Writable startup scans existing stores, including closed notebooks, and encrypts valid legacy plaintext after verifying a byte-for-byte round trip. Locked notebooks are deferred until unlock. Invalid stores are left untouched and migration errors are logged. Moving a document between notebooks does not migrate its branches. Archived drafts remain on disk.

## MCP

The MCP surface is the agent-friendly subset of the app, not a one-for-one mirror of the HTTP API. It currently exposes native tools for common agent workflows: notebooks, documents, blocks, attributes, databases, assets, search, SQL read access, import/export, history, repository snapshots, sync, templates, tags, bookmarks, workspace/system info, session todos, executable blocks, local JSON Canvas files, web fetch/search, HTTP requests, image operations, skills, archive extraction, API route discovery, route detail, and guarded local API fallback calls. The `frontend` and `question` tools are in-app-agent-only bridges and are intentionally hidden from direct `/mcp` clients because they require the Scribli browser agent loop to intercept them.

`POST /api/asset/cleanupRules` requires a writable admin session. Send `{}` to read `data.content`, or `{content, previous}` to save against the last value read. Workspace-local exclusions apply to both single and bulk unused-asset cleanup, including CLI and MCP requests. `POST /api/block/checkBlockFold` also returns `isHidden` for reference navigation, distinct from a target's own folded state.

MCP tools must be safe to reason about from an agent loop. Every native MCP tool declares an `EffectScope`, and every enum action declares `ActionEffects` metadata. The supported effects are:

| Effect | Meaning |
| --- | --- |
| `LocalRead` | Reads local Scribli workspace, config, index, or app state |
| `LocalWrite` | Mutates local workspace data and should create a repository snapshot before agent execution |
| `LocalStateWrite` | Mutates local app/session/export/repository state but should not create a repository snapshot |
| `DataEgress` | Sends local data or user-provided request data outside the machine |
| `ExternalCost` | May call a configured external paid or quota-bearing service |

The interactive agent confirmation gate in `kernel/agent/agent.go` uses this metadata first. `LocalWrite`, `LocalStateWrite`, `DataEgress`, and `ExternalCost` require confirmation unless the user has already allowed that tool/action; only `LocalWrite` creates a repository snapshot. Direct `/mcp` callers are authenticated local API clients and must apply their own confirmation policy if they expose these tools to autonomous agents.

Read tools that can return user content redact likely credentials and tokens by default. This includes search snippets, asset indexed content, document/block reads, database render cell values, and inline Markdown/HTML/preview export responses. Purpose-built direct read tools expose `redactSecrets`, which defaults to `true`; callers must explicitly pass `false` when they need raw content.

`api_catalog` exposes the live route table registered in Gin so a fresh MCP client can discover available local API paths without repository access. `api_route` returns details for a single route, including inferred effect metadata, a confidence-tagged JSON request schema, and ready-to-fill `api_call` arguments. Exact request schemas come from route-specific source/docs hints; fallback schemas are labeled as inferred so callers can treat them as guidance rather than a hard contract. `api_call` is a local-only escape hatch for authenticated `/api/...` calls when no purpose-built MCP tool fits; it attaches the configured API token internally, rejects full URLs, checks the route catalog when available, and derives confirmation/snapshot behavior from the selected route.

`executable_block` is the first active-note primitive. It supports `validate_js` and `run_js` for local JavaScript through Goja only, `run_sql` through the same read-only SQL guard as the `sql` tool, `run_api` through the same guarded local API path as `api_call`, and `chart` for producing Scribli-renderable `echarts` Markdown code blocks from JSON chart specs. Version 1 exposes user-provided JSON input and `console.log`, but does not expose filesystem, network, process, `fetch`, or `require`. JavaScript execution is manual, timeout-limited, structured, and marked as `LocalStateWrite` so agent hosts can require confirmation.

The desktop editor exposes the same executable primitive through explicit code block languages: `scribli-js`, `scribli-sql`, `scribli-api`, and `scribli-chart`. These blocks render a manual run action and call the authenticated local route `POST /api/executableBlock/call`; they do not auto-run while opening a document. `scribli-api` accepts either a plain `/api/...` path or a JSON object with `path`, optional `method`, optional `query`, and optional `body`.

`canvas` stores JSON Canvas-compatible `.canvas` files under local workspace storage and supports `create`, `create_and_embed`, `list`, `get`, `update`, `delete`, `add_node`, `add_scribli_node`, `add_edge` and `style`. Scribli-specific metadata is stored under the `scribli` key so the base node/edge model stays portable. `add_scribli_node` gives agents stable node metadata for documents, blocks, assets, databases, queries, and executable outputs without requiring them to hand-roll raw JSON Canvas fields.

**Shapes and connectors** uses the same `style` action through `POST /api/canvas/call` and MCP `canvas`. Supply the board `id`, `revision` from `get`, and `style: {node: "node-id", shape: "diamond"}` or `style: {edge: "edge-id", label: "Depends on", fromEnd: "none", toEnd: "arrow", stroke: "dashed", width: 3}`. Node shapes: `card`, `round`, `ellipse`, `diamond`. Connector markers: `none` or `arrow`; strokes: `solid`, `dashed`, `dotted`; width: 1-8. Omitted properties are preserved. JSON Canvas labels and markers are standard fields; shape, stroke and width live in the item's `scribli` metadata. Use the same notebook context for private boards. On conflict reload and review; never retry an older full board over newer data. Existing `update` and addition calls still accept requests without `revision` for compatibility.

`create_and_embed` is the agent-friendly one-shot workflow for requests such as "make a canvas with this document." It creates the stored canvas, optionally adds a raw JSON Canvas node or one Scribli-aware node from the same `kind`/`refID`/`query`/`assetPath`/`databaseID` arguments used by `add_scribli_node`, and inserts a `scribli-canvas` code block into `embedParentID` or next to `embedPreviousID`/`embedNextID`. The result includes both the canvas ID and the created render block ID, so agents do not need to hand the ID back to the user for manual pasting.

The authenticated local route `POST /api/canvas/call` is available for the desktop frontend and plugins to use the same canvas handler without going through MCP.

Both clients can specify `notebook` for an unlocked encrypted notebook, or `contextBlock` to resolve the library from a live block. The editor supplies the embedding block; `create_and_embed` also checks its destination. Ordinary notebooks use the existing shared library. Private boards and their approved branch copies use authenticated encryption bound to both IDs under `data/<notebook>/storage/canvas`. Private reads never fall back to shared storage. Existing shared boards are not moved automatically. Creation refuses an existing ID; updates require an existing board.

The desktop editor can render a stored or inline visual workspace with the `scribli-canvas` code block language. Users can insert one from the slash menu with `/canvas`; an empty Canvas block renders `Create Canvas`, template, library, and import actions. Stored canvases expose a visual toolbar for text/document/block/asset/query/database cards, connector creation, duplicate/delete, local canvas undo, library switching, templates, import/export, zoom, and pan. Text cards edit inline, cards drag and resize, and persisted actions write through `POST /api/canvas/call` with the `update` action. If the block contains a JSON object, it renders that inline JSON Canvas payload without writing it back. Scribli document/block cards open their referenced block, asset cards open through the asset viewer, query cards open search, and database cards open their referenced block when available or search by database ID.

## Parity Boundaries

MCP intentionally does not expose every application operation. Settings administration, publishing configuration, flashcards, graph operations, plugin RPC, low-level network proxying, most storage internals, and full route-level API administration remain HTTP/API or frontend responsibilities unless a specific agent workflow justifies a carefully scoped MCP tool.

When adding MCP tools or actions, update effect metadata with the schema change and keep `TestNativeToolsDeclareEffectMetadata` passing. When adding HTTP API routes, update this file if the route changes the supported automation boundary.
