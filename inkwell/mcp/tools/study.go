// Scribli - Refactor your thinking
// SPDX-License-Identifier: AGPL-3.0-or-later

package tools

import (
	"encoding/json"

	"github.com/icha-senpai/note/inkwell/model"
)

func init() {
	register(&Tool{
		Name: "study", Title: "Study history",
		Description: "Inspect local FSRS decks, review history and schedules, submit a checked rating, or manage backups and migration. No source text. Inventory counts include unavailable cards and unlinked reviews; details require available non-encrypted sources.",
		InputSchema: ToolSchema{Type: "object", Required: []string{"action"}, Properties: map[string]Property{
			"action":           {Type: "string", Enum: []string{"inventory", "cards", "history", "review", "backup", "backups", "preview_restore", "restore", "preview_merge", "merge", "preview_reset", "reset", "activity", "preview_migration", "migrate", "preview_rollback", "rollback_migration", "refresh_index"}},
			"schedules":        {Type: "string", Enum: []string{"live", "backup"}, Description: "preview_merge: choose which collection's schedules to keep, supply backupID and current revision. merge: repeat all three with the preview plan. Combines unique reviews, keeps live deck metadata, saves the previous generation. Conflicting review IDs block merge."},
			"scheduleRevision": {Type: "string", Description: "review: required per-card revision from cards. Send deckID, cardID and rating, not collection revision. Reload cards if changed."},
			"rating":           {Type: "integer", Description: "review: record the user's rating: 1 Again, 2 Hard, 3 Good, 4 Easy."},
			"days":             {Type: "integer", Description: "activity: 1-90 days of past reviews and scheduled future workload, including today. Defaults to 14."},
			"name":             {Type: "string", Description: "backup: local copy name. Supply current inventory revision."},
			"backupID":         {Type: "string", Description: "preview_restore: select from backups, supply current revision. Restore replaces all schedules, deck metadata and history, retaining the previous files locally."},
			"plan":             {Type: "string", Description: "restore: repeat backupID and revision with the plan from preview_restore. reset: repeat cardID, deckID and revision with the plan from preview_reset. Reset backs up study files and restarts that schedule without unlinking history."},
			"deckID":           {Type: "string", Description: "Optional deck filter on cards and history."},
			"sourceID":         {Type: "string", Description: "Filter cards, history or activity by the current notebook, document or block ID. Deck counts remain global. Encrypted sources are excluded."},
			"sourceScan":       {Type: "string", Description: "For source-filtered pages after page one, repeat sourceScan and revision. Refresh if source membership changed."},
			"cardID":           {Type: "string", Description: "Optional card filter on cards and history."},
			"page":             {Type: "integer", Description: "1-based, 50 rows per page. Pass nextPage with revision."},
			"revision":         {Type: "string", Description: "Reject changed native files. Use activity revision with preview_migration or preview_rollback, then repeat revision with returned plan for migrate or rollback_migration. refresh_index rebuilds the local index only."},
		}},
		OutputSchema: structuredOutputSchema(), EffectScope: EffectScopeLocal,
		ActionEffects: mergeEffectMaps(effectMap(ToolEffects{LocalRead: true}, "inventory", "cards", "history", "backups", "preview_restore", "preview_merge", "preview_reset", "activity", "preview_migration", "preview_rollback"), effectMap(ToolEffects{LocalWrite: true}, "review", "backup", "restore", "merge", "reset", "migrate", "rollback_migration", "refresh_index")),
		Handler:       studyHandler,
	})
}

func studyHandler(args map[string]any) (CallToolResult, error) {
	raw, err := json.Marshal(args)
	var req model.StudyRequest
	if err != nil || json.Unmarshal(raw, &req) != nil {
		return errorResult("invalid study request"), nil
	}
	data, err := model.Study(req)
	if err != nil {
		return errorResult(err.Error()), nil
	}
	for _, d := range data.Decks {
		d.Name = redactSensitiveText(d.Name)
	}
	for i := range data.Backups {
		data.Backups[i].Name = redactSensitiveText(data.Backups[i].Name)
	}
	for _, b := range []*model.StudyBackup{data.Backup, data.Previous} {
		if b != nil {
			b.Name = redactSensitiveText(b.Name)
		}
	}
	raw, err = json.Marshal(data)
	var out map[string]any
	if err != nil || json.Unmarshal(raw, &out) != nil {
		return errorResult("cannot encode study results"), nil
	}
	return structuredTextResult("study "+req.Action, out), nil
}
