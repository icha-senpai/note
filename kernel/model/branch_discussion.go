// Scribli - Refactor your thinking
// SPDX-License-Identifier: AGPL-3.0-or-later

package model

import (
	"errors"
	"slices"
	"strings"
	"time"

	"github.com/icha-senpai/note/third_party/forks/lute/ast"
	"github.com/icha-senpai/note/third_party/forks/lute/parse"
)

type BranchThread struct {
	EditorialThread
	Signature string `json:"signature"`
}

func discussBranch(b *documentBranch, tree *parse.Tree, req BranchRequest) error {
	r := req.Discussion
	if r == nil || len(r.Text) > 65536 || len(r.Quote) > 65536 || strings.ContainsRune(r.Text, 0) {
		return errors.New("invalid discussion")
	}
	rows := reviewBranch(b, tree)
	i := slices.IndexFunc(rows, func(row BranchReview) bool { return row.ID == req.Block })
	if i < 0 {
		return ErrBlockNotFound
	}
	row := rows[i]
	threads := b.Threads[row.ID]
	message := EditorialMessage{Time: time.Now().UTC(), Source: req.Source, Operation: r.Operation, Text: r.Text}
	conflict := errors.New("passage changed; select the text again")
	anchor := func(t *BranchThread) error {
		if row.CurrentSignature == "" || row.CurrentSignature != r.Hash || r.Quote == "" || row.Action == "insert" {
			return conflict
		}
		t.Signature, t.Start, t.Quote, t.Hash = r.Hash, r.Start, r.Quote, resourceHash([]byte(row.Current))
		if _, _, ok := editorialRange(row.Current, t.EditorialThread); !ok {
			return conflict
		}
		return nil
	}
	if r.Operation == "comment" || r.Operation == "suggest" {
		if r.ID != "" || (r.Operation == "comment" && strings.TrimSpace(r.Text) == "") || (r.Operation == "suggest" && (r.Text == r.Quote || row.CurrentFormat == "native")) {
			return errors.New("invalid comment or suggestion")
		}
		t := BranchThread{EditorialThread: EditorialThread{ID: ast.NewNodeID(), State: "open", Kind: r.Operation}}
		if err := anchor(&t); err != nil {
			return err
		}
		if r.Operation == "suggest" {
			t.Replacement = r.Text
			message.Text = ""
		}
		t.Messages = []EditorialMessage{message}
		if b.Threads == nil {
			b.Threads = map[string][]BranchThread{}
		}
		b.Threads[row.ID] = append(threads, t)
		return nil
	}
	j := slices.IndexFunc(threads, func(t BranchThread) bool { return t.ID == r.ID })
	if j < 0 {
		return errors.New("unknown discussion")
	}
	t := &threads[j]
	if t.State != "open" && r.Operation != "reopen" {
		return errors.New("discussion closed")
	}
	switch r.Operation {
	case "reply":
		if strings.TrimSpace(r.Text) == "" {
			return errors.New("reply required")
		}
	case "reanchor":
		if t.Kind == "suggest" && t.Quote != r.Quote {
			return conflict
		}
		if err := anchor(t); err != nil {
			return err
		}
	case "resolve", "reject":
		if (t.Kind == "comment") != (r.Operation == "resolve") {
			return errors.New("invalid discussion decision")
		}
		t.State = "resolved"
		if r.Operation == "reject" {
			t.State = "rejected"
		}
	case "reopen":
		if t.State != "resolved" && t.State != "rejected" {
			return errors.New("only resolved or rejected discussions can reopen")
		}
		t.State = "open"
	case "stage":
		start, end, ok := editorialRange(row.Current, t.EditorialThread)
		if !ok || row.CurrentSignature != t.Signature {
			return conflict
		}
		if t.Kind != "suggest" || row.State != "unchanged" || row.Action != "" {
			return errors.New("review existing changes and rebase before staging a suggestion")
		}
		text := row.Current[:start] + t.Replacement + row.Current[end:]
		if err := saveBranchEdits(tree, b, []BranchEdit{{ID: row.ID, Text: &text, Format: row.CurrentFormat}}); err != nil {
			return err
		}
		t.State = "staged"
		b.Requested = nil
	default:
		return errors.New("unknown discussion operation")
	}
	t.Messages = append(t.Messages, message)
	return nil
}
