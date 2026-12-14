// Scribli - Refactor your thinking
// SPDX-License-Identifier: AGPL-3.0-or-later

package model

import (
	"bytes"
	"encoding/json"
	"errors"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/icha-senpai/note/inkwell/util"
	"github.com/icha-senpai/note/third_party/forks/lute/ast"
	"github.com/icha-senpai/note/third_party/forks/riff"
	"github.com/vmihailenco/msgpack/v5"
)

type StudyBackup struct {
	Version  int       `json:"version"`
	ID       string    `json:"id"`
	Name     string    `json:"name"`
	Created  time.Time `json:"created"`
	Revision string    `json:"revision"`
	Cards    int       `json:"cards"`
	Reviews  int       `json:"reviews"`
	Bytes    int64     `json:"bytes"`
}

// Keep recovery copies outside the synchronized data tree and on the same
// volume, so switching generations never involves a per-file overwrite.
func studyBackupDir() string {
	return filepath.Join(filepath.Dir(filepath.Clean(util.DataDir)), "study-backups")
}

func studyManifest(dir string) (*StudyBackup, error) {
	path := filepath.Join(dir, "manifest.json")
	if util.IsSymlinkPath(studyBackupDir()) || util.IsSymlinkPath(dir) || util.IsSymlinkPath(path) {
		return nil, errors.New("invalid study backup path")
	}
	raw, err := os.ReadFile(path)
	var b StudyBackup
	if err != nil || json.Unmarshal(raw, &b) != nil || b.Version != 1 || !ast.IsNodeIDPattern(b.ID) || len(b.Revision) != 64 {
		return nil, errors.New("invalid study backup metadata")
	}
	return &b, nil
}

func listStudyBackups() (*StudyResult, error) {
	root := studyBackupDir()
	if util.IsSymlinkPath(root) {
		return nil, errors.New("invalid study backup directory")
	}
	res := &StudyResult{}
	dirs, err := os.ReadDir(root)
	if os.IsNotExist(err) {
		return res, nil
	}
	if err != nil {
		return nil, err
	}
	for _, entry := range dirs {
		if !ast.IsNodeIDPattern(entry.Name()) {
			continue
		}
		b, err := studyManifest(filepath.Join(root, entry.Name()))
		if err != nil || b.ID != entry.Name() {
			return nil, errors.New("study backup metadata unavailable")
		}
		res.Backups = append(res.Backups, *b)
	}
	slices.SortFunc(res.Backups, func(a, b StudyBackup) int { return b.Created.Compare(a.Created) })
	return res, nil
}

func stageStudyFiles(files map[string][]byte, revision string) (string, error) {
	root, err := os.MkdirTemp(studyBackupDir(), ".stage-")
	if err != nil {
		return "", err
	}
	dir := filepath.Join(root, "riff")
	if err = os.MkdirAll(filepath.Join(dir, "logs"), 0700); err != nil {
		return "", err
	}
	for name, raw := range files {
		if err = os.WriteFile(filepath.Join(dir, name), raw, 0600); err != nil {
			return "", err
		}
	}
	if _, got, e := readStudyFiles(dir, true); e != nil || got != revision {
		return "", errors.New("study copy verification failed")
	}
	return root, nil
}

func writeStudyManifest(dir string, b *StudyBackup) error {
	raw, err := json.Marshal(b)
	if err != nil {
		return err
	}
	return os.WriteFile(filepath.Join(dir, "manifest.json"), raw, 0600)
}

// The old directory remains retrievable even if the process stops between
// renames. If the second rename never happened, put the original back.
func finishStudySwap() error {
	root := studyBackupDir()
	pending := filepath.Join(root, ".pending")
	if _, err := os.Lstat(pending); os.IsNotExist(err) {
		return nil
	}
	b, err := studyManifest(pending)
	if err != nil {
		return err
	}
	old := filepath.Join(pending, "riff")
	destination := filepath.Join(root, b.ID)
	if _, err = os.Lstat(old); os.IsNotExist(err) {
		return os.Rename(pending, filepath.Join(root, ".unused-"+b.ID))
	}
	if _, rev, e := readStudyFiles(old, true); e != nil || rev != b.Revision {
		return errors.New("interrupted study restore requires recovery")
	}
	if _, err = os.Lstat(getRiffDir()); os.IsNotExist(err) {
		if err = os.Rename(old, getRiffDir()); err != nil {
			return err
		}
		destination = filepath.Join(root, ".unused-"+b.ID)
	}
	return os.Rename(pending, destination)
}

func studyScheduleDiff(live, target map[string][]byte) (int, error) {
	changed := 0
	mismatch := errors.New("deck or card membership changed; restore would conflict with source blocks")
	for name := range target {
		if !strings.HasPrefix(name, "logs/") && live[name] == nil {
			return 0, mismatch
		}
	}
	for name, raw := range live {
		if strings.HasPrefix(name, "logs/") {
			continue
		}
		if target[name] == nil {
			return 0, mismatch
		}
		if !strings.HasSuffix(name, ".cards") {
			continue
		}
		var a, b map[string]*riff.FSRSCard
		if !studyDecode(raw, &a) || !studyDecode(target[name], &b) || len(a) != len(b) {
			return 0, mismatch
		}
		for id, c := range a {
			other := b[id]
			if other == nil || other.BlockID() != c.BlockID() {
				return 0, mismatch
			}
			if *c.C != *other.C {
				changed++
			}
		}
	}
	return changed, nil
}

type StudyReviewDiff struct {
	LiveOnly   int `json:"liveOnly"`
	BackupOnly int `json:"backupOnly"`
	Changed    int `json:"changed"`
	Unchanged  int `json:"unchanged"`
}

// Equal review totals can hide divergent offline edits. Match by permanent
// log identity, not by month file, schedule or timestamp.
func compareStudyReviews(live, backup map[string][]byte) (*StudyReviewDiff, error) {
	diff := &StudyReviewDiff{}
	current := map[string]*riff.Log{}
	for i, files := range []map[string][]byte{live, backup} {
		for name, raw := range files {
			if !strings.HasPrefix(name, "logs/") {
				continue
			}
			var logs []*riff.Log
			if !studyDecode(raw, &logs) {
				return nil, errors.New("cannot compare study history")
			}
			for _, entry := range logs {
				if entry == nil {
					return nil, errors.New("invalid study history entry")
				}
				if i == 0 {
					current[entry.ID] = entry
					continue
				}
				if previous := current[entry.ID]; previous == nil {
					diff.BackupOnly++
				} else if *previous != *entry {
					diff.Changed++
				} else {
					diff.Unchanged++
				}
				delete(current, entry.ID)
			}
		}
	}
	diff.LiveOnly = len(current)
	return diff, nil
}

// Preserve opaque MessagePack fields and live deck metadata. Never replay
// ratings into FSRS: resets and corrections are not inferable from logs.
func mergeStudyFiles(live, backup map[string][]byte, schedules string) (map[string][]byte, error) {
	out := maps.Clone(live)
	seen := map[string]msgpack.RawMessage{}
	for i, files := range []map[string][]byte{live, backup} {
		for name, raw := range files {
			if !strings.HasPrefix(name, "logs/") {
				if i == 1 && schedules == "backup" && strings.HasSuffix(name, ".cards") {
					out[name] = raw
				}
				continue
			}
			var entries, additions []msgpack.RawMessage
			if !studyDecode(raw, &entries) {
				return nil, errors.New("unreadable study month")
			}
			for _, entry := range entries {
				var log riff.Log
				if !studyDecode(entry, &log) || log.ID == "" {
					return nil, errors.New("invalid study review")
				}
				if prior, ok := seen[log.ID]; ok {
					if !bytes.Equal(prior, entry) {
						return nil, errors.New("conflicting versions of the same review; keep both generations and compare before restoring")
					}
					continue
				}
				seen[log.ID] = entry
				if i == 1 {
					additions = append(additions, entry)
				}
			}
			if len(additions) == 0 {
				continue
			}
			var existing []msgpack.RawMessage
			if data, ok := live[name]; ok && !studyDecode(data, &existing) {
				return nil, errors.New("unreadable live study month")
			}
			data, err := msgpack.Marshal(append(existing, additions...))
			if err != nil {
				return nil, err
			}
			out[name] = data
		}
	}
	return out, nil
}

func studyBackupAction(req StudyRequest, files map[string][]byte, revision string) (*StudyResult, error) {
	root := studyBackupDir()
	if util.IsSymlinkPath(root) || util.IsSymlinkPath(util.DataDir) {
		return nil, errors.New("invalid study storage")
	}
	if _, err := os.Lstat(filepath.Join(root, ".pending")); !os.IsNotExist(err) {
		return nil, errors.New("restart to finish study recovery")
	}
	res, err := inspectStudy(StudyRequest{Action: "inventory"}, files, revision)
	if err != nil {
		return nil, err
	}
	if len(files) == 0 {
		return nil, errors.New("no study files to preserve")
	}
	if req.Revision != revision {
		return nil, errors.New("review the current study revision first")
	}
	current := &StudyBackup{Version: 1, ID: ast.NewNodeID(), Name: strings.TrimSpace(req.Name), Created: time.Now().UTC(), Revision: revision, Cards: res.StoredCards, Reviews: res.StoredReviews, Bytes: res.Bytes}
	if req.Action == "backup" {
		if current.Name == "" || len(current.Name) > 256 {
			return nil, errors.New("enter a study backup name")
		}
		if err = saveStudyGeneration(files, current); err != nil {
			return nil, err
		}
		res.Backup = current
		return res, nil
	}
	if !ast.IsNodeIDPattern(req.BackupID) {
		return nil, errors.New("select a study backup")
	}
	dir := filepath.Join(root, req.BackupID)
	b, err := studyManifest(dir)
	if err != nil || b.ID != req.BackupID {
		return nil, errors.New("study backup unavailable")
	}
	target, rev, err := readStudyFiles(filepath.Join(dir, "riff"), true)
	if err != nil || rev != b.Revision {
		return nil, errors.New("damaged study backup")
	}
	check, err := inspectStudy(StudyRequest{Action: "inventory"}, target, rev)
	if err != nil || b.Cards != check.StoredCards || b.Reviews != check.StoredReviews || b.Bytes != check.Bytes {
		return nil, errors.New("inconsistent study backup")
	}
	res.ChangedSchedules, err = studyScheduleDiff(files, target)
	if err != nil {
		return nil, err
	}
	res.ReviewDiff, err = compareStudyReviews(files, target)
	if err != nil {
		return nil, err
	}
	res.Backup = b
	raw, _ := json.Marshal([]any{"restore-study-v1", util.WorkspaceEpoch(), revision, b})
	merge := req.Action == "preview_merge" || req.Action == "merge"
	if merge {
		target, err = mergeStudyFiles(files, target, req.Schedules)
		if err != nil {
			return nil, err
		}
		rev = studyRevision(target)
		check, err = inspectStudy(StudyRequest{Action: "inventory"}, target, rev)
		if err != nil || check.StoredReviews != res.StoredReviews+res.ReviewDiff.BackupOnly {
			return nil, errors.New("merged study history failed verification")
		}
		res.MergedReviews, res.MergedRevision = check.StoredReviews, rev
		raw, _ = json.Marshal([]any{"merge-study-v1", util.WorkspaceEpoch(), revision, b, req.Schedules, rev})
	}
	res.Plan = resourceHash(raw)
	if req.Action == "preview_restore" || req.Action == "preview_merge" {
		return res, nil
	}
	if req.Plan != res.Plan || revision == rev {
		return nil, errors.New("preview the changed study files before restoring")
	}
	stage, err := stageStudyFiles(target, rev)
	if err != nil {
		return nil, err
	}
	current.Name = "Before restore " + current.Created.Format(time.RFC3339)
	if merge {
		current.Name = "Before merge " + current.Created.Format(time.RFC3339)
	}
	journal, err := os.MkdirTemp(root, ".journal-")
	if err != nil {
		return nil, err
	}
	if err = writeStudyManifest(journal, current); err != nil {
		return nil, err
	}
	pending := filepath.Join(root, ".pending")
	if err = os.Rename(journal, pending); err != nil {
		return nil, err
	}
	if err = os.Rename(getRiffDir(), filepath.Join(pending, "riff")); err == nil {
		if _, got, e := readStudyFiles(filepath.Join(pending, "riff"), true); e != nil || got != revision {
			if back := os.Rename(filepath.Join(pending, "riff"), getRiffDir()); back != nil {
				return nil, back
			}
			err = errors.New("study data changed during restore")
		} else {
			err = os.Rename(filepath.Join(stage, "riff"), getRiffDir())
		}
	}
	if err != nil {
		if e := finishStudySwap(); e != nil {
			return nil, e
		}
		return nil, err
	}
	_ = os.Remove(stage)
	// Reload the active generation even if finalizing the backup name fails.
	loadFlashcardsLocked()
	if _, e := os.Lstat(pending); !os.IsNotExist(e) {
		return nil, errors.New("study files switched; restart to finish recovery")
	}
	IncSync()
	check.Backup, check.Previous, check.ChangedSchedules = b, current, res.ChangedSchedules
	check.ReviewDiff, check.MergedRevision, check.MergedReviews = res.ReviewDiff, res.MergedRevision, res.MergedReviews
	return check, nil
}
