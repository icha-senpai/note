# Scribli databases - Phase D

Approved product direction, not a list of shipped features. The [earlier assessment](DATABASE-FEATURE-STATUS.md) records a mixed-document test, not the current capability inventory. D1 starts by checking the implementation against this plan.

## D13 measurements

Windows amd64, i7-14700KF, `go test -tags "fts5 sqlcipher" -p 1 ./model ./av -run "^$" -bench "Benchmark(ReportWeeklyPivot|DatabaseRoundTrip)$" -benchtime=3x -benchmem` from `inkwell`. These are short local samples, not performance guarantees. `BenchmarkReportWeeklyPivot` aggregates a year of dates by ISO week and checkbox state, checking record count and sum on each pass. It excludes file loading, cross-client transport and rendering.

| Rows | Pivot before | Pivot after | Allocated bytes/op before | Allocated bytes/op after |
| ---: | ---: | ---: | ---: | ---: |
| 1,000 | 0.76 ms | 0.51 ms | 807,658 | 300,930 |
| 10,000 | 7.15 ms | 4.91 ms | 6,487,021 | 1,735,864 |
| 50,000 | 42.32 ms | 32.32 ms | 29,393,349 | 6,950,560 |

Separate `BenchmarkDatabaseRoundTrip` sample for a native two-column table (parse, edit last text cell, save): 6.14 ms at 100 records, 10.31 ms at 1,000 and 41.77 ms at 10,000. This is not a benchmark of encrypted sync, relationships, formulas or interactive scrolling.

`go test -tags "fts5 sqlcipher" ./av -run "^TestRollup" -bench "^BenchmarkLinkedTotals$" -benchtime=3x -benchmem` compares numeric sums with three references per source record against an equally sized target column. On the same machine the linear lookup took 8.68 ms at 1,000 rows and 497.62 ms at 10,000; building and using a per-pass index took 5.83 ms and 56.79 ms. The 10,000-row index increased allocations from 27.38 to 27.82 MB per pass. It is discarded between passes, not stored in the database. This measures calculation, not end-to-end render time or computed template lookup.

## Product decisions

1. Build a complete local-first structured knowledge platform, not just the upstream chart and calendar improvements. Core workflows must work offline without an account, AI provider or hosted service.
2. Any ordinary document can participate in multiple databases without moving, importing or copying it. Preserve its identity, links, content and location. Distinguish shared document properties from fields specific to a database membership. Removing a membership or ceasing to match a live query must not delete the source.
3. Support both a dedicated database explorer and embedded document views. They address the same records; filters, layout and presentation can differ. Support managed collections, live queries and hybrid collections with editable local fields.
4. Embrace personal application building: custom record layouts, forms, buttons, automations, dashboards, reporting, project management and reusable multi-database workspace kits.
5. Support historical reporting, including changes to fields and relationships, point-in-time queries, trends and dashboard reconstruction. Make storage cost, retention and coverage visible and controllable. Missing history is unknown, not zero. Do not infer a continuous timeline from sparse snapshots.
6. Deliver full database capability coverage through the UI, HTTP API and MCP throughout Phase D. Do not defer database access to Phase E or depend on GUI automation.

## What counts as API and MCP compatibility

For every checkpoint, maintain a matrix of user workflows, Inkwell operations, HTTP contracts, MCP actions, permissions, tests and outstanding gaps. Include existing features, not just new ones. A workflow is complete when a client can discover the inputs, perform the operation and verify the result without manually copying internal IDs. MCP may combine several HTTP calls; it need not mirror route names or mouse gestures.

- **One implementation:** use shared Inkwell rules for queries, validation, calculations, permissions, conflict detection and persistence. Clients can configure and read back views, widgets and layouts without reproducing rendering code. Results include stable identifiers and typed values, not just rendered HTML.
- **Discovery and evolution:** expose supported operations, field types, options, relationships and schema versions. Preserve existing clients and saved data; test compatibility before changing contracts. Field renames must preserve references in formulas, views and automations.
- **Reads:** support equivalent filters, ordering, grouping, aggregation, pagination, drill-down and historical queries. Return underlying record references, coverage and actionable errors. Respect notebook isolation, locked data, existing MCP redaction and caller permissions.
- **Writes:** offer impact previews for destructive or bulk operations, detect stale revisions and prevent duplicate effects on retries. Distinguish unlinking from deleting. Document undo, partial failure and recovery behavior. Apply the same protections to agent-triggered automations as to manual actions.
- **Verification:** exercise the same fixtures across clients. Create through MCP, inspect through HTTP, edit in the UI and query back through MCP. Test reverse direction, reload, offline use, invalid inputs, stale writes, read-only access and locked notebooks. Update the [API and MCP surface](API-MCP-SURFACE.md) and tool effect metadata with each release.

## Delivery checkpoints

| Phase | Scope |
| --- | --- |
| D1 - Foundation | Inventory existing UI/API/MCP coverage, benchmark representative workloads, establish compatibility fixtures and decide identity, history capture and storage boundaries. Review upstream rich primary keys, per-entry icons, calendar start/end fields and editing fixes. |
| D2 - Editing | Creation and schema tools, richer field types, validation, safe conversions, bulk editing, keyboard workflows and conditional formatting. |
| D3 - Relationships | Reciprocal and self-relations, cardinality, relationship properties, hierarchy, lookups, rollups and dependency inspection. |
| D4 - Formulas | Typed expression language, autocomplete, live previews, stable references, cycle detection and incremental recalculation. |
| D5 - Live knowledge | Explorer, document properties, independent embedded views, live and hybrid sources, workspace tasks and source write-back rules. |
| D6 - Visualization | Charts, metrics, pivots, date grouping, drill-down, historical aggregation and comparison periods. |
| D7 - Dashboards | Resizable grids and document widgets, shared controls, cross-filtering, live reports and point-in-time views. |
| D8 - Projects | Timeline, Gantt, milestones, dependencies, recurring tasks, time tracking, workload and baseline comparisons. |
| D9 - Record experience | Custom pages, sections, tabs, forms, conditional visibility, related records and alternate opening modes. |
| D10 - Automation | Buttons, triggers, conditions, schedules, execution logs, dry runs, loop prevention and permissioned actions. |
| D11 - Templates | Starter collections and portable workspace kits with linked schemas, views, formulas, dashboards and automations. |
| D12 - Interoperability | Import mapping and export, portable definitions, Canvas, graph and location views, and cross-system workflows. |
| D13 - Hardening | End-to-end compatibility audit, performance, accessibility, encryption, sync, retention, recovery and regression testing. |

Integrity, historical capture, encryption and API/MCP coverage are ongoing requirements, not final-checkpoint tasks. Define capture semantics before adding new write paths. Historical dashboards need both the data and the definitions in effect at the requested time. Distinguish reconstructing a saved state from recalculating old data with today's rules.

## First proof

Use one ordinary document as a project in two collections. Link tasks, edit a task from an embedded view and verify the explorer and both programmatic clients agree. Rename a field without breaking a calculation. Compare the project's completion count before and after the edit, then remove a membership and verify that the document and its links survive. Run this scenario incrementally as the relevant checkpoints land.

The proposed storage approach keeps current document and database files authoritative and adds rebuildable local indexes where measurements justify them. This is a design candidate, not a migration decision. Historical events that cannot be reconstructed from those files are durable data, not disposable indexes. Decide their backup, sync, encryption, retention and recovery behavior before enabling capture.
