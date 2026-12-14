package model

import (
	"crypto/rand"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/icha-senpai/note/inkwell/util"
	"github.com/icha-senpai/note/third_party/forks/filelock"
	"github.com/icha-senpai/note/third_party/forks/gulu"
	"github.com/icha-senpai/note/third_party/forks/lute/ast"
	"github.com/icha-senpai/note/third_party/forks/lute/parse"
)

type BranchRequest struct {
	Version     *DocVersionRef     `json:"version,omitempty"`
	Discussion  *EditorialRequest  `json:"discussion"`
	Block       string             `json:"block"`
	Resource    BranchResourceRef  `json:"resource"`
	Checkpoint  string             `json:"checkpoint"`
	Snapshot    string             `json:"snapshot"`
	Source      string             `json:"-"`
	Document    string             `json:"document"`
	Notebook    string             `json:"notebook"`
	Branch      string             `json:"branch"`
	Name        string             `json:"name"`
	Revision    string             `json:"revision"`
	Edits       []BranchEdit       `json:"edits"`
	Selected    []string           `json:"selected"`
	Resolutions []BranchResolution `json:"resolutions"`
}

type BranchEdit struct {
	Resource *BranchResourceEdit `json:"resource"`
	ClientID string              `json:"clientID"`
	Target   string              `json:"target"`
	ID       string              `json:"id"`
	Text     *string             `json:"text"`
	Action   string              `json:"action"`
	After    string              `json:"after"`
	Format   string              `json:"format"`
}

type BranchResolution struct {
	Signature string  `json:"signature"`
	After     string  `json:"after"`
	Format    string  `json:"format"`
	ID        string  `json:"id"`
	Choice    string  `json:"choice"`
	Current   *string `json:"current"`
	Text      *string `json:"text"`
}

type branchBlock struct {
	Target     string `json:"target,omitempty"`
	ID         string `json:"id"`
	Base       string `json:"base"`
	Proposed   string `json:"proposed"`
	Kind       string `json:"kind"`
	Format     string `json:"format,omitempty"`
	Action     string `json:"action,omitempty"`
	After      string `json:"after,omitempty"`
	Previous   string `json:"previous,omitempty"`
	Parent     string `json:"parent,omitempty"`
	BaseFormat string `json:"baseFormat,omitempty"`
	Signature  string `json:"signature,omitempty"`
}

type documentBranch struct {
	Threads   map[string][]BranchThread `json:"threads,omitempty"`
	Resources map[string]branchCopies   `json:"resources,omitempty"`
	Activity  []BranchEvent             `json:"activity,omitempty"`
	ID        string                    `json:"id"`
	Name      string                    `json:"name"`
	Revision  string                    `json:"revision"`
	Blocks    []branchBlock             `json:"blocks"`
	Archived  bool                      `json:"archived,omitempty"`
	Requested []string                  `json:"requested,omitempty"`
}

type BranchEvent struct {
	At       time.Time `json:"at"`
	Source   string    `json:"source"`
	Action   string    `json:"action"`
	Revision string    `json:"revision"`
	Blocks   []string  `json:"blocks,omitempty"`
	From     string    `json:"from,omitempty"`
}

func (b *documentBranch) record(action string, req BranchRequest) {
	source := req.Source
	if source == "" {
		source = "kernel"
	}
	event := BranchEvent{At: time.Now().UTC(), Source: source, Action: action, Revision: b.Revision}
	switch action {
	case "create":
		if req.Version != nil {
			event.Action, event.From = "history", req.Revision
			event.Blocks = slices.Clone(req.Selected)
		}
	case "discuss":
		event.Blocks = []string{req.Block}
	case "duplicate":
		event.From = req.Branch
	case "recover":
		event.From = req.Checkpoint
	case "request", "approve":
		event.Blocks = slices.Clone(req.Selected)
	case "resolve":
		for _, r := range req.Resolutions {
			event.Blocks = append(event.Blocks, r.ID)
		}
	case "save":
		for _, edit := range req.Edits {
			if edit.ID != "" {
				event.Blocks = append(event.Blocks, edit.ID)
			}
		}
	}
	b.Activity = append(b.Activity, event)
}

type BranchReview struct {
	Threads []BranchThread `json:"threads,omitempty"`
	branchBlock
	Resources        []BranchResourceRef `json:"resources,omitempty"`
	Fork             *BranchResourceRef  `json:"fork,omitempty"`
	ForkHash         string              `json:"forkHash,omitempty"`
	Forks            []BranchFork        `json:"forks,omitempty"`
	copies           branchCopies
	CurrentParent    string `json:"currentParent,omitempty"`
	Current          string `json:"current"`
	State            string `json:"state"`
	CurrentFormat    string `json:"currentFormat,omitempty"`
	CurrentPrevious  string `json:"currentPrevious,omitempty"`
	CurrentSignature string `json:"currentSignature,omitempty"`
}

type BranchResult struct {
	Resource    *BranchResourceReview `json:"resource,omitempty"`
	Checkpoint  string                `json:"checkpoint,omitempty"`
	Checkpoints []BranchCheckpoint    `json:"checkpoints"`
	Activity    []BranchEvent         `json:"activity,omitempty"`
	Reviews     map[string]int        `json:"reviews"`
	Branches    map[string]string     `json:"branches"`
	Branch      string                `json:"branch"`
	Revision    string                `json:"revision"`
	Blocks      []BranchReview        `json:"blocks"`
	Archived    map[string]bool       `json:"archived"`
	Requested   []string              `json:"requested"`
}

var branchLock sync.Mutex

// Keep the native tree authoritative. Never round-trip unsupported content through plain text.
func branchText(n *ast.Node) (string, bool) {
	if n == nil || (n.Type != ast.NodeParagraph && n.Type != ast.NodeHeading) || !ast.IsNodeIDPattern(n.ID) {
		return "", false
	}
	child := n.FirstChild
	if child == nil {
		return "", true
	}
	if child.Next != nil || len(child.KramdownIAL) != 0 {
		return "", false
	}
	if child.Type == ast.NodeText {
		return string(child.Tokens), true
	}
	if child.Type == ast.NodeTextMark && child.TextMarkType == "text" {
		return child.TextMarkTextContent, true
	}
	return "", false
}

func branchKind(n *ast.Node) string {
	return fmt.Sprintf("%s:%d", n.Type.String(), n.HeadingLevel)
}

func reviewBranch(b *documentBranch, tree *parse.Tree) []BranchReview {
	refs := map[string][]BranchResourceRef{}
	ast.Walk(tree.Root, func(n *ast.Node, enter bool) ast.WalkStatus {
		if enter && n.ID != "" && n.IsBlock() {
			refs[n.ID] = branchReferences(n)
		}
		return ast.WalkContinue
	})
	nodes := map[string]branchBlock{}
	for _, current := range captureBranch(tree) {
		nodes[current.ID] = current
	}
	rows := make([]BranchReview, 0, len(b.Blocks))
	insertions := map[string]string{}
	for _, block := range b.Blocks {
		if block.Action == "insert" {
			insertions[block.ID] = block.Target
		}
	}
	for _, block := range b.Blocks {
		live, ok := nodes[block.ID]
		current := live.Base
		state := "unchanged"
		changed := current != block.Base || live.Kind != block.Kind || (block.Signature != "" && live.Signature != block.Signature) ||
			(block.Parent != "" && live.Parent != block.Parent)
		anchor, found := nodes[block.After]
		target := block.Target
		if target == "" {
			target = tree.Root.ID
		}
		_, hasParent := nodes[target]
		missingAnchor := (target != tree.Root.ID && !hasParent) || (block.After != "" && (!found || anchor.Parent != target))
		if parent, exists := insertions[block.After]; exists && !found && block.Action == "insert" {
			if parent == "" {
				parent = tree.Root.ID
			}
			missingAnchor = parent != target || target != tree.Root.ID && !hasParent
		}
		switch {
		case block.Action == "insert" && !ok:
			state = "pending"
			if missingAnchor {
				state = "conflict"
			}
		case block.Action == "delete" && !ok:
			state = "applied"
		case !ok:
			state = "unavailable"
		case block.Action == "delete":
			state = "pending"
			if changed || live.Parent != block.Parent {
				state = "conflict"
			}
		case block.Action == "move":
			state = "pending"
			if live.Previous == block.After && live.Parent == target {
				state = "applied"
			} else if changed || missingAnchor || live.Previous != block.Previous || live.Parent != block.Parent {
				state = "conflict"
			}
		case block.Action == "insert" && (live.Parent != target || live.Previous != block.After):
			state = "conflict"
		case (current != block.Base || block.Action == "insert" || live.BaseFormat != block.BaseFormat || live.Kind != block.Kind) && matchesProposal(block, live):
			state = "applied"
		case changed || block.Action == "insert":
			state = "conflict"
		case block.Proposed != block.Base || block.Format != block.BaseFormat:
			state = "pending"
		}
		row := BranchReview{branchBlock: block, Current: current, State: state, CurrentFormat: live.Format, CurrentPrevious: live.Previous, CurrentParent: live.Parent, CurrentSignature: live.Signature, Resources: refs[block.ID]}
		row.Threads = slices.Clone(b.Threads[block.ID])
		for i := range row.Threads {
			t := &row.Threads[i]
			_, _, valid := editorialRange(current, t.EditorialThread)
			t.Stale = !valid || t.Signature != live.Signature
		}
		if block.Action == "resource" {
			row.reviewCopies(tree.Box, b.Resources[block.ID], changed)
		}
		rows = append(rows, row)
	}
	return rows
}

func branchChanges(b *documentBranch, edits []BranchEdit) error {
	if len(edits) == 0 {
		return errors.New("no proposed edits")
	}
	byID := map[string]int{}
	aliases := map[string]string{}
	for i := range b.Blocks {
		byID[b.Blocks[i].ID] = i
	}
	for i, edit := range edits {
		if after, ok := aliases[edit.After]; ok {
			edit.After = after
		}
		if edit.Action == "insert" {
			if edit.ID != "" {
				return errors.New("new block IDs are generated by Scribli")
			}
			edit.ID = ast.NewNodeID()
			if edit.ClientID != "" {
				if !strings.HasPrefix(edit.ClientID, "draft:") || len(edit.ClientID) > 100 || aliases[edit.ClientID] != "" {
					return errors.New("insert clientID must be a distinct draft: alias")
				}
				aliases[edit.ClientID] = edit.ID
			}
			edits[i].ID = edit.ID
			byID[edit.ID] = len(b.Blocks)
			b.Blocks = append(b.Blocks, branchBlock{ID: edit.ID, Action: "insert", Kind: "NodeParagraph:0"})
		}
		index, ok := byID[edit.ID]
		if !ok {
			return errors.New("unknown or repeated block")
		}
		delete(byID, edit.ID)
		block := &b.Blocks[index]
		if edit.Action != "resource" {
			delete(b.Resources, edit.ID)
		}
		if edit.After == edit.ID || (edit.After != "" && !ast.IsNodeIDPattern(edit.After)) || edit.Target == edit.ID || (edit.Target != "" && !ast.IsNodeIDPattern(edit.Target)) {
			return errors.New("invalid destination")
		}
		block.Target = ""
		if edit.Action == "move" || block.Action == "insert" {
			block.Target = edit.Target
		}
		switch edit.Action {
		case "resource":
			if b.Resources[edit.ID] == nil || block.Action != "" && block.Action != "resource" || block.Base != block.Proposed {
				return errors.New("reset other proposals before forking this block")
			}
			block.Action = "resource"
		case "reset":
			if block.Action == "insert" {
				block.ID = ""
				continue
			}
			block.Proposed, block.Format, block.Action, block.After = block.Base, block.BaseFormat, "", ""
		case "delete", "move":
			if block.Action == "insert" {
				return errors.New("reset the insertion instead")
			}
			block.Action, block.After = edit.Action, edit.After
			block.Proposed, block.Format = block.Base, block.BaseFormat
		case "", "update", "insert":
			if block.Action == "insert" {
				block.After = edit.After
			} else {
				block.Action = ""
				block.After = ""
			}
			if err := setBranchText(block, edit.Text, edit.Format); err != nil {
				return err
			}
		default:
			return errors.New("unknown edit action")
		}
	}
	b.Blocks = slices.DeleteFunc(b.Blocks, func(r branchBlock) bool { return r.ID == "" })
	return nil
}

// Called inside the transaction's flush lock, before any operation is executed.
func (tx *Transaction) prepareBranchMerge() error {
	merge := tx.branchMerge
	tree, err := tx.loadTree(merge.document)
	if err != nil {
		return err
	}
	if tree.ID != merge.document || tree.Box != merge.notebook || (IsEncryptedBox(tree.Box) && !IsBoxUnlocked(tree.Box)) {
		return errors.New("document context changed")
	}
	var ids []string
	for _, op := range tx.DoOperations {
		ids = append(ids, op.ID)
	}
	rows, err := branchSelection(merge.branch, tree, ids)
	if err != nil {
		return err
	}
	if err = tx.branchOperations(tree, rows); err != nil {
		return err
	}
	// History directories have second precision. Do not replace an earlier
	// restore point or commit if the pre-merge copy cannot be saved.
	dir, err := getHistoryDir(HistoryOpReplace)
	if err != nil {
		return err
	}
	path := filepath.Join(dir, tree.Box, tree.Path)
	if err = os.MkdirAll(filepath.Dir(path), 0755); err != nil {
		return err
	}
	raw, err := filelock.ReadFile(filepath.Join(util.DataDir, tree.Box, tree.Path))
	if err != nil {
		return err
	}
	if _, err = os.Stat(path); err == nil {
		return errors.New("history entry already exists for this second; retry the merge")
	} else if !os.IsNotExist(err) {
		return err
	}
	if err = gulu.File.WriteFileSafer(path, raw, 0600); err != nil {
		return err
	}
	indexHistoryDir(filepath.Base(dir), tx.luteEngine)
	for _, row := range rows {
		for _, fork := range row.copies {
			if err = fork.publish(tree.Box); err != nil {
				return err
			}
		}
	}
	return nil
}

type branchMerge struct {
	document, notebook string
	branch             *documentBranch
}

// Branches are workspace-local, outside the synced data tree.
func DocumentBranches(action string, req BranchRequest) (*BranchResult, error) {
	if !ast.IsNodeIDPattern(req.Document) || !ast.IsNodeIDPattern(req.Notebook) {
		return nil, ErrInvalidID
	}
	if action != "list" && action != "get" && action != "checkpoints" && action != "resource" && action != "preview_restore" {
		if util.ReadOnly {
			return nil, errors.New("workspace is read-only")
		}
		release, err := util.TryWorkspaceWrite()
		if err != nil {
			return nil, err
		}
		defer release()
	}
	branchLock.Lock()
	defer branchLock.Unlock()
	FlushTxQueue()
	if IsEncryptedBox(req.Notebook) && !IsBoxUnlocked(req.Notebook) {
		return nil, errors.New("unlock notebook to access document branches")
	}
	version, err := loadCurrentDocVersion(req.Document, req.Notebook)
	if err != nil {
		return nil, err
	}
	if version.tree == nil {
		return nil, version.parseErr
	}
	if action == "preview_restore" {
		draft, hash, err := req.historyProposal(version, true)
		if err != nil {
			return nil, err
		}
		rows := reviewBranch(draft, version.tree)
		return &BranchResult{Revision: hash, Blocks: slices.DeleteFunc(rows, func(row BranchReview) bool { return row.State != "pending" })}, nil
	}
	store, err := req.readBranches()
	if err != nil {
		return nil, err
	}
	result := &BranchResult{Branches: map[string]string{}, Reviews: map[string]int{}, Archived: map[string]bool{}, Blocks: []BranchReview{}}
	for id, b := range store {
		result.Branches[id] = b.Name
		result.Archived[id] = b.Archived
		result.Reviews[id] = len(b.Requested)
	}
	if action == "list" {
		return result, nil
	}
	if action == "checkpoints" {
		result.Checkpoints, err = req.listCheckpoints()
		return result, err
	}
	creating := action == "create" || action == "recover"
	b := store[req.Branch]
	if !creating && b == nil {
		return nil, errors.New("branch not found")
	}
	if action == "resource" {
		if req.Revision != b.Revision {
			return nil, errors.New("branch changed; reload before continuing")
		}
		result.Resource, err = readBranchResource(version.tree, b, req.Block, req.Resource)
		return result, err
	}
	if !creating && action != "get" && (req.Revision == "" || b.Revision != req.Revision) {
		return nil, errors.New("branch changed; reload before continuing")
	}
	if b != nil && b.Archived && !creating && action != "restore" && action != "get" && action != "duplicate" && action != "checkpoint" {
		return nil, errors.New("restore the archived branch before editing")
	}
	if creating || action == "rename" || action == "duplicate" {
		name := strings.TrimSpace(req.Name)
		if name == "" || len(name) > 160 {
			return nil, errors.New("enter a branch name up to 160 bytes")
		}
		for _, existing := range result.Branches {
			if strings.EqualFold(existing, name) {
				return nil, errors.New("branch name already exists")
			}
		}
		switch action {
		case "recover":
			b, err = req.recoverCheckpoint()
			if err != nil {
				return nil, err
			}
			b.Name = name
		case "create":
			if req.Version != nil {
				b, _, err = req.historyProposal(version, false)
				if err != nil {
					return nil, err
				}
				b.ID, b.Name = ast.NewNodeID(), name
			} else {
				b = &documentBranch{ID: ast.NewNodeID(), Name: name, Blocks: captureBranch(version.tree)}
			}
		case "rename":
			b.Name = name
		case "duplicate":
			b = &documentBranch{ID: ast.NewNodeID(), Name: name, Blocks: append([]branchBlock(nil), b.Blocks...), Resources: b.copyResources()}
		}
		if len(b.Blocks) == 0 {
			return nil, errors.New("no editable blocks to branch")
		}
		store[b.ID] = b
		result.Branches[b.ID] = name
	}
	switch action {
	case "checkpoint":
		result.Checkpoint, err = req.publishCheckpoint(b)
		if err != nil {
			return nil, err
		}
	case "create", "recover", "rename", "duplicate", "save", "resolve", "archive", "restore", "request", "reject", "rebase", "discuss":
		if action != "discuss" {
			b.Requested = nil
		}
		switch action {
		case "discuss":
			if err = discussBranch(b, version.tree, req); err != nil {
				return nil, err
			}
		case "rebase":
			rebaseBranch(b, version.tree)
		case "save":
			if err = saveBranchEdits(version.tree, b, req.Edits); err != nil {
				return nil, err
			}
		case "resolve":
			if err = resolveBranch(b, version.tree, req.Resolutions); err != nil {
				return nil, err
			}
		case "archive", "restore":
			b.Archived = action == "archive"
		case "request":
			if _, err = branchSelection(b, version.tree, req.Selected); err != nil {
				return nil, err
			}
			b.Requested = req.Selected
		}
		b.Revision = rand.Text()
		b.record(action, req)
		if err = req.writeBranches(store); err != nil {
			return nil, err
		}
	case "merge":
		if len(req.Selected) == 0 {
			return nil, errors.New("select pending changes to accept")
		}
		// Consume the reviewed revision before writing the live document. An
		// interrupted merge can be reviewed again, never replayed after undo.
		if _, err = branchSelection(b, version.tree, req.Selected); err != nil {
			return nil, err
		}
		b.Requested = slices.DeleteFunc(b.Requested, func(id string) bool { return slices.Contains(req.Selected, id) })
		b.Revision = rand.Text()
		b.record("approve", req)
		if err = req.writeBranches(store); err != nil {
			return nil, err
		}
		tx := &Transaction{fromAPI: !IsEncryptedBox(req.Notebook), branchMerge: &branchMerge{req.Document, req.Notebook, b}}
		for _, id := range req.Selected {
			tx.DoOperations = append(tx.DoOperations, &Operation{Action: "update", ID: id})
		}
		if err = PerformTxSync(tx); err != nil {
			return nil, err
		}
		if tx.state.Load() != 2 {
			return nil, errors.New("branch transaction did not commit")
		}
		util.PushReloadProtyle(req.Document)
		version, err = loadCurrentDocVersion(req.Document, req.Notebook)
		if err != nil {
			return nil, err
		}
		if version.tree == nil {
			return nil, version.parseErr
		}
	case "get":
	default:
		return nil, errors.New("unknown branch action")
	}
	result.Branch, result.Revision = b.ID, b.Revision
	result.Activity = b.Activity
	result.Archived[b.ID] = b.Archived
	result.Reviews[b.ID] = len(b.Requested)
	result.Blocks = reviewBranch(b, version.tree)
	for _, row := range result.Blocks {
		if row.State == "pending" && slices.Contains(b.Requested, row.ID) {
			result.Requested = append(result.Requested, row.ID)
		}
	}
	return result, nil
}
