# Scribli release acceptance

Reconciled 2026-12-14 against the working tree. This is a checklist, not a percentage or a new test run. Sources: [approved knowledge scope](KNOWLEDGE-ROADMAP.md), [database checkpoints and first proof](DATABASE-ROADMAP.md), [client contracts](API-MCP-SURFACE.md), [encryption boundaries](ENCRYPTED-NOTEBOOK.md) and [recorded results](INTEGRATED-VERIFICATION.md). Earlier feature assessments and idea lists are not additional release requirements.

**Verified** means a recorded run covers the named behavior, not that the current candidate passed regression. **Evidence** means code and tests exist but the named scenario needs proof. **Partial** means a specific behavior is incomplete. **Missing** means no supported workflow was found for that requirement. **External** requires a client or environment outside the local fixture. Tests below are named by Go symbol or Electron title fragment in `app/tests/electron/app-audit.spec.js`.

## Work remaining, in order

Each open item has a pass condition. Record the fixture, build, command, outcome and remaining limits in [verification](INTEGRATED-VERIFICATION.md) before checking it off. Use disposable workspaces, not personal data. No deletion of real data is authorized by this checklist.

- [x] A1 **Verified - Canvas deletion.** Checked under notebook and file locks, including failed insertion cleanup. Stale competing bytes survive, one concurrent writer wins, and locked private deletion is rejected.
- [x] A2 **Verified - destructive database changes.** Explorer and cleanup settings use reviewed HTTP operations. MCP field, multiple membership and cleanup actions require a plan. Stale, replay, newly referenced, paired fields and source-preservation cases passed. Legacy routes are described in the API contract.
- [x] A3 **Verified - named checkpoint retention control.** Explicit retirement to local history, with alias-aware preview, verified payloads, encrypted history and no automatic expiry of active checkpoints.
- [x] A4 **Verified - database first proof.** Two memberships, linked task, embedded completion, changed totals, renamed formula input, explorer/HTTP/MCP agreement and original reference after unlink in one fixture.
- [x] A5 **Verified - notebook and writing continuity.** Encrypted rename, close, locked refusal, reopen, dashboard, panel, branch navigation, child template, layout override, original block and independent live/pinned text with health scan.
- [x] A6 **Verified - record and project views.** Inline, dialog and wide forms, related record, conditional and required fields, stale layout and saved project reopen with workload, milestone, recurrence, baseline and time history.
- [x] A7 **Verified - combined recovery.** Isolated real checkout with private database, frozen dashboard, Canvas, journal and branch checkpoint; competing generation and interrupted checkout are separate fault fixtures.
- [x] A8 **Verified - study compatibility boundary.** Earlier qa-inkwell snapshots read correctly. That build rejects new file IDs without changing either device's native study files or the shared repository. Upgrade all devices before sharing new study snapshots.
- [x] A9 **Verified - D13 accessibility and scale.** Native pivot UI Automation, keyboard return from retry and historical drill-down, and measured formula, linked total and pivot workloads. Not speech-output certification.
- [x] A10 **Verified - OpenAI client.** Installed Codex CLI 0.178.0-alpha.5 app-server exercised full discovery, create/edit/read, scoped search/fetch, digest and live revocation in isolated ephemeral threads. No hosted ChatGPT test.

## Requirement map

### Writing and notebooks

| ID | Assessment | Evidence and boundary |
| --- | --- | --- |
| W1 Native and semantic editing | Verified | `Native branch discussion`, nested quote moves and `Knowledge type preview` cover identity and metadata. |
| W2 Reusable and versioned passages | Verified | `Reusable passage placement`, `Snapshot viewer`, `TestCapturedPassagesAreInert` and `TestPinnedVersionSurvivesOnlyMatchingPassage`; combined lifecycle A5. |
| W3 Layouts | Verified | `Writing layouts inherit` and `TestEditorLayoutProjection`; native Full width takes precedence. |
| W4 Long-form, research and proofs | Verified | Three Writing desk cases cover citations, edition restore and local proof assets. Physical printing was not tested. |
| W5 Branches and review | Verified | `TestSelectedBranchSuggestions`, visual drafts, encrypted checkpoints and resource forks. Approval stays local. |
| W6 Selective restoration | Verified | `Selective history stages` checks snapshot/file text, unrelated edits and current metadata. Recovered deleted passages get fresh IDs. |
| N1 Homes, appearance, shortcuts, collections and panels | Verified | `Notebook workspace opens`, `TestNotebookWorkspaceRestore`, `knowledge_workspace.go` and A5. |
| N2 Inbox, filing, tasks and templates | Verified | Capture inbox, interrupted filing, checklist and encrypted template cases. Filed documents are independent. |
| N3 Health and removal recovery | Verified | `Notebook health detects` and `Removed notebook recovery` exercise changed scans, reviewed restoration, collisions and original IDs. |
| N4 Lifecycle transitions | Verified | A5 and A7 complement notebook removal and recovery cases. |

### Databases

| ID | Assessment | Evidence and boundary |
| --- | --- | --- |
| D1 Foundation | Verified | `database_catalog.go`, membership identity, native layout fixtures, roadmap benchmarks and A4. |
| D2 Editing | Verified | Schema conversion, validation, presentation, bulk undo, columns, saved queries and A2. |
| D3 Relationships | Verified | Reciprocal/self replacements, `TestRelationPairInterrupted`, `TestRelationPairStaleSource`, linked values and historical rollups. See `database_links.go` for edge identity. |
| D4 Formulas | Verified | `TestIncrementalDatabaseFormulas`, `Database formulas preview live` and `databaseCatalog.ts` suggestions. Last public revision reuse is not a persistent, cross-database cache. |
| D5 Live knowledge | Verified | Independent placements, hybrid overrides, shared source properties and A4 membership removal. |
| D6 Reporting | Verified | Timestamp pivots, historical calendar and linked totals distinguish missing, empty and zero. Sparse captures are not a continuous timeline. |
| D7 Dashboards | Verified | `Dashboard pins reports` and `TestPrivateDashboardCopy` cover grid settings, peer filters, historical definitions and frozen result integrity. Not a distributed snapshot. |
| D8 Projects | Verified | `Project timeline reviews`, `TestRecurringCalendarBoundaries`, `databaseProject.ts` and `knowledge_time.go`; A6. |
| D9 Record experience | Verified | `Record forms preserve` covers conditional fields, stale layouts and three modes. A6. |
| D10 Automation | Verified | `Native schedules require`, `Knowledge automations preview`, `TestScheduledKnowledgeRuns` and encrypted receipt recovery. No distributed scheduler. |
| D11 Templates | Verified | Three Workspace kits cases, `TestEncryptedKitResume` and `TestNewKitInterruptedAfterDocument` cover remapping and resumed creation, not copying source records. |
| D12 Interoperability | Verified | `TestDatabaseTransferRoundTrip`, `TestDatabaseTransferSnapshots`, spatial and Canvas workflows. Exported formula and link snapshots are not editable relationship imports. |
| D13 Hardening | Verified | `TestRebuildEncryptedCheckpointFromHistory`, `TestReceiptRecoveryRejectsCompetingEditsAndDamage`, `TestS3CompetingPublication`, provider fixtures and A3, A7, A9. |

### Clients, Canvas, encryption and study

| ID | Assessment | Evidence and boundary |
| --- | --- | --- |
| E1 HTTP/MCP contracts and provenance | Verified | `TestKnowledgeChannelParity`, `TestNativeToolsDeclareEffectMetadata`, property history and exact Markdown digest checks. Tool metadata is not proof of every action; see A2 and A4. |
| E2 Full and scoped OpenAI connections | Verified | Electron compared full catalogs, created/edited over the connector and read back over general MCP. `TestFullMCPDesktopConsent` checks downgrade. Existing document/notebook grants stay read-only. |
| E3 Actual client | Verified | A10. Full MCP means parity with `/mcp`, not every HTTP route. |
| F1 Board and connected workflows | Verified | Desktop audit, spatial, connector, private branch and 102-record picker cases include reopen, stale selection, original navigation and competing saves. |
| F2 Board lifecycle | Verified | A1 covers deletion separately from compare-and-save. |
| G1 Encryption and recovery | Verified | `TestRecoveryInspectionDoesNotRepairOrUnlock`, `TestPrivateDatabaseCheckpointLocalSnapshot`, encrypted transfers and A7. Metadata inspection alone cannot prove recovery. |
| H1 Review, backup and reconciliation | Verified | Rating correction, activity, migration, `TestStudyInterruptedSwitch`, `TestStudyOfflineReconciliation` and divergent review tests. WebDAV used manual download; folder and S3 used automatic sync. |
| H2 Older clients | Verified | `TestStudySnapshotCompatibility` covers object IDs; A8 verifies actual older-client refusal, not two-way support. |

Documented boundaries, not completed features: native deck administration is not in the MCP `study` tool; encrypted sources are excluded from shared decks; encrypted global tags/bookmarks are unsupported. See [parity boundaries](API-MCP-SURFACE.md#parity-boundaries) and [encrypted limitations](ENCRYPTED-NOTEBOOK.md#14-feature-limitations). Do not silently expand these into global plaintext storage or label them as verified parity. No document-format migration or upstream intake is planned here.

## Release gates

- [x] R1 A1-A10 have focused evidence including the explicit older-client refusal boundary. Full regression is now eligible.
- [x] R2 Full tagged Inkwell and Dejavu suites passed, 144/144 Node tests, TypeScript, ESLint (12 warnings, no errors) and all four production builds. See [candidate results](INTEGRATED-VERIFICATION.md#qa-acceptance---windows-x64-4011).
- [x] R3 Development Electron audit: 61/61 in 4.7 minutes, including the separate SDK and installed Codex clients.
- [x] R4 Windows x64 `qa-acceptance`: 61/61 packaged workflows in 5.1 minutes. Launcher, local startup with sync disabled, prior workspace copy, hashes and metadata verified. Installer unsigned and not run; no publishing.
