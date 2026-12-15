// Scribli - Refactor your thinking
// SPDX-License-Identifier: AGPL-3.0-or-later

package model

import (
	"bytes"
	"crypto/sha256"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/icha-senpai/note/inkwell/treenode"
	"github.com/icha-senpai/note/inkwell/util"
	"github.com/icha-senpai/note/third_party/forks/lute/ast"
	"github.com/icha-senpai/note/third_party/forks/riff"
	"github.com/vmihailenco/msgpack/v5"
)

type StudyRequest struct {
	Prompt           *StudyPrompt `json:"prompt,omitempty"`
	PromptRevision   string       `json:"promptRevision,omitempty"`
	ImportID         string       `json:"importID"`
	Schedules        string       `json:"schedules"`
	SourceID         string       `json:"sourceID"`
	SourceScan       string       `json:"sourceScan"`
	ScheduleRevision string       `json:"scheduleRevision"`
	Rating           int          `json:"rating"`
	Days             int          `json:"days"`
	Name             string       `json:"name"`
	BackupID         string       `json:"backupID"`
	Plan             string       `json:"plan"`
	Action           string       `json:"action"`
	Revision         string       `json:"revision"`
	DeckID           string       `json:"deckID"`
	CardID           string       `json:"cardID"`
	Page             int          `json:"page"`
}

type StudyDeck struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Cards   int    `json:"cards"`
	Due     int    `json:"due"`
	Reviews int    `json:"reviews"`
}

type StudyCard struct {
	PausedUntil      int64      `json:"pausedUntil,omitempty" msgpack:",omitempty"`
	Notebook         string     `json:"notebook,omitempty" msgpack:"-"`
	Document         string     `json:"document,omitempty" msgpack:"-"`
	ScheduleRevision string     `json:"scheduleRevision,omitempty" msgpack:"-"`
	ID               string     `json:"id"`
	DeckID           string     `json:"deckID"`
	BlockID          string     `json:"blockID"`
	Due              time.Time  `json:"due"`
	State            riff.State `json:"state"`
	Reps             int        `json:"reps"`
	Lapses           int        `json:"lapses"`
	Reviews          int        `json:"reviews"`
}

type StudyReview struct {
	ID            string      `json:"id"`
	CardID        string      `json:"cardID"`
	BlockID       string      `json:"blockID"`
	DeckID        string      `json:"deckID"`
	Reviewed      int64       `json:"reviewed"`
	Rating        riff.Rating `json:"rating"`
	State         riff.State  `json:"state"`
	ScheduledDays uint64      `json:"scheduledDays"`
	ElapsedDays   uint64      `json:"elapsedDays"`
}

type StudyResult struct {
	Prompt           *StudyPrompt      `json:"prompt,omitempty"`
	PromptRevision   string            `json:"promptRevision,omitempty"`
	MergedReviews    int               `json:"mergedReviews,omitempty"`
	MergedRevision   string            `json:"mergedRevision,omitempty"`
	ReviewDiff       *StudyReviewDiff  `json:"reviewDiff,omitempty"`
	SourceScan       string            `json:"sourceScan,omitempty"`
	ScheduleRevision string            `json:"scheduleRevision,omitempty"`
	Index            *StudyIndexStatus `json:"index,omitempty"`
	Activity         *StudyActivity    `json:"activity,omitempty"`
	Backups          []StudyBackup     `json:"backups,omitempty"`
	Backup           *StudyBackup      `json:"backup,omitempty"`
	Previous         *StudyBackup      `json:"previous,omitempty"`
	Plan             string            `json:"plan,omitempty"`
	ChangedSchedules int               `json:"changedSchedules"`
	Revision         string            `json:"revision"`
	Decks            []*StudyDeck      `json:"decks"`
	Cards            []*StudyCard      `json:"cards"`
	Reviews          []StudyReview     `json:"reviews"`
	StoredCards      int               `json:"storedCards"`
	StoredReviews    int               `json:"storedReviews"`
	UnavailableCards int               `json:"unavailableCards"`
	UnlinkedReviews  int               `json:"unlinkedReviews"`
	Bytes            int64             `json:"bytes"`
	Total            int               `json:"total"`
	NextPage         int               `json:"nextPage,omitempty"`
}

// Read the persisted generation, not the due queue: asking FSRS for dues
// also updates its in-memory predictions. Never reserialize legacy bytes.
func studyFiles() (map[string][]byte, string, error) {
	return readStudyFiles(getRiffDir(), false)
}

func readStudyFiles(root string, strict bool) (map[string][]byte, string, error) {
	if util.IsSymlinkPath(filepath.Dir(root)) || util.IsSymlinkPath(root) {
		return nil, "", errors.New("invalid study directory")
	}
	files := map[string][]byte{}
	for _, sub := range []string{"", "logs"} {
		dir := filepath.Join(root, sub)
		if util.IsSymlinkPath(dir) {
			return nil, "", errors.New("invalid study directory")
		}
		entries, err := os.ReadDir(dir)
		if os.IsNotExist(err) {
			continue
		}
		if err != nil {
			return nil, "", errors.New("cannot inspect study storage")
		}
		for _, entry := range entries {
			name := entry.Name()
			ext := filepath.Ext(name)
			if sub == "" && ext != ".deck" && ext != ".cards" || sub != "" && ext != ".msgpack" {
				if strict && !(sub == "" && name == "logs" && entry.IsDir()) {
					return nil, "", errors.New("unrecognized study files; restore requires a compatible collection")
				}
				continue
			}
			path := filepath.Join(dir, name)
			if !entry.Type().IsRegular() || util.IsSymlinkPath(path) {
				return nil, "", errors.New("unsupported study file")
			}
			raw, err := os.ReadFile(path)
			if err != nil {
				return nil, "", errors.New("study file unavailable")
			}
			key := filepath.ToSlash(filepath.Join(sub, name))
			files[key] = raw
		}
	}
	return files, studyRevision(files), nil
}

func studyRevision(files map[string][]byte) string {
	hash := sha256.New()
	// Keep the original on-disk ordering: root entries, then monthly logs.
	for _, logs := range []bool{false, true} {
		var names []string
		for name := range files {
			if strings.HasPrefix(name, "logs/") == logs {
				names = append(names, name)
			}
		}
		slices.Sort(names)
		for _, name := range names {
			fmt.Fprintf(hash, "%s:%x\n", name, sha256.Sum256(files[name]))
		}
	}
	return fmt.Sprintf("%x", hash.Sum(nil))
}

func studyDecode(data []byte, target any) bool {
	r := bytes.NewReader(data)
	return msgpack.NewDecoder(r).Decode(target) == nil && r.Len() == 0
}

func (req StudyRequest) Writes() bool {
	return slices.Contains([]string{"set_prompt", "clear_prompt", "review", "backup", "restore", "restore_import", "merge", "reset", "pause", "resume", "migrate", "rollback_migration", "refresh_index"}, req.Action)
}

func Study(req StudyRequest) (*StudyResult, error) {
	scoped := req.Action == "preview_restore_import" || req.Action == "restore_import"
	if scoped && (!ast.IsNodeIDPattern(req.ImportID) || req.CardID != "" || req.DeckID != "") || !scoped && req.ImportID != "" {
		return nil, errors.New("use importID only for an imported notebook checkpoint")
	}
	if req.Action == "preview_merge" || req.Action == "merge" {
		if req.Schedules != "live" && req.Schedules != "backup" {
			return nil, errors.New("choose live or backup schedules for the merged history")
		}
	} else if req.Schedules != "" {
		return nil, errors.New("schedule selection requires a study merge")
	}
	if req.SourceID != "" || req.SourceScan != "" {
		if !slices.Contains([]string{"cards", "history", "activity"}, req.Action) || req.SourceID != "" && !ast.IsNodeIDPattern(req.SourceID) {
			return nil, errors.New("use a notebook, document or block ID on a study read")
		}
		if req.Page > 1 && req.SourceScan == "" {
			return nil, errors.New("continue with the study source scan")
		}
	}
	if req.Action == "prompt" || req.Action == "set_prompt" || req.Action == "clear_prompt" {
		return studyPromptAction(req)
	}
	if req.Prompt != nil || req.PromptRevision != "" {
		return nil, errors.New("prompt fields require a study prompt action")
	}
	if req.Action == "review" {
		if req.Rating < 1 || req.Rating > 4 || req.Revision != "" || !ast.IsNodeIDPattern(req.DeckID) || !ast.IsNodeIDPattern(req.CardID) {
			return nil, errors.New("supply deckID, cardID, scheduleRevision and rating 1-4; omit collection revision")
		}
		after, err := ReviewCurrentFlashcard(req.DeckID, req.CardID, riff.Rating(req.Rating), nil, req.ScheduleRevision, false)
		if err != nil {
			return nil, err
		}
		return &StudyResult{ChangedSchedules: 1, ScheduleRevision: after}, nil
	}
	if slices.Contains([]string{"preview_reset", "reset", "preview_pause", "pause", "preview_resume", "resume"}, req.Action) {
		return studyScheduleChange(req)
	}
	backupAction := scoped || slices.Contains([]string{"backups", "backup", "preview_restore", "restore", "preview_merge", "merge"}, req.Action)
	indexAction := slices.Contains([]string{"preview_migration", "migrate", "preview_rollback", "rollback_migration", "refresh_index", "activity"}, req.Action)
	if !indexAction && !backupAction && req.Action != "inventory" && req.Action != "cards" && req.Action != "history" {
		return nil, errors.New("unknown study action")
	}
	if req.Page < 0 || req.Page > 1000000 || req.Page > 1 && req.Revision == "" {
		return nil, errors.New("continue with the study revision")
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
	if !syncLock.TryLock() {
		return nil, errors.New("study storage is syncing")
	}
	defer syncLock.Unlock()
	deckLock.Lock()
	defer deckLock.Unlock()
	if isSyncingStorages() {
		return nil, errors.New("study storage is syncing")
	}
	if backupAction && req.Action == "backups" {
		return listStudyBackups()
	}
	if _, err := os.Lstat(studyJournalPath()); !os.IsNotExist(err) {
		return nil, errors.New("study transaction recovery pending")
	}
	files, revision, err := readStudyFiles(getRiffDir(), backupAction || indexAction && req.Action != "activity")
	if err != nil {
		return nil, err
	}
	if req.Revision != "" && req.Revision != revision {
		return nil, errors.New("study data changed; refresh before continuing")
	}
	if backupAction {
		return studyBackupAction(req, files, revision)
	}
	if indexAction {
		return studyIndexAction(req, files, revision)
	}
	return inspectStudy(req, files, revision)
}

func inspectStudy(req StudyRequest, files map[string][]byte, revision string) (*StudyResult, error) {
	return inspectStudyInto(req, files, revision, nil)
}

func inspectStudyInto(req StudyRequest, files map[string][]byte, revision string, index *studyIndex) (*StudyResult, error) {
	res := &StudyResult{Revision: revision, Decks: []*StudyDeck{}, Cards: []*StudyCard{}, Reviews: []StudyReview{}}
	decks := map[string]*StudyDeck{}
	cards := map[string]*StudyCard{}
	var logs []*riff.Log
	seen := map[string]bool{}
	for name, raw := range files {
		res.Bytes += int64(len(raw))
		id := strings.TrimSuffix(name, filepath.Ext(name))
		switch filepath.Ext(name) {
		case ".deck":
			var d riff.Deck
			if !ast.IsNodeIDPattern(id) || !studyDecode(raw, &d) || d.ID != id || d.Algo != riff.AlgoFSRS {
				return nil, errors.New("invalid or unsupported study deck")
			}
			decks[id] = &StudyDeck{ID: id, Name: d.Name}
			res.Decks = append(res.Decks, decks[id])
		case ".cards":
			var set map[string]*riff.FSRSCard
			if files[id+".deck"] == nil || !studyDecode(raw, &set) || set == nil {
				return nil, errors.New("unpaired or unreadable card schedules")
			}
			for key, c := range set {
				if c == nil || c.BaseCard == nil || c.C == nil || c.ID() != key || !ast.IsNodeIDPattern(key) || !ast.IsNodeIDPattern(c.BlockID()) || cards[key] != nil {
					return nil, errors.New("invalid or ambiguous study card")
				}
				cards[key] = &StudyCard{ID: key, DeckID: id, BlockID: c.BlockID(), Due: c.C.Due, Reps: c.GetReps(), Lapses: c.GetLapses(), State: c.GetState()}
				cards[key].PausedUntil = c.PausedUntil
				if req.Action == "cards" {
					cards[key].ScheduleRevision = scheduleRevision(id, c)
				}
			}
		case ".msgpack":
			var month []*riff.Log
			if !studyDecode(raw, &month) || month == nil {
				return nil, errors.New("unreadable study history")
			}
			for _, entry := range month {
				if entry == nil || !ast.IsNodeIDPattern(entry.ID) || seen[entry.ID] || entry.Rating < riff.Again || entry.Rating > riff.Easy {
					return nil, errors.New("invalid or duplicated study history")
				}
				seen[entry.ID] = true
			}
			logs = append(logs, month...)
		}
	}
	for id := range decks {
		if files[id+".cards"] == nil {
			return nil, errors.New("study deck missing its schedule file")
		}
	}
	if req.DeckID != "" && decks[req.DeckID] == nil {
		return nil, errors.New("study deck unavailable")
	}
	slices.SortFunc(res.Decks, func(a, b *StudyDeck) int { return strings.Compare(a.ID, b.ID) })
	res.StoredCards, res.StoredReviews = len(cards), len(logs)
	if req.Action == "sync_inventory" {
		return res, nil
	}
	now := time.Now()
	if index != nil {
		index.Cards = make(map[string]*StudyCard, len(cards))
		for id, c := range cards {
			copy := *c
			index.Cards[id] = &copy
		}
		for _, d := range res.Decks {
			copy := *d
			index.Decks = append(index.Decks, &copy)
		}
		index.Logs = logs
		index.Bytes = res.Bytes
	}
	return projectStudy(req, res, cards, decks, logs, now)
}

func projectStudy(req StudyRequest, res *StudyResult, cards map[string]*StudyCard, decks map[string]*StudyDeck, logs []*riff.Log, now time.Time) (*StudyResult, error) {
	if req.Action == "activity" {
		res.Activity = newStudyActivity(req.Days, now)
	}
	ids := make([]string, 0, len(cards))
	for _, c := range cards {
		ids = append(ids, c.BlockID)
	}
	visible := map[string]*treenode.BlockTree{}
	private := map[string]bool{}
	for part := range slices.Chunk(ids, 500) {
		for id, bt := range treenode.GetBlockTrees(part) {
			if _, checked := private[bt.BoxID]; !checked {
				private[bt.BoxID] = IsEncryptedBox(bt.BoxID)
			}
			if !private[bt.BoxID] {
				visible[id] = bt
			}
		}
	}
	matches := func(c *StudyCard) bool {
		return (req.DeckID == "" || c.DeckID == req.DeckID) && (req.CardID == "" || c.ID == req.CardID) &&
			(req.SourceID == "" || req.SourceID == c.BlockID || req.SourceID == c.Document || req.SourceID == c.Notebook)
	}
	for key, c := range cards {
		bt := visible[c.BlockID]
		if bt == nil {
			delete(cards, key)
			res.UnavailableCards++
			continue
		}
		c.Notebook, c.Document = bt.BoxID, bt.RootID
		d := decks[c.DeckID]
		d.Cards++
		paused := c.PausedUntil < 0 || c.PausedUntil > now.Unix()
		if !paused && !c.Due.After(now) {
			d.Due++
		}
		if req.Action == "cards" && matches(c) {
			res.Cards = append(res.Cards, c)
		}
		if req.Action == "activity" && !paused && matches(c) {
			res.Activity.recordCard(c)
		}
	}
	// A move or notebook closure changes visibility without touching the FSRS files.
	if req.SourceID != "" || req.SourceScan != "" {
		slices.Sort(ids)
		hash := sha256.New()
		fmt.Fprintf(hash, "%q:%q:%q:%q", res.Revision, req.SourceID, req.DeckID, req.CardID)
		for _, id := range ids {
			if bt := visible[id]; bt != nil {
				fmt.Fprintf(hash, ":%q:%q:%q", id, bt.BoxID, bt.RootID)
			}
		}
		res.SourceScan = fmt.Sprintf("%x", hash.Sum(nil))
		if req.SourceScan != "" && req.SourceScan != res.SourceScan {
			return nil, errors.New("study sources changed; refresh before continuing")
		}
	}
	if req.CardID != "" && (cards[req.CardID] == nil || !matches(cards[req.CardID])) {
		return nil, errors.New("study card unavailable")
	}
	for _, l := range logs {
		c := cards[l.CardID]
		if c == nil {
			res.UnlinkedReviews++
			continue
		}
		c.Reviews++
		decks[c.DeckID].Reviews++
		if req.Action == "activity" && matches(c) {
			res.Activity.recordReview(l)
		}
		if req.Action == "history" && matches(c) {
			res.Reviews = append(res.Reviews, StudyReview{l.ID, c.ID, c.BlockID, c.DeckID, l.Reviewed, l.Rating, l.State, l.ScheduledDays, l.ElapsedDays})
		}
	}
	start := max(req.Page-1, 0) * 50
	switch req.Action {
	case "cards":
		slices.SortFunc(res.Cards, func(a, b *StudyCard) int {
			if cmp := a.Due.Compare(b.Due); cmp != 0 {
				return cmp
			}
			return strings.Compare(a.ID, b.ID)
		})
		res.Total = len(res.Cards)
		res.Cards = res.Cards[min(start, res.Total):min(start+50, res.Total)]
	case "history":
		slices.SortFunc(res.Reviews, func(a, b StudyReview) int {
			if a.Reviewed > b.Reviewed {
				return -1
			}
			if a.Reviewed < b.Reviewed {
				return 1
			}
			return strings.Compare(b.ID, a.ID)
		})
		res.Total = len(res.Reviews)
		res.Reviews = res.Reviews[min(start, res.Total):min(start+50, res.Total)]
	}
	if start+50 < res.Total {
		res.NextPage = start/50 + 2
	}
	if isSyncingStorages() {
		return nil, errors.New("study storage is syncing")
	}
	return res, nil
}
