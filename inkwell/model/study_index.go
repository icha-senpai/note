// Scribli - Refactor your thinking
// SPDX-License-Identifier: AGPL-3.0-or-later

package model

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"time"

	"github.com/icha-senpai/note/inkwell/filesys"
	"github.com/icha-senpai/note/inkwell/util"
	"github.com/icha-senpai/note/third_party/forks/filelock"
	"github.com/icha-senpai/note/third_party/forks/lute/ast"
	"github.com/icha-senpai/note/third_party/forks/riff"
	"github.com/vmihailenco/msgpack/v5"
)

type StudyIndexStatus struct {
	Damaged    bool   `json:"damaged,omitempty"`
	Version    int    `json:"version"`
	Generation string `json:"generation"`
	Revision   string `json:"revision"`
	BackupID   string `json:"backupID"`
	Current    bool   `json:"current"`
}

// The native files remain authoritative. Only the local projection changes
// format; old inkwells never have to understand or round-trip this index.
type studyIndex struct {
	Status StudyIndexStatus
	Cards  map[string]*StudyCard
	Decks  []*StudyDeck
	Logs   []*riff.Log
	Bytes  int64
}

type StudyDay struct {
	Date    string `json:"date"`
	Reviews int    `json:"reviews"`
	Again   int    `json:"again"`
	Hard    int    `json:"hard"`
	Good    int    `json:"good"`
	Easy    int    `json:"easy"`
	Due     int    `json:"due"`
}

type StudyActivity struct {
	Today      string      `json:"today"`
	New        int         `json:"new"`
	Overdue    int         `json:"overdue"`
	Reviews    int         `json:"reviews"`
	ActiveDays int         `json:"activeDays"`
	History    []*StudyDay `json:"history"`
	Forecast   []*StudyDay `json:"forecast"`
	past       map[string]*StudyDay
	future     map[string]*StudyDay
}

func newStudyActivity(days int, now time.Time) *StudyActivity {
	if days == 0 {
		days = 14
	}
	a := &StudyActivity{Today: now.Format(time.DateOnly), past: map[string]*StudyDay{}, future: map[string]*StudyDay{}}
	for i := range days {
		past := &StudyDay{Date: now.AddDate(0, 0, -i).Format(time.DateOnly)}
		future := &StudyDay{Date: now.AddDate(0, 0, i).Format(time.DateOnly)}
		a.past[past.Date], a.future[future.Date] = past, future
		a.History = append(a.History, past)
		a.Forecast = append(a.Forecast, future)
	}
	return a
}

func (a *StudyActivity) recordCard(c *StudyCard) {
	if c.State == riff.New {
		a.New++
		return
	}
	date := c.Due.Local().Format(time.DateOnly)
	if date < a.Today {
		a.Overdue++
	} else if day := a.future[date]; day != nil {
		day.Due++
	}
}

func (a *StudyActivity) recordReview(log *riff.Log) {
	day := a.past[time.Unix(log.Reviewed, 0).Format(time.DateOnly)]
	if day == nil {
		return
	}
	if day.Reviews == 0 {
		a.ActiveDays++
	}
	day.Reviews++
	a.Reviews++
	switch log.Rating {
	case riff.Again:
		day.Again++
	case riff.Hard:
		day.Hard++
	case riff.Good:
		day.Good++
	case riff.Easy:
		day.Easy++
	}
}

func studyIndexPath() string { return filepath.Join(studyBackupDir(), "activity-v2.msgpack") }

func readStudyIndex() (*studyIndex, error) {
	path := studyIndexPath()
	if util.IsSymlinkPath(studyBackupDir()) || util.IsSymlinkPath(path) {
		return nil, errors.New("invalid study index location")
	}
	data, err := os.ReadFile(path)
	if os.IsNotExist(err) {
		return nil, nil
	}
	var idx studyIndex
	if err != nil {
		return nil, errors.New("cannot read the local study index")
	}
	if len(data) <= 64 || resourceHash(data[64:]) != string(data[:64]) || !studyDecode(data[64:], &idx) || idx.Status.Version != 2 || !ast.IsNodeIDPattern(idx.Status.Generation) || !ast.IsNodeIDPattern(idx.Status.BackupID) {
		// Bind a retirement preview to these exact bytes without trusting
		// metadata from the damaged projection or overwriting a future format.
		return &studyIndex{Status: StudyIndexStatus{Version: 2, Damaged: true, Generation: resourceHash(data)}}, nil
	}
	return &idx, nil
}

func publishStudyIndex(idx *studyIndex) error {
	raw, err := msgpack.Marshal(idx)
	if err != nil {
		return err
	}
	file := studyIndexPath()
	filelock.Lock(file)
	defer filelock.Unlock(file)
	return filesys.ReplaceLockedFile(file, append([]byte(resourceHash(raw)), raw...))
}

func studyIndexAction(req StudyRequest, files map[string][]byte, revision string) (*StudyResult, error) {
	if req.Days < 0 || req.Days > 90 {
		return nil, errors.New("study window must be 1 to 90 days")
	}
	idx, err := readStudyIndex()
	if err != nil {
		return nil, err
	}
	status := StudyIndexStatus{Version: 1}
	if idx != nil {
		status = idx.Status
		status.Current = status.Revision == revision
	}
	if req.Action == "activity" {
		if status.Current {
			decks := map[string]*StudyDeck{}
			for _, d := range idx.Decks {
				decks[d.ID] = d
			}
			if req.DeckID != "" && decks[req.DeckID] == nil {
				return nil, errors.New("study deck unavailable")
			}
			res := &StudyResult{Index: &status, Revision: revision, Decks: idx.Decks, StoredCards: len(idx.Cards), StoredReviews: len(idx.Logs), Bytes: idx.Bytes, Cards: []*StudyCard{}, Reviews: []StudyReview{}}
			return projectStudy(req, res, idx.Cards, decks, idx.Logs, time.Now())
		}
		// A legacy client may have updated the collection. Never serve the
		// stale generation or silently turn an MCP read into a disk write.
		res, e := inspectStudy(req, files, revision)
		if e != nil {
			return nil, e
		}
		res.Index = &status
		return res, nil
	}
	if req.Revision != revision {
		return nil, errors.New("review the current study revision first")
	}
	rollback := req.Action == "preview_rollback" || req.Action == "rollback_migration"
	refresh := req.Action == "refresh_index"
	if status.Damaged && !rollback {
		return nil, errors.New("disable the damaged study index before rebuilding")
	}
	if (rollback || refresh) != (idx != nil) {
		return nil, errors.New("study index state changed; refresh first")
	}
	next := &studyIndex{}
	res, err := inspectStudyInto(StudyRequest{Action: "inventory"}, files, revision, next)
	if err != nil {
		return nil, err
	}
	res.Index = &status
	if len(files) == 0 {
		return nil, errors.New("no study files to migrate")
	}
	raw, _ := json.Marshal([]any{"study-index-v2", util.WorkspaceEpoch(), revision, status, rollback})
	res.Plan = resourceHash(raw)
	if req.Action == "preview_migration" || req.Action == "preview_rollback" {
		return res, nil
	}
	if !refresh && req.Plan != res.Plan {
		return nil, errors.New("study migration preview expired")
	}
	if rollback {
		// Deactivation must not restore old schedules over subsequent reviews.
		if err = os.Rename(studyIndexPath(), filepath.Join(studyBackupDir(), "retired-"+ast.NewNodeID()+".msgpack")); err != nil {
			return nil, err
		}
		res.Index = &StudyIndexStatus{Version: 1}
		res.Plan = ""
		return res, nil
	}
	if !refresh {
		saved, e := studyBackupAction(StudyRequest{Action: "backup", Name: "Before study index upgrade", Revision: revision}, files, revision)
		if e != nil {
			return nil, e
		}
		res.Backup = saved.Backup
		status.BackupID = saved.Backup.ID
	}
	if _, rev, e := readStudyFiles(getRiffDir(), true); e != nil || rev != revision {
		return nil, errors.New("study files changed during migration")
	}
	next.Status = StudyIndexStatus{Version: 2, Generation: ast.NewNodeID(), Revision: revision, BackupID: status.BackupID, Current: true}
	if err = publishStudyIndex(next); err != nil {
		return nil, err
	}
	res.Index = &next.Status
	res.Plan = ""
	return res, nil
}
