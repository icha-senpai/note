# Importing into Scribli

Use **Data migration** for a notebook or an exported file. For a database in an existing notebook, use **Import as new database** in the notebook or document menu. To add to an existing table, choose **Import CSV / TSV, Excel or JSON** in database settings. Imports use local files and do not sign in to the originating service.

## What survives

| Source | Export to choose | Native result | Boundaries |
| --- | --- | --- | --- |
| Notion | Markdown and CSV ZIP | Nested pages, translated local links, shared attachments, original CSV files, editable Markdown tables and eligible native child databases | Archive database columns are text with generated titles. Original formulas, view settings, automations, comments and database-to-page relationships are not reconstructed. Use the mapping wizard for typed columns and linked records. |
| Obsidian | Vault directory with `.obsidian` | Markdown, YAML frontmatter, supported wiki links, embeds, block references, callouts and attachments | Frontmatter is document content, not a typed schema. No plugin, query or theme execution. Review unresolved targets and skipped paths. |
| Evernote | ENEX | A page per note, converted ENML, tag text, dated metadata, source URL and decoded media | One destination notebook per export. No stack recreation, reminder engine or decryption of protected note sections. |
| OneNote | UTF-8 HTML or a ZIP of HTML and media | Editable converted content, folder hierarchy and included assets | No `.one` or `.onepkg` parser, exact free-form positioning, handwriting model or linked cloud content. |
| Trello | Board JSON | Table and grouped Kanban, checklist rows with parent links, descriptions, labels, members, dates, completion and archive flags | Members are text; attachments are URLs. No hosted downloads, rules, activity replay or empty-list restoration. |
| Anki | APKG | Basic, reversed and simple cloze questions become heading-based study cards in native decks; package media and tags transfer. Legacy and compressed formats have fixture coverage. | FSRS receives approximate scheduling, not review history. Review intervals seed stability; difficulty defaults to 5. Custom rendering, suspended/buried cards, nested clozes and complex scheduling are not supported. Separate unsupported cards first. |
| Google Sheets | CSV, TSV or XLSX download | Select worksheet, inspect stored values and map types | No live sync, recalculation, macros, conditional formatting or chart recreation. |
| Airtable | CSV export per table | Import the target first. On the source, choose **Link column to another database**, then the target and match field. | Exact matches only. No inferred schema from Airtable servers, reciprocal writes, attachment downloads or interface migration. |
| SQLite | Standalone `.db`, `.sqlite` or `.sqlite3` file | Table picker, foreign-key discovery and manual native relation reconstruction | One table at a time. Export a consistent snapshot, not a live WAL database. BLOBs become base64 text. No SQL views, triggers, indexes or stored queries are installed. |
| ZIP | Folder tree of Markdown, HTML, CSV and assets | New notebook, child documents and shared attachments | Does not recursively unpack nested archives. A notebook needs a convertible page. Original extensions and attachment paths may change. Hidden files, links and nested vaults follow the vault import rules. |

## Review and recovery

- Notebook imports create **unencrypted** notebooks and use shared assets. Do not use them for material that must remain encrypted. Database imports into an unlocked encrypted notebook use notebook-scoped storage. Source exports remain separate.
- Notebook analysis stages converted files and reviews counts before creation. Archive tables show records and duplicate counts. All duplicates are retained in archive tables. Late failures can leave a notebook marked incomplete. There is no whole-notebook rollback or unified notebook import ledger.
- New database imports detect duplicate rows and repeated source data. Confirm intentional duplicates explicitly. A profile saves names, types and title strategy after a successful import. Matching headers are required to reuse it.
- Open **Database import history** inside **Import as new database** for a new database receipt. **Review rollback** removes the imported rows only if the revision still matches. It keeps the document, views and fields. Existing database transfers use reviewed batch undo. Neither operation removes shared attachments or reverts unrelated workspace changes.
- Large UTF-8 delimited files are scanned as a stream and divided at complete records. Choose and review each part separately. The first row is reused as the header. For a single destination, create the first database and append subsequent parts to it. Parts do not form one atomic job. Duplicate detection does not span different parts.
- Table requests are limited to 8 MiB input and normalized data, 10,000 rows, 10,000 mapped writes, 500,000 input cells and 256 source columns. New databases allow up to 128 non-title fields. ZIP exports allow 50,000 entries, 2 GiB expanded, 512 MiB per file and 32 MiB per converted page. Anki collections are limited to 128 MiB and 10,000 cards. ENEX is read one note at a time; very large individual notes can require substantial memory.

The [HTTP/MCP contract](API-MCP-SURFACE.md) covers database mappings, saved profiles, creation receipts, review tokens and notebook tasks. Verification uses generated fixtures and disposable workspaces; it is not certification against every vendor export version.
