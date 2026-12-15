// Scribli - Refactor your thinking
// SPDX-License-Identifier: AGPL-3.0-or-later

package model

import (
	"bytes"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/icha-senpai/note/inkwell/cache"
	"github.com/icha-senpai/note/inkwell/filesys"
	"github.com/icha-senpai/note/inkwell/sql"
	"github.com/icha-senpai/note/inkwell/treenode"
	"github.com/icha-senpai/note/inkwell/util"
	"github.com/icha-senpai/note/third_party/forks/dejavu"
	"github.com/icha-senpai/note/third_party/forks/filelock"
	"github.com/icha-senpai/note/third_party/forks/logging"
	"github.com/icha-senpai/note/third_party/forks/lute/ast"
	"github.com/icha-senpai/note/third_party/forks/lute/parse"
	"github.com/icha-senpai/note/third_party/forks/riff"
	"github.com/vmihailenco/msgpack/v5"
)

type studySource struct {
	Path      string
	Before    []byte
	AfterHash string
	Deleted   bool `json:",omitempty"`
	after     []byte
}

type studyMutation struct {
	decks     map[string]*riff.Deck
	dirty     map[string]bool
	docs      map[string]*parse.Tree
	attrs     map[*ast.Node]map[string]string
	sources   map[string]*studySource
	journaled bool
}

func studyJournalPath() string { return filepath.Join(studyBackupDir(), ".membership.json") }

func (tx *Transaction) beginStudy() error {
	if tx.study != nil {
		return nil
	}
	if !syncLock.TryLock() {
		return errors.New("study storage is syncing")
	}
	deckLock.Lock()
	tx.study = &studyMutation{decks: map[string]*riff.Deck{}, dirty: map[string]bool{}, docs: map[string]*parse.Tree{}, attrs: map[*ast.Node]map[string]string{}, sources: map[string]*studySource{}}
	if isSyncingStorages() {
		return errors.New("study storage is syncing")
	}
	if _, err := os.Lstat(studyJournalPath()); !os.IsNotExist(err) {
		return errors.New("study transaction recovery pending")
	}
	return nil
}

func studyScheduleChange(req StudyRequest) (*StudyResult, error) {
	if req.Revision == "" || !ast.IsNodeIDPattern(req.CardID) || !ast.IsNodeIDPattern(req.DeckID) {
		return nil, errors.New("select one study card and its current revision")
	}
	action := strings.TrimPrefix(req.Action, "preview_")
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
	tx := &Transaction{}
	defer func() {
		if tx.study != nil {
			tx.study.abort()
		}
	}()
	if err := tx.beginStudy(); err != nil {
		return nil, err
	}
	files, revision, err := readStudyFiles(getRiffDir(), true)
	if err != nil {
		return nil, err
	}
	if revision != req.Revision {
		return nil, errors.New("study data changed; refresh before continuing")
	}
	filter := StudyRequest{Action: "cards", CardID: req.CardID, DeckID: req.DeckID}
	res, err := inspectStudy(filter, files, revision)
	if err != nil {
		return nil, err
	}
	if len(res.Cards) != 1 {
		return nil, errors.New("select an available study card")
	}
	paused := res.Cards[0].PausedUntil < 0 || res.Cards[0].PausedUntil > time.Now().Unix()
	if action == "pause" && paused || action == "resume" && !paused {
		return nil, errors.New("card availability changed; refresh before continuing")
	}
	if action == "reset" && res.Cards[0].Reps == 0 {
		return nil, errors.New("select a reviewed study card")
	}
	raw, _ := json.Marshal([]string{action + "-study-v1", util.WorkspaceEpoch(), revision, req.DeckID, req.CardID})
	res.Plan = resourceHash(raw)
	res.ChangedSchedules = 1
	if !req.Writes() {
		return res, nil
	}
	if req.Plan != res.Plan {
		return nil, errors.New("preview this schedule before changing it")
	}
	deck, err := tx.study.deck(req.DeckID, false)
	if err != nil {
		return nil, err
	}
	card := deck.GetCard(req.CardID)
	if card == nil || card.BlockID() != res.Cards[0].BlockID {
		return nil, errors.New("study card changed")
	}
	saved, err := studyBackupAction(StudyRequest{Action: "backup", Name: "Before schedule " + action + " " + req.CardID, Revision: revision}, files, revision)
	if err != nil {
		return nil, err
	}
	if action == "reset" {
		tx.study.reset(req.DeckID, card)
	} else {
		c, ok := card.(*riff.FSRSCard)
		if !ok {
			return nil, errors.New("unsupported study schedule")
		}
		c.PausedUntil = 0
		if action == "pause" {
			c.PausedUntil = -1
		}
		c.SetNextDues(nil)
		tx.study.dirty[req.DeckID] = true
	}
	if err = tx.study.install(); err != nil {
		return nil, err
	}
	files, revision, err = readStudyFiles(getRiffDir(), true)
	if err != nil {
		return nil, err
	}
	res, err = inspectStudy(filter, files, revision)
	if err != nil {
		return nil, err
	}
	if err = tx.study.finalize(); err != nil {
		return nil, err
	}
	tx.study = nil
	IncSync()
	res.Previous = saved.Backup
	res.ChangedSchedules = 1
	return res, nil
}

func (s *studyMutation) ids() []string {
	ids := getDeckIDs()
	for id := range s.decks {
		if Decks[id] == nil {
			ids = append(ids, id)
		}
	}
	return ids
}

func studySourcePath(rel string) (string, error) {
	parts := strings.Split(rel, "/")
	invalid := errors.New("invalid study transaction path")
	if len(parts) < 2 {
		return "", invalid
	}
	name := parts[len(parts)-1]
	ext := filepath.Ext(name)
	logFile := len(parts) == 4 && parts[0] == "storage" && parts[1] == "riff" && parts[2] == "logs" && ext == ".msgpack"
	if logFile {
		if _, err := time.Parse("200601", strings.TrimSuffix(name, ext)); err != nil {
			return "", invalid
		}
	} else if !ast.IsNodeIDPattern(strings.TrimSuffix(name, ext)) {
		return "", invalid
	}
	if parts[0] == "storage" {
		if !logFile && (len(parts) != 3 || parts[1] != "riff" || (ext != ".cards" && ext != ".deck")) {
			return "", invalid
		}
	} else {
		if ext != ".sy" {
			return "", invalid
		}
		for _, id := range parts[:len(parts)-1] {
			if !ast.IsNodeIDPattern(id) {
				return "", invalid
			}
		}
		if IsEncryptedBox(parts[0]) {
			return "", invalid
		}
	}
	p := util.DataDir
	for _, part := range parts {
		p = filepath.Join(p, part)
		if util.IsSymlinkPath(p) {
			return "", invalid
		}
	}
	return p, nil
}

func (s *studyMutation) remember(rel string, create bool) error {
	if s.sources[rel] != nil {
		return nil
	}
	path, err := studySourcePath(rel)
	if err != nil {
		return err
	}
	raw, err := os.ReadFile(path)
	if create {
		if !os.IsNotExist(err) {
			return errors.New("unloaded study files already exist")
		}
	} else if err != nil {
		return err
	}
	s.sources[rel] = &studySource{Path: rel, Before: raw}
	return nil
}

func (s *studyMutation) deck(id string, allowCreate bool) (*riff.Deck, error) {
	if d := s.decks[id]; d != nil {
		return d, nil
	}
	create := Decks[id] == nil
	if !ast.IsNodeIDPattern(id) || create && (!allowCreate || id != builtinDeckID) {
		return nil, errors.New("study deck unavailable")
	}
	for _, ext := range []string{".cards", ".deck"} {
		if err := s.remember("storage/riff/"+id+ext, create); err != nil {
			return nil, err
		}
	}
	cfg := Conf.Flashcard
	d, err := riff.LoadDeck(getRiffDir(), id, cfg.RequestRetention, cfg.MaximumInterval, cfg.Weights)
	if err != nil || d.ID != id {
		return nil, errors.New("cannot stage study deck")
	}
	if create {
		d.Name = "Built-in Deck"
	}
	s.decks[id] = d
	return d, nil
}

func studyDocPath(t *parse.Tree) string { return filepath.ToSlash(filepath.Join(t.Box, t.Path)) }

func (s *studyMutation) track(t *parse.Tree, node *ast.Node, old map[string]string) error {
	if err := s.remember(studyDocPath(t), false); err != nil {
		return err
	}
	if cached, ok := cache.GetTreeDataInBox(t.ID, t.Box); ok && !bytes.Equal(cached, s.sources[studyDocPath(t)].Before) {
		cache.RemoveTreeDataInBox(t.ID, t.Box)
		return errors.New("study document changed; refresh before continuing")
	}
	s.docs[t.ID] = t
	if _, ok := s.attrs[node]; !ok {
		s.attrs[node] = old
	}
	return nil
}

// Compare again under the same file lock used by native document writes.
// A competing edit is neither a valid input nor a safe rollback target.
func (f *studySource) replace(rollback, checkOnly bool) error {
	path, err := studySourcePath(f.Path)
	if err != nil {
		return err
	}
	filelock.Lock(path)
	defer filelock.Unlock(path)
	raw, err := os.ReadFile(path)
	if err != nil && !os.IsNotExist(err) {
		return err
	}
	original := (raw == nil) == (f.Before == nil) && bytes.Equal(raw, f.Before)
	data := f.after
	if rollback {
		if original {
			return nil
		}
		if f.Deleted && raw != nil || !f.Deleted && (raw == nil || resourceHash(raw) != f.AfterHash) {
			return errors.New("study rollback blocked by a newer edit")
		}
		data = f.Before
	} else if !original {
		return errors.New("study source changed before save")
	}
	if checkOnly {
		return nil
	}
	dejavu.MarkFileChanged(path)
	defer dejavu.MarkFileChanged(path)
	if data == nil {
		return os.Remove(path)
	}
	return filesys.ReplaceLockedFile(path, data)
}

func (s *studyMutation) install() error {
	for id := range s.dirty {
		meta, cards, err := s.decks[id].EncodeFSRS()
		if err != nil {
			return err
		}
		s.sources["storage/riff/"+id+".deck"].after = meta
		s.sources["storage/riff/"+id+".cards"].after = cards
	}
	for _, t := range s.docs {
		raw, err := filesys.StageTree(t)
		if err != nil {
			return err
		}
		f := s.sources[studyDocPath(t)]
		if f == nil {
			return errors.New("study source moved")
		}
		f.after = raw
	}
	var files []*studySource
	for _, f := range s.sources {
		if !f.Deleted && (f.after == nil || bytes.Equal(f.Before, f.after)) {
			continue
		}
		if err := f.replace(false, true); err != nil {
			return err
		}
		f.AfterHash = resourceHash(f.after)
		files = append(files, f)
	}
	if len(files) == 0 {
		return nil
	}
	slices.SortFunc(files, func(a, b *studySource) int { return strings.Compare(a.Path, b.Path) })
	if util.IsSymlinkPath(studyBackupDir()) {
		return errors.New("invalid study recovery location")
	}
	if err := os.MkdirAll(studyBackupDir(), 0700); err != nil {
		return err
	}
	raw, err := json.Marshal(files)
	if err != nil {
		return err
	}
	path := studyJournalPath()
	filelock.Lock(path)
	err = filesys.ReplaceLockedFile(path, raw)
	filelock.Unlock(path)
	if err != nil {
		return err
	}
	s.journaled = true
	for _, f := range files {
		if err = f.replace(false, false); err != nil {
			return err
		}
	}
	return nil
}

func (s *studyMutation) appendReview(log *riff.Log) error {
	if log == nil {
		return errors.New("missing review result")
	}
	return s.appendMonth([]*riff.Log{log})
}

func (s *studyMutation) appendMonth(logs []*riff.Log) error {
	month := time.Unix(logs[0].Reviewed, 0).Format("200601")
	rel := "storage/riff/logs/" + month + ".msgpack"
	path, err := studySourcePath(rel)
	if err != nil {
		return err
	}
	if err = os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return err
	}
	_, err = os.Stat(path)
	if err = s.remember(rel, os.IsNotExist(err)); err != nil {
		return err
	}
	file := s.sources[rel]
	// Carry existing entries through unchanged, including fields from other versions.
	var entries []msgpack.RawMessage
	seen := map[string]bool{}
	if file.Before != nil {
		if !studyDecode(file.Before, &entries) || entries == nil {
			return errors.New("cannot append to unreadable study history")
		}
		for _, raw := range entries {
			var entry riff.Log
			if !studyDecode(raw, &entry) || entry.ID == "" || seen[entry.ID] || entry.CardID == "" {
				return errors.New("invalid study history entry")
			}
			seen[entry.ID] = true
		}
	}
	for _, log := range logs {
		if log == nil || log.ID == "" || log.CardID == "" || seen[log.ID] || time.Unix(log.Reviewed, 0).Format("200601") != month {
			return errors.New("invalid or duplicate review")
		}
		seen[log.ID] = true
		raw, e := msgpack.Marshal(log)
		if e != nil {
			return e
		}
		entries = append(entries, msgpack.RawMessage(raw))
	}
	file.after, err = msgpack.Marshal(entries)
	return err
}

func recoverStudyMutation() error {
	path := studyJournalPath()
	if util.IsSymlinkPath(studyBackupDir()) || util.IsSymlinkPath(path) {
		return errors.New("invalid study recovery location")
	}
	raw, err := os.ReadFile(path)
	if os.IsNotExist(err) {
		return nil
	}
	if err != nil {
		return err
	}
	var files []*studySource
	if json.Unmarshal(raw, &files) != nil || len(files) == 0 {
		return errors.New("invalid study recovery record")
	}
	for _, f := range files {
		if f == nil || len(f.AfterHash) != 64 || f.Before == nil && !strings.HasPrefix(f.Path, "storage/riff/") {
			return errors.New("invalid study recovery entry")
		}
		if f.Deleted && (f.Before == nil || !strings.HasPrefix(f.Path, "storage/riff/") ||
			!strings.HasSuffix(f.Path, ".deck") && !strings.HasSuffix(f.Path, ".cards")) {
			return errors.New("invalid study deletion entry")
		}
		if err = f.replace(true, true); err != nil {
			return err
		}
	}
	for _, f := range files {
		if err = f.replace(true, false); err != nil {
			return err
		}
		if strings.HasSuffix(f.Path, ".sy") {
			box, p, _ := strings.Cut(f.Path, "/")
			cache.RemoveTreeDataInBox(strings.TrimSuffix(filepath.Base(p), ".sy"), box)
			cache.RemoveDocIALInBox("/"+p, box)
		}
	}
	return os.Remove(path)
}

func (s *studyMutation) abort() {
	defer syncLock.Unlock()
	defer deckLock.Unlock()
	if s.journaled {
		if err := recoverStudyMutation(); err != nil {
			logging.LogErrorf("study rollback requires recovery: %s", err)
		}
	}
}

func (s *studyMutation) commitLocked() error {
	if s.journaled {
		for _, f := range s.sources {
			if f.AfterHash == "" {
				continue
			}
			path, err := studySourcePath(f.Path)
			if err != nil {
				return err
			}
			raw, err := filelock.ReadFile(path)
			if f.Deleted {
				if !os.IsNotExist(err) {
					return errors.New("study deck changed during removal")
				}
				continue
			}
			if err != nil || resourceHash(raw) != f.AfterHash {
				return errors.New("study source changed during commit")
			}
		}
		if err := os.Remove(studyJournalPath()); err != nil {
			return err
		}
	}
	for id := range s.dirty {
		Decks[id] = s.decks[id]
	}
	for id := range s.decks {
		if s.sources["storage/riff/"+id+".deck"].Deleted {
			delete(Decks, id)
			clear(reviewCardCache)
			clear(skipCardCache)
		}
	}
	return nil
}

func (s *studyMutation) finalize() error {
	if err := s.commitLocked(); err != nil {
		return err
	}
	if len(s.dirty) > 0 {
		clear(reviewCardCache)
		clear(skipCardCache)
	}
	deckLock.Unlock()
	syncLock.Unlock()
	return nil
}

func (s *studyMutation) publish(tx *Transaction) {
	for _, t := range s.docs {
		cache.RemoveTreeDataInBox(t.ID, t.Box)
		cache.PutDocIALInBox(t.Path, t.Box, parse.IAL2Map(t.Root.KramdownIAL))
		treenode.UpsertBlockTree(t)
		sql.UpsertTreeQueue(t)
		refreshDocInfoWithSize(t, uint64(len(s.sources[studyDocPath(t)].after)))
		util.PushSaveDoc(t.ID, "tx", []any{tx})
		checkUpsertInUserGuide(t)
	}
	for node, old := range s.attrs {
		tree := s.docs[treenode.TreeRoot(node).ID]
		if tree == nil {
			continue
		}
		cache.PutBlockIALInBox(node.ID, tree.Box, parse.IAL2Map(node.KramdownIAL))
		pushBlockAttrs(old, node)
	}
}
