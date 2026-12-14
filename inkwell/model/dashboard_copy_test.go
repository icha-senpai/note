// Scribli - Refactor your thinking
// SPDX-License-Identifier: AGPL-3.0-or-later

package model

import (
	"bytes"
	"os"
	"path/filepath"
	"testing"

	"github.com/icha-senpai/note/inkwell/conf"
	"github.com/icha-senpai/note/inkwell/util"
	"github.com/icha-senpai/note/third_party/forks/lute/ast"
)

func TestPrivateDashboardCopy(t *testing.T) {
	f := setupFileOperationTest(t)
	Conf.Sync, Conf.Editor = conf.NewSync(), conf.NewEditor()
	cfg := f.box.GetConf()
	cfg.Encrypted = true
	if err := f.box.SaveConf(cfg); err != nil {
		t.Fatal(err)
	}
	box := f.box.ID
	setDEKForTest(box, bytes.Repeat([]byte{4}, 32))
	defer ClearDEK(box)
	id := ast.NewNodeID()
	s := &knowledgeState{revision: "prior", captures: map[string]*NotebookCapture{id: {Text: "Private passage"}},
		workspace: NotebookWorkspace{Layout: "list", Widgets: []DashboardWidget{{ID: ast.NewNodeID(), Name: "Private title", Object: id}}}}
	req := KnowledgeRequest{Action: "preview_dashboard", Notebook: box, CheckpointName: "Private copy"}
	preview, err := s.dashboardCopy(req, "mcp")
	if err != nil {
		t.Fatal(err)
	}
	req.Action, req.Plan = "save_dashboard", preview.Plan
	s.captures[id].Text = "Changed"
	if _, err = s.dashboardCopy(req, "mcp"); err == nil {
		t.Fatal("stale excerpt accepted")
	}
	s.captures[id].Text = "Private passage"
	if _, err = s.dashboardCopy(req, "http"); err == nil {
		t.Fatal("another channel reused the plan")
	}
	save, err := s.dashboardCopy(req, "mcp")
	if err != nil {
		t.Fatal(err)
	}
	retry, err := s.dashboardCopy(req, "mcp")
	if err != nil || retry.DashboardCopy.Created != save.DashboardCopy.Created {
		t.Fatal("retry created a second checkpoint", err)
	}
	s.workspace = NotebookWorkspace{}
	s.captures = nil
	read := KnowledgeRequest{Action: "dashboard", Notebook: box, Dashboard: DashboardControls{Copy: save.DashboardCopy.ID}}
	restored, err := s.dashboardCopy(read, "http")
	if err != nil || restored.Workspace.Layout != "list" || restored.Widgets[0].Excerpt != "Private passage" {
		t.Fatal("replay relied on live content", err)
	}
	file := filepath.Join(util.DataDir, box, "storage", "dashboard-checkpoints", save.DashboardCopy.ID+".dashboard")
	data, err := os.ReadFile(file)
	if err != nil || bytes.Contains(data, []byte("Private")) {
		t.Fatal("unencrypted copy", err)
	}
	ClearDEK(box)
	if _, err = s.dashboardCopy(read, "http"); err == nil {
		t.Fatal("locked checkpoint readable")
	}
	setDEKForTest(box, bytes.Repeat([]byte{4}, 32))
	data[len(data)-1] ^= 1
	if err = os.WriteFile(file, data, 0600); err != nil {
		t.Fatal(err)
	}
	if _, err = s.dashboardCopy(read, "http"); err == nil {
		t.Fatal("corrupt checkpoint accepted")
	}
	list := KnowledgeRequest{Action: "dashboard_copies", Notebook: box}
	fast, err := s.dashboardCopy(list, "mcp")
	if err != nil || len(fast.DashboardCopies) != 1 || fast.DashboardCopies[0].Verified {
		t.Fatal("header listing claimed verified content", err)
	}
	list.VerifyCopies = true
	checked, err := s.dashboardCopy(list, "mcp")
	if err != nil || len(checked.DashboardCopies) != 0 || checked.DamagedCopies != 1 || len(checked.DamagedCopyIDs) != 1 || checked.DamagedCopyIDs[0] != save.DashboardCopy.ID {
		t.Fatal("body corruption not reported", checked, err)
	}
	access := KnowledgeAccess{HTTP: "read", MCP: "edit"}
	if access.allows("mcp", "save_dashboard") || access.allows("http", "save_dashboard") || !access.allows("http", "dashboard_copies") {
		t.Fatal("wrong checkpoint permissions")
	}
}
