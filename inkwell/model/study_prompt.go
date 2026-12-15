// Scribli contributors. SPDX-License-Identifier: AGPL-3.0-or-later
package model

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"path/filepath"
	"slices"
	"strings"

	"github.com/icha-senpai/note/inkwell/filesys"
	"github.com/icha-senpai/note/inkwell/treenode"
	"github.com/icha-senpai/note/inkwell/util"
	"github.com/icha-senpai/note/third_party/forks/lute/ast"
	"github.com/icha-senpai/note/third_party/forks/lute/parse"
)

type StudyPrompt struct {
	Answer string   `json:"answer,omitempty"`
	Hints  []string `json:"hints,omitempty"`
}

const studyPromptAttr = "custom-study-prompt"

func (p *StudyPrompt) validate() error {
	if p == nil || len(p.Hints) > 32 || len(p.Answer) > 4096 || strings.TrimSpace(p.Answer) == "" && len(p.Hints) == 0 {
		return errors.New("supply an answer or up to 32 hints; maximum 4096 bytes each")
	}
	for _, hint := range p.Hints {
		if strings.TrimSpace(hint) == "" || len(hint) > 4096 {
			return errors.New("hints must contain text up to 4096 bytes each")
		}
	}
	return nil
}

func studyPromptAction(req StudyRequest) (*StudyResult, error) {
	if !ast.IsNodeIDPattern(req.CardID) || !ast.IsNodeIDPattern(req.DeckID) || req.Revision != "" || req.ScheduleRevision != "" {
		return nil, errors.New("select one card and deck; use only promptRevision for edits")
	}
	if req.Action == "set_prompt" {
		if err := req.Prompt.validate(); err != nil {
			return nil, err
		}
	} else if req.Prompt != nil {
		return nil, errors.New("supply prompt only for set_prompt")
	}
	if req.Writes() {
		if util.ReadOnly {
			return nil, errors.New("workspace is read-only")
		}
		release, err := util.TryWorkspaceWrite()
		if err != nil {
			return nil, err
		}
		defer release()
	}
	FlushTxQueue()
	tx := &Transaction{}
	defer func() {
		if tx.study != nil {
			tx.study.abort()
		}
	}()
	if err := tx.beginStudy(); err != nil {
		return nil, err
	}
	s := tx.study
	deck, err := s.deck(req.DeckID, false)
	if err != nil {
		return nil, err
	}
	card := deck.GetCard(req.CardID)
	if card == nil {
		return nil, errors.New("study card unavailable")
	}
	bt := treenode.GetBlockTree(card.BlockID())
	if bt == nil || IsEncryptedBox(bt.BoxID) {
		return nil, errors.New("study source unavailable")
	}
	rel := filepath.ToSlash(filepath.Join(bt.BoxID, bt.Path))
	if err = s.remember(rel, false); err != nil {
		return nil, err
	}
	src := s.sources[rel]
	tree, err := filesys.LoadTreeByData(src.Before, bt.BoxID, bt.Path, util.NewStdLute())
	if err != nil || tree.ID != bt.RootID {
		return nil, errors.New("study source changed")
	}
	node := treenode.GetNodeInTree(tree, card.BlockID())
	if node == nil || node.Type != ast.NodeHeading || !slices.Contains(strings.Split(node.IALAttr(NodeAttrRiffDecks), ","), req.DeckID) {
		return nil, errors.New("prompts require a heading flashcard")
	}
	// Prompt edits change the source, not the schedule. Bind approval to
	// the entire document so concurrent prose edits cannot be overwritten.
	revision := func(data []byte) string {
		raw, _ := json.Marshal([]string{util.WorkspaceEpoch(), req.DeckID, req.CardID, node.ID, rel, resourceHash(data)})
		return resourceHash(raw)
	}
	res := &StudyResult{PromptRevision: revision(src.Before), Prompt: &StudyPrompt{}}
	if !req.Writes() {
		if value := node.IALAttr(studyPromptAttr); value != "" {
			raw, e := base64.StdEncoding.DecodeString(value)
			if e != nil || json.Unmarshal(raw, res.Prompt) != nil || res.Prompt.validate() != nil {
				return nil, errors.New("invalid study prompt")
			}
		}
		return res, nil
	}
	if req.PromptRevision != res.PromptRevision {
		return nil, errors.New("study source changed; reload the prompt")
	}
	old := parse.IAL2Map(node.KramdownIAL)
	if req.Action == "clear_prompt" {
		node.RemoveIALAttr(studyPromptAttr)
	} else {
		raw, _ := json.Marshal(req.Prompt)
		node.SetIALAttr(studyPromptAttr, base64.StdEncoding.EncodeToString(raw))
		res.Prompt = req.Prompt
	}
	if err = s.track(tree, node, old); err != nil {
		return nil, err
	}
	if err = s.install(); err != nil {
		return nil, err
	}
	if err = s.finalize(); err != nil {
		return nil, err
	}
	tx.study = nil
	s.publish(tx)
	IncSync()
	res.PromptRevision = revision(src.after)
	return res, nil
}
