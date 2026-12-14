# Scribli Windows verification

This is a coverage map, not a claim that every workflow is complete. The Electron cases in `app/tests/electron/app-audit.spec.js` create temporary workspaces. The HTTP and MCP contracts and their client-specific names are in [API and MCP](API-MCP-SURFACE.md). The [database roadmap](DATABASE-ROADMAP.md) includes calculation benchmarks and their limits.

## Workflow coverage

| Area | Evidence to run or inspect | Boundary |
| --- | --- | --- |
| W | Native branch discussion, structural branch edits, reusable passages, writing layouts and Writing desk Electron cases | Branch approval remains local. Manuscript research sources are manuscript-scoped. |
| N | Notebook workspace, inbox, templates, removed notebook recovery, tasks and health Electron cases | Filing creates an independent document, not a synchronized copy. Restoration does not merge an occupied destination. |
| D1-D2 | Database schema, validation, bulk edit, presentation, saved columns, saved view queries and placement Electron cases; `TestViewColumnsPreserveNativeLayout`, `TestViewQueryPreservesSavedConditions`, `BenchmarkDatabaseRoundTrip` | Column metadata preservation covers table, calendar, gallery and kanban; desktop column reordering and visibility are checked in a table. Reviewed filters cover scalar fields. Tests compare native rendering, HTTP and MCP, including omitted settings, explicit clears, stale plans, sensitive text and byte-exact undo. Timings are not whole-window latency. |
| D3-D4 | Reciprocal replacements, linked totals, formulas; `TestRelationPairInterrupted`, `TestRelationPairStaleSource`, `BenchmarkLinkedTotals` | Computed template retrieval is not covered by the numeric benchmark. |
| D5-D7 | Memberships, hybrid collections, database formulas, dashboard and notebook tasks; `TestKeepEncryptedDatabaseHistory` | A database checkpoint does not capture linked documents. Named dashboard copies store rendered results, not a transaction across all native databases. |
| D8-D9 | Project timeline and record forms Electron cases; `TestRecurringCalendarBoundaries` | Tests cover reviewed scheduling and form edits, not every alternate layout. |
| D10 | Knowledge automations, record buttons and native schedule Electron cases; `TestScheduledKnowledgeRuns`, `TestEncryptedDatabaseBatchRecovery` | Activation checks, permission downgrade, encrypted receipts and undo. No cross-device distributed scheduler. |
| D11-D12 | Existing and new kit destinations, transfers, spatial views; `TestEncryptedKitResume`, `TestNewKitInterruptedAfterDocument`, `TestDatabaseTransferRoundTrip`, `TestDatabaseTransferSnapshots` | CSV/TSV formula results and record links are read-only snapshots, not a lossless relationship import. |
| D13 | Checkpoint recovery, stale proposals, keyboard navigation, `TestReceiptRecoveryRejectsCompetingEditsAndDamage`, `TestPrivateDatabaseCheckpointLocalSnapshot`, `TestS3CompetingPublication` | Local-folder, loopback WebDAV and S3 fixture transfers verify encrypted dashboard, checkpoint, execution receipts and recovery bytes on a second repository. Keyboard tests are not screen-reader certification. |
| E | Knowledge properties, capture history, OpenAI connector Electron cases; `TestDocumentConnectorNeverWidensScope`, `TestKnowledgeChannelParity` and `TestNativeToolsDeclareEffectMetadata` | Document-only consent excludes sibling notes, ancestor paths and embedded passages. Tool declarations and read/write classification are checked separately from behavior. Local connector tests do not call hosted OpenAI services. |
| F-G | Canvas styling, private Canvas branches, encrypted templates, notebook recovery inspection | Metadata inspection cannot establish password correctness or backup freshness. |
| H | Desktop correction and competing MCP rating, study history; `TestCheckedReviewAndCorrection`, `TestStudyChannelParity`, `TestStudyBackupRollbackAndLegacySync`, `TestStudyInterruptedSwitch`, `TestReviewFailurePreservesScheduleAndRetry` | Two repositories verify native schedule and log preservation over local-folder, loopback WebDAV and S3 fixture transfers. Checked reviews reject a queued stale answer after sync, not divergent offline histories already written on two devices. Shared decks do not support encrypted notebook content. |

The S3 tests run the actual SDK and Scribli sync client against a temporary path-style HTTP object store on loopback. A simulated competing write changes the remote pointer between the last check and publication, both for an empty bucket and an existing snapshot. The rejected upload must leave that pointer and local edits intact without publishing a sequence reference. These tests do not verify provider authentication, TLS, hosted services or backends without conditional writes.

`TestEncryptedCalendarRepositorySnapshot` creates a local repository index of an encrypted calendar, changes both live rows, and renders the saved database before and after a lock/unlock cycle. It checks the selected field, exact millisecond timestamps, missing dates, refusal while locked and unchanged live ciphertext. The historical calendar Electron case separately checks HTTP and MCP file history with a linked document. Neither test restores over a live workspace.

`TestHistoricalDatabaseSources` compares live and historical table, calendar, gallery and Kanban rows. A live preview resolves source IDs separately from record IDs. History keeps captured titles and links for unavailable sources and omits document-derived card covers instead of loading today's content. A live gallery and board render a nonempty cover from the same fixture. This does not reconstruct historical source documents or cross-database rollups.

`TestCapturedRelationshipVersions` verifies an encrypted snapshot total of 7 against a live edit to 42, then distinguishes missing file history from a captured zero. `TestHistoricalRollupReadback` checks MCP's unavailable, empty and zero states separately.

The `Database linked values and totals` Electron case omits the first of two linked tasks from file history. It compares the MCP and HTTP responses, then feeds the HTTP history response to a separate embedded table. The remaining label must point to the second task's ID and the incomplete sum must read **Unavailable**. The live total remains 12. This exercises the cell renderer, not navigation through the history search index.

The reusable passage Electron case saves a document containing one live passage and one historical pin, switches the pin to live, then opens **File history**. It checks that the original pin is still visible, that live text is not substituted, and that reading history leaves both documents unchanged. `TestCapturedPassagesAreInert` checks comparison rendering for a malformed pin, literal markup and an unrelated query.

`Snapshot viewer keeps captured passages separate from current placements` boots a temporary workspace with only local repository settings, before file-tree preferences exist. It creates a real snapshot, edits the source and switches the pin to live. It searches by document ID in **Data history**, opens the snapshot preview, checks both original placement IDs and compares the current source and destination bytes before and after preview. It does not restore the snapshot or use a remote provider.

The nested workspace kit Electron workflow installs Projects and Tasks under an existing document without changing its bytes. It rejects another notebook's parent, a removed parent selection and a stale parent title, then reopens an encrypted child after locking. `TestNewKitInterruptedAfterDocument` checks root and child recovery against a competing edit and verifies that resuming leaves the published document byte-for-byte intact.

## Reproducing the desktop run

For a Windows accessibility check, set `$env:SCRIBLI_TEST_UIA = "1"` for the `Database formulas preview live` case and unset it afterwards. This enables renderer accessibility for that test and uses Windows PowerShell UI Automation against only the launched Electron window. It checks distinct live and historical pivot button names, keyboard focusability, the Invoke action, calculation disclosure state before and after Enter, and the live-only record action. This does not exercise speech output in Narrator or NVDA.

Build the kernel with `fts5 sqlcipher` and the frontend with `pnpm build`. Package with `pnpm run dist --win --x64` in `app` using a fresh output directory. Keep publishing disabled. Use the packaged `win-unpacked\Scribli.exe` for smoke testing, **not** the installer. Run the following from the repository root with Playwright available, selecting the actual output directory:

```powershell
$env:SCRIBLI_TEST_EXECUTABLE = (Resolve-Path 'app\build\qa-isolated\win-unpacked\Scribli.exe').Path
$out = "output/playwright/desktop-$([guid]::NewGuid())"
try {
    npx playwright test --config app/tests/electron/playwright.config.js --global-timeout 900000 --reporter=list --trace off --output $out
} finally {
    Remove-Item Env:SCRIBLI_TEST_EXECUTABLE
}
```

The helper supplies separate workspace, configuration and Electron session directories and skips protocol registration. Without `SCRIBLI_TEST_EXECUTABLE` it runs the development Electron entrypoint. Check the launch log for `app is packaged [true]`. A successful unpacked run does not test installing, upgrading, uninstalling, signing or publishing.
