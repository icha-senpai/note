# Scribli knowledge roadmap

Approved direction, not a shipped feature list. The [database plan](DATABASE-ROADMAP.md) remains in scope. Notebooks, documents and blocks are first-class sources of knowledge, not implementation details of a database.

## Decisions

1. Notebooks become configurable workspaces with a home document, dashboard or Canvas, independent navigation, appearance, templates, defaults, automation and access boundaries.
2. Notebooks, documents and blocks can have optional structured properties using shared field definitions. Preserve ordinary writing and distinguish explicit values, inherited defaults and database membership fields.
3. Introduce a universal object and type system with stable identity, reusable schemas, semantic roles, layouts and optional inheritance. Existing notes need no conversion to remain useful.
4. Typed, directional relationships connect notebooks, documents, blocks, assets, database records, Canvas and study material. Reuse one relationship model with reciprocal navigation and properties; respect notebook isolation in every projection.
5. Pursue long-form, technical, academic and creative writing: manuscript and chapter management, focus and split views, metadata-safe source editing, custom layouts, citations, editorial comments and suggestions, track changes, writing goals, print layout and publication preparation.
6. Start branching and proposed revisions now. Support independent alternatives, review against the original and current text, human or agent proposals, selective acceptance, conflict handling and recoverable history. Extend from text changes to structural and rich block editing without flattening native content.
7. Functional parity across UI, HTTP and MCP is permanent for all meaningful product workflows. Share kernel rules, expose structured inputs and outputs, test across clients and document gaps. A rendering gesture need not have its own route. Authorization, redaction, encryption, previews and stale-write protection apply across clients.

## Delivery order

Start with document proposals on the Phase C foundation. Then audit existing notebook, document, block, database, search and automation contracts together before deciding storage changes.

| Track | Scope |
| --- | --- |
| K - Shared foundation | Identity, types, properties, relationships, historical events, formulas, queries, templates, permissions and API/MCP contracts. |
| N - Notebooks | Configurable homes, explorer, shortcuts, multiple panels, saved branches, smart collections, capture inbox, health reports and lifecycle management. |
| W - Writing | Native editing, semantic blocks, reusable and versioned embeds, layouts, long-form writing, research, branching, review and selective history restoration. |
| D - Databases | Reuse K for fields, relations, live sources, dashboards, reporting, personal applications and automation. |

Interleave N, W and D with the shared services they need. Do not require completing a platform rewrite before delivering usable features. Preserve `.sy` files, stable block references, offline operation and existing workflows. Phase E remains the broader intelligence initiative, not a prerequisite for MCP support. Canvas, encryption and study modernization remain approved.

## K - Native object metadata

Notebook configuration holds lifecycle, defaults and encryption settings. Document and block attributes are string-based, database values belong to records and views, and search indexes are rebuilt when notebooks reopen. None alone can own reusable typed defaults or durable relationship history. [Knowledge metadata](API-MCP-SURFACE.md#knowledge-properties-and-relationships) uses those native IDs and a notebook-specific event journal instead. It keeps shared field definitions separate from both existing custom attributes and database membership. Query results deduplicate indexed IDs before paging.

Notebook, document and block types support parent templates, ordered fields, default values, semantic roles, list/grid property layouts and assignment previews. Computed properties use typed expressions with stable field references, per-object evaluation and historical replay. [Saved collections](API-MCP-SURFACE.md#structured-queries-and-collections) support typed filters, ordering, grouping, whole-result numeric summaries, drill-down and metadata history. The shared query currently scans the selected scope on demand. These features do not yet implement D4's incremental database calculation engine.

[Collection automations](API-MCP-SURFACE.md#collection-automations) support explicit field assignments, direct-change triggers, manual impact previews, execution records and guarded undo. HTTP and MCP knowledge permissions are configurable independently in the desktop. [Resource identity](API-MCP-SURFACE.md#resource-identity) covers referenced boards, assets, databases and records, existing study cards and typed relationship records. Asset discovery parses native documents on demand. Permissions outside this service, scheduled execution and native database actions remain separate work.

## N and W - Workflow verification

| Desktop workflow | HTTP `/api/knowledge/call` and MCP `knowledge` | Permission | Coverage and limits |
| --- | --- | --- | --- |
| Notebook home, shortcuts, panels, versions | `workspace`, `home`, `save_workspace` | Read, manage to save | Electron restores a dashboard without reverting notes. Branch shortcuts require the local draft. |
| Capture, file, archive and restore | `capture`, `query`, `history`, `get` | Read, edit to save | Encrypted Electron inbox, stale draft comparison, lock and reopen. Filing associates a document rather than appending native text. |
| Notebook findings | `health` | Read | Cross-client missing attachment check. Findings are not automatic repairs. |
| Notebook and document writing layouts | `editor_layout`, `save_editor_layout` | Read, manage to configure | Per-setting inheritance, historical reads, live updates and native Full width precedence. |
| Notebook document templates | `templates`, `save_template`, `preview_template`, `create_from_template` | Read, manage to save or create | Local Markdown library, version recall, defaults and archive, reviewed root and child documents with fresh identities. |
| Capture to native document | `preview_capture`, `file_capture` | Read, manage to create | Plain-text paragraphs, persistent provenance and retryable association after interrupted creation. |
| Removed notebook recovery | `notebook` tool: `removed`, `preview_restore`, `restore` | Local read, write to restore | Digest and metadata checks, original IDs, staged installation without merging, legacy review. |
| Native reusable passages | `embed_sources`, `embed`, `preview_embed`, `apply_embed` | Read, manage to apply | Independent live and pinned blocks, retained source versions, stale preview rejection, Markdown export, encrypted lock and reopen. |
| Manuscript assembly, pinned and live sections | `manuscripts`, `save_manuscript` | Read, manage to save | Desktop rearrangement checks exact source bytes. Only pinned sections freeze source text. |
| Research sources and citations | `manuscripts`, `save_manuscript` | Read, manage to save | Manuscript-local bibliography, locators, deduplicated publication references and edition-aware section restore. No hosted metadata lookup. |
| Passage review and suggestions | `editorial`, `manuscripts`, `save_manuscript` | Read, manage to review | Thread history, stale rejection, reattachment, tracked replacement and section recovery. Accepted edits affect the manuscript copy only. |
| Publication preparation | `manuscripts`, `save_manuscript` | Read, manage to configure | Shared HTML, references, contents, print styles, split preview and opt-in local JPEG/PNG. Offline PDF rendering tested; physical printer output is not covered. |

See [notebook workspace](API-MCP-SURFACE.md#notebook-workspace), [capture inbox](API-MCP-SURFACE.md#capture-inbox) and [writing desk](API-MCP-SURFACE.md#writing-desk) for the contracts.

## C2 - Document branches

The [branch workflow and contracts](API-MCP-SURFACE.md#local-document-branches) cover local encrypted drafts, manuscript editing, nested placement, conflict resolution, desktop approval and encrypted checkpoints for sync and snapshots. Explicit proposals fork selected resources on acceptance, including multiple attachments in one block. Native containers remain protected in manuscript mode. Canvas proposals use the Canvas editor with in-memory persistence. Database proposals use a stored-record grid, not a filtered live view. Both retain source comparison. Encrypted notebooks have separate encrypted Canvas libraries.
