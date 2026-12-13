# Upstream intake - 2026-12-13

Scribli is based on SiYuan and remains AGPL-3.0 licensed. This intake adapts selected behavior rather than merging the parent. Baseline: Scribli 4.0.11 (`9c45512ffd`), SiYuan stable 3.9.0 (`b490d02338`), development 3.9.1-alpha.10 (`9c3cb7f81e`).

## Phase A - integrity

- Sync compares the remote reference and S3 sequence with the version read for the merge, verifies lease ownership before applying changes or publishing, and publishes the selected snapshot ID only after its dependencies. S3 conditional writes are adapted from [Dejavu](https://github.com/siyuan-note/dejavu/blob/f8cf7195a3/cloud/s3_conditional.go). The earlier non-overwrite change was partly reverted upstream; Scribli does not require WebDAV MOVE support.
- Existing immutable objects are reused rather than replaced. When an upload reports an existing object, sync checks its decoded contents before publishing. A conflicting file record or bad chunk stops publication; this is not a repair pass for older snapshots.
- Full manual sync displays local-only, remote-only and modified file counts before direction selection. Preview indexes local data and reads snapshot metadata from the configured provider, possibly populating the local metadata cache. It does not publish a snapshot or check out files. Confirmation rechecks both snapshot IDs. Provider 0 remains disabled.
- The file upload API holds a shared barrier through the data write and timestamp update. Pre-sync indexing takes the exclusive side. A conflict copy of a hidden notebook root becomes an ordinary visible document and is created before sorting.
- Editing stays unlocked while the title rename is pending or if it fails. Database drag-fill records the host document update and the previous cell values together for undo.
- SiYuan's single-document recovery optimization (`bc7e8007ab`) applies to a transaction source journal that Scribli does not have. The rich primary-key source reset (`7ad1225459`) depends on a richer cell format; revisit it when introducing that format.

WebDAV servers may ignore conditional PUT, and some S3-compatible providers reject conditional headers. Lease and reference checks reduce races but cannot guarantee atomic compare-and-swap on those backends. Preview counts use the repository's existing file comparison rules, not text diffs.

## Remaining phases

| Phase | Direction |
| --- | --- |
| B | Editor, tags, search, attachment cleanup rules, tables and navigation. |
| C | Document-level history comparisons, distinct from repository snapshot diffs. |
| D | Keep databases useful as organizers and extend them for dashboards, reporting and project management. Review chart views, independent calendar start/end fields and rich primary keys. |
| E | MCP results, pagination, write previews and provenance. Only new external connector approved: [ChatGPT and Codex](https://github.com/siyuan-note/siyuan/issues/21695). The parent maintains a [separate plugin](https://github.com/siyuan-note/siyuan-openai-plugin) for local HTTPS/MCP with per-workspace consent and revocation. Adapt to Scribli's local service, not a SiYuan account or hosted relay. No other new hosted connectors. |
| F | Canvas relationships, shapes and connector styling. |
| G | Compare encrypted-notebook recovery and lifecycle behavior without replacing Scribli's storage design. |
| H | Adopt the expanded flashcard system as a dedicated migration, preserving existing cards, schedules and history. Test backup, rollback and mixed-version sync behavior before enabling migration. |
