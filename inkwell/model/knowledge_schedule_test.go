// Scribli - Refactor your thinking
// SPDX-License-Identifier: AGPL-3.0-or-later

package model

import (
	"testing"
	"time"

	"github.com/icha-senpai/note/inkwell/conf"
)

func TestScheduledKnowledgeRuns(t *testing.T) {
	f := setupFileOperationTest(t)
	Conf.Sync = conf.NewSync()
	req := KnowledgeRequest{Notebook: f.box.ID, Revision: "initial"}
	call := func(action string) *KnowledgeResult {
		t.Helper()
		req.Action = action
		out, err := Knowledge(req, "mcp")
		if err != nil {
			t.Fatal(action, err)
		}
		req.Revision = out.Revision
		return out
	}
	req.Field = KnowledgeField{Name: "Ready", Type: "boolean"}
	flag := call("define").Fields[0]
	req.Field = KnowledgeField{}
	req.Collection = &KnowledgeCollection{Name: "Review", Query: KnowledgeQuery{Kind: "document"}}
	c := call("collection").Collections[0]
	start := time.Date(2030, 4, 2, 1, 0, 0, 0, time.UTC)
	req.Rule = &KnowledgeRule{Name: "Morning", Trigger: "schedule", Start: start.Format(time.RFC3339), EveryMinutes: 60, CollectionID: c.ID, Field: flag.ID, Value: false, Disabled: true}
	rule := call("rule").Rules[0]
	req.RuleID = rule.ID
	rule.Disabled = false
	req.Rule = &rule
	if _, err := Knowledge(req, "mcp"); err == nil {
		t.Fatal("activated without review")
	}
	req.Plan = call("preview_run").Plan
	call("rule")
	tick := func(now time.Time) {
		t.Helper()
		if err := runNotebookSchedules(f.box.ID, now); err != nil {
			t.Fatal(err)
		}
	}
	tick(start.Add(-time.Second))
	if len(call("runs").Runs) != 0 {
		t.Fatal("early execution")
	}
	tick(start.Add(3 * time.Hour))
	tick(start.Add(3*time.Hour + time.Minute))
	runs := call("runs").Runs
	if len(runs) != 1 || len(runs[0].Changes) != 2 || runs[0].Trigger != "schedule" || runs[0].Source != "mcp" {
		t.Fatal(runs)
	}
	req.Object = f.sourceID
	if call("get").Objects[0].Properties[flag.ID] != false {
		t.Fatal("missing explicit false")
	}
	req.RunID = runs[0].ID
	req.Plan = call("preview_run").Plan
	call("run")
	tick(start.Add(3*time.Hour + 2*time.Minute))
	if len(call("runs").Runs) != 2 {
		t.Fatal("undo repeated the interval")
	}
	_, err := Knowledge(KnowledgeRequest{Action: "access", Notebook: f.box.ID, Revision: req.Revision, Access: &KnowledgeAccess{HTTP: "manage", MCP: "read"}}, "local-ui")
	if err != nil {
		t.Fatal(err)
	}
	tick(start.Add(4 * time.Hour))
	if len(call("runs").Runs) != 2 {
		t.Fatal("executed after permission revocation")
	}
}
