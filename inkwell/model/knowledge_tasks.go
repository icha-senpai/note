// Scribli - Refactor your thinking
// SPDX-License-Identifier: AGPL-3.0-or-later

package model

import (
	"encoding/json"
	"errors"
	"slices"
	"strings"

	"github.com/icha-senpai/note/inkwell/treenode"
	"github.com/icha-senpai/note/third_party/forks/lute/ast"
)

type WorkspaceTask struct {
	ID       string `json:"id"`
	Document string `json:"document"`
	Path     string `json:"path"`
	Title    string `json:"title"`
	Marker   string `json:"marker"`
	State    string `json:"state"`
	Revision string `json:"revision"`
}

func taskFromNode(n *ast.Node, bt *treenode.BlockTree) (WorkspaceTask, *ast.Node) {
	if n == nil || n.Type != ast.NodeListItem || n.ListData == nil || n.ListData.Typ != 3 || !ast.IsNodeIDPattern(n.ID) {
		return WorkspaceTask{}, nil
	}
	marker := n.ChildByType(ast.NodeTaskListItemMarker)
	if marker == nil {
		return WorkspaceTask{}, nil
	}
	t := WorkspaceTask{ID: n.ID, Document: bt.RootID, Path: bt.HPath, Marker: marker.EffectiveTaskListItemMarker()}
	if p := n.ChildByType(ast.NodeParagraph); p != nil {
		t.Title = strings.TrimSpace(p.Text())
	}
	switch t.Marker {
	case " ":
		t.State = "open"
	case "X":
		t.State = "done"
	default:
		t.State = "custom"
	}
	raw, _ := json.Marshal([]string{bt.BoxID, t.Document, t.ID, t.Marker, t.Title, n.IALAttr("updated")})
	t.Revision = resourceHash(raw)
	return t, marker
}

func workspaceTasks(req KnowledgeRequest, result *KnowledgeResult) error {
	if req.At != "" || req.Page < 0 || req.Page > 1000000 || !slices.Contains([]string{"", "open", "done", "custom"}, req.TaskState) {
		return errors.New("select a current task state and page")
	}
	if req.Document != "" && !ast.IsNodeIDPattern(req.Document) {
		return ErrInvalidID
	}
	candidates := map[string]bool{}
	var docs []*treenode.BlockTree
	for _, bt := range treenode.GetBlockTreesByBoxID(req.Notebook) {
		if bt.BoxID != req.Notebook || req.Document != "" && req.Document != bt.RootID {
			continue
		}
		if bt.Type == "i" {
			candidates[bt.RootID] = true
		}
		if bt.RootID == bt.ID {
			docs = append(docs, bt)
		}
	}
	slices.SortFunc(docs, func(a, b *treenode.BlockTree) int { return strings.Compare(a.HPath+a.ID, b.HPath+b.ID) })
	term := strings.ToLower(strings.TrimSpace(req.Search))
	start := max(req.Page-1, 0) * 100
	for _, bt := range docs {
		if !candidates[bt.ID] {
			continue
		}
		delete(candidates, bt.ID)
		raw, err := readCurrentDocVersionDataLocked(bt)
		if err != nil {
			return err
		}
		tree, err := parseDocVersionTree(raw, bt.ID)
		if err != nil {
			return err
		}
		ast.Walk(tree.Root, func(n *ast.Node, enter bool) ast.WalkStatus {
			if !enter {
				return ast.WalkContinue
			}
			task, marker := taskFromNode(n, bt)
			if marker == nil || req.TaskState != "" && task.State != req.TaskState || term != "" && !strings.Contains(strings.ToLower(task.Title+" "+task.Path), term) {
				return ast.WalkContinue
			}
			if result.Total >= start && len(result.Tasks) < 100 {
				result.Tasks = append(result.Tasks, task)
			}
			result.Total++
			return ast.WalkContinue
		})
	}
	if len(candidates) > 0 {
		return ErrTreeNotFound
	}
	return nil
}

type taskWrite struct {
	box, id, revision, state string
	result                   WorkspaceTask
}

// Compare the actual task inside the transaction, then edit just its
// marker. Replacing a stale list item's DOM could also replace child tasks.
func (tx *Transaction) applyTaskWrite(w *taskWrite) error {
	bt := treenode.GetBlockTreeInBox(w.id, w.box)
	if bt == nil || bt.BoxID != w.box {
		return ErrBlockNotFound
	}
	tree, err := tx.loadTreeByBlockTree(bt)
	if err != nil {
		return err
	}
	if tree.Box != w.box || tree.ID != bt.RootID {
		return ErrBlockNotFound
	}
	node := treenode.GetNodeInTree(tree, w.id)
	task, marker := taskFromNode(node, bt)
	if marker == nil || task.Revision != w.revision {
		return errors.New("task changed; refresh before saving")
	}
	if task.State == "custom" || task.State == w.state {
		return errors.New("select an open or completed task to change")
	}
	next := byte(' ')
	if w.state == "done" {
		next = 'X'
	}
	marker.ReviveFromMarker(next)
	treenode.RefreshUpdated(node)
	tx.writeTree(tree)
	w.result, _ = taskFromNode(node, bt)
	return nil
}

func writeWorkspaceTask(req KnowledgeRequest, result *KnowledgeResult) error {
	if !ast.IsNodeIDPattern(req.Object) || req.Revision == "" || req.TaskState != "open" && req.TaskState != "done" {
		return errors.New("provide a task ID, task revision and desired open or done state")
	}
	w := &taskWrite{box: req.Notebook, id: req.Object, revision: req.Revision, state: req.TaskState}
	FlushTxQueue()
	tx := &Transaction{taskWrite: w}
	if err := PerformTxSync(tx); err != nil {
		return err
	}
	if w.result.ID == "" || tx.state.Load() != 2 {
		return errors.New("task was not saved")
	}
	ReloadProtyle(w.result.Document)
	result.Tasks = []WorkspaceTask{w.result}
	result.Total = 1
	return nil
}
