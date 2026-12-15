// Scribli - Refactor your thinking
// SPDX-License-Identifier: AGPL-3.0-or-later

package model

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"syscall"
	"time"

	"github.com/icha-senpai/note/inkwell/treenode"
	"github.com/icha-senpai/note/inkwell/util"
	"github.com/icha-senpai/note/third_party/forks/lute/ast"
	"github.com/icha-senpai/note/third_party/forks/riff"
	"github.com/vmihailenco/msgpack/v5"
)

type StudyBackup struct {
	ImportDecks []string  `json:"importDecks,omitempty"`
	Version     int       `json:"version"`
	ID          string    `json:"id"`
	Name        string    `json:"name"`
	Created     time.Time `json:"created"`
	Revision    string    `json:"revision"`
	Cards       int       `json:"cards"`
	Reviews     int       `json:"reviews"`
	Bytes       int64     `json:"bytes"`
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

// Windows may briefly deny a directory rename while a reader holds a child
// open. Retry just that rename, never replay a reviewed restore.
func renameStudyDirectory(from, to string) error {
	for delay := 10 * time.Millisecond; ; delay *= 2 {
		err := os.Rename(from, to)
		if err == nil || runtime.GOOS != "windows" || delay > 400*time.Millisecond ||
			(!errors.Is(err, os.ErrPermission) && !errors.Is(err, syscall.Errno(32))) {
			return err
		}
		time.Sleep(delay)
	}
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
		return renameStudyDirectory(pending, filepath.Join(root, ".unused-"+b.ID))
	} else if err != nil {
		return err
	}
	if _, rev, e := readStudyFiles(old, true); e != nil {
		return fmt.Errorf("verify pending study backup: %w", e)
	} else if rev != b.Revision {
		return errors.New("interrupted study restore requires recovery")
	}
	if _, err = os.Lstat(getRiffDir()); os.IsNotExist(err) {
		if err = renameStudyDirectory(old, getRiffDir()); err != nil {
			return err
		}
		destination = filepath.Join(root, ".unused-"+b.ID)
	} else if err != nil {
		return err
	}
	return renameStudyDirectory(pending, destination)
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
			if *c.C != *other.C || c.PausedUntil != other.PausedUntil {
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
	return compareSelectedReviews(live, backup, nil)
}

func compareSelectedReviews(live, backup map[string][]byte, selected map[string]bool) (*StudyReviewDiff, error) {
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
				if selected != nil && !selected[entry.CardID] {
					continue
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

// Only the original cards from this notebook are eligible. Keep other
// schedules opaque, even if their deck also contains imported cards.
func restoreImportFiles(box string, b *StudyBackup, live, saved map[string][]byte, selected map[string]bool) (map[string][]byte, error) {
	r, err := notebookReceipt(box)
	if err != nil || r.Incomplete || (r.Format != "apkg" && r.Format != "colpkg") ||
		r.Cards < 1 || r.StudyBackup != b.ID || b.Name != "Anki / "+box {
		return nil, errors.New("no matching Anki import checkpoint")
	}
	out := maps.Clone(live)
	decks := map[string]bool{}
	for _, id := range b.ImportDecks {
		decks[id] = true
	}
	for name, data := range saved {
		if !strings.HasSuffix(name, ".cards") {
			continue
		}
		if len(decks) > 0 && !decks[strings.TrimSuffix(name, ".cards")] {
			continue
		}
		var original, current map[string]msgpack.RawMessage
		if !studyDecode(data, &original) {
			return nil, errors.New("invalid checkpoint schedules")
		}
		changed := false
		for id, raw := range original {
			var c riff.FSRSCard
			if !studyDecode(raw, &c) {
				return nil, errors.New("invalid checkpoint card")
			}
			bt := treenode.GetBlockTree(c.BlockID())
			if bt == nil || bt.BoxID != box {
				continue
			}
			if current == nil && !studyDecode(live[name], &current) {
				return nil, errors.New("imported deck unavailable")
			}
			var now riff.FSRSCard
			if !studyDecode(current[id], &now) || now.BlockID() != c.BlockID() {
				return nil, errors.New("imported card membership changed")
			}
			selected[id] = true
			if *now.C != *c.C || now.PausedUntil != c.PausedUntil {
				current[id] = raw
				changed = true
			}
		}
		if !changed {
			continue
		}
		var buf bytes.Buffer
		enc := msgpack.NewEncoder(&buf)
		if err = enc.EncodeMapLen(len(current)); err != nil {
			return nil, err
		}
		for _, id := range slices.Sorted(maps.Keys(current)) {
			if err = enc.EncodeString(id); err != nil {
				return nil, err
			}
			buf.Write(current[id])
		}
		out[name] = buf.Bytes()
	}
	if len(selected) != r.Cards {
		return nil, errors.New("open the original notebook and check imported card membership")
	}
	// Monthly files mix unrelated cards. Preserve their raw entries and
	// replace only the selected reviews, including months absent on one side.
	months := map[string]bool{}
	for _, files := range []map[string][]byte{live, saved} {
		for name := range files {
			if strings.HasPrefix(name, "logs/") {
				months[name] = true
			}
		}
	}
	for name := range months {
		var kept, old, replacement []msgpack.RawMessage
		for i, data := range [][]byte{live[name], saved[name]} {
			if data == nil {
				continue
			}
			var entries []msgpack.RawMessage
			if !studyDecode(data, &entries) {
				return nil, errors.New("invalid review month")
			}
			for _, entry := range entries {
				var log riff.Log
				if !studyDecode(entry, &log) {
					return nil, errors.New("invalid review entry")
				}
				if selected[log.CardID] {
					if i == 0 {
						old = append(old, entry)
					} else {
						replacement = append(replacement, entry)
					}
				} else if i == 0 {
					kept = append(kept, entry)
				}
			}
		}
		if slices.EqualFunc(old, replacement, func(a, b msgpack.RawMessage) bool { return bytes.Equal(a, b) }) {
			continue
		}
		if len(kept)+len(replacement) == 0 {
			delete(out, name)
			continue
		}
		out[name], err = msgpack.Marshal(append(kept, replacement...))
		if err != nil {
			return nil, err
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
	var selected map[string]bool
	if req.ImportID != "" {
		selected = map[string]bool{}
		target, err = restoreImportFiles(req.ImportID, b, files, target, selected)
		if err != nil {
			return nil, err
		}
		rev = studyRevision(target)
		check, err = inspectStudy(StudyRequest{Action: "inventory"}, target, rev)
		if err != nil {
			return nil, err
		}
	}
	res.ChangedSchedules, err = studyScheduleDiff(files, target)
	if err != nil {
		return nil, err
	}
	res.ReviewDiff, err = compareSelectedReviews(files, target, selected)
	if err != nil {
		return nil, err
	}
	res.Backup = b
	raw, _ := json.Marshal([]any{"restore-study-v1", util.WorkspaceEpoch(), revision, b})
	if req.ImportID != "" {
		raw, _ = json.Marshal([]any{"restore-import-v1", util.WorkspaceEpoch(), revision, b, req.ImportID, rev})
	}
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
	if req.Action == "preview_restore" || req.Action == "preview_restore_import" || req.Action == "preview_merge" {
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
	if err = renameStudyDirectory(journal, pending); err != nil {
		return nil, err
	}
	if err = renameStudyDirectory(getRiffDir(), filepath.Join(pending, "riff")); err == nil {
		if _, got, e := readStudyFiles(filepath.Join(pending, "riff"), true); e != nil || got != revision {
			if back := renameStudyDirectory(filepath.Join(pending, "riff"), getRiffDir()); back != nil {
				return nil, back
			}
			err = errors.New("study data changed during restore")
		} else {
			err = renameStudyDirectory(filepath.Join(stage, "riff"), getRiffDir())
		}
	}
	if err != nil {
		if e := finishStudySwap(); e != nil {
			return nil, e
		}
		return nil, err
	}
	_ = os.Remove(stage)
	// The new generation is live even when the old one cannot yet be archived.
	// Never leave the pre-restore decks in memory over the new files.
	finalizeErr := finishStudySwap()
	reloadErr := loadActiveFlashcardsLocked()
	IncSync()
	if err = errors.Join(finalizeErr, reloadErr); err != nil {
		return nil, fmt.Errorf("study files switched; restart to finish recovery: %w", err)
	}
	check.Backup, check.Previous, check.ChangedSchedules = b, current, res.ChangedSchedules
	check.ReviewDiff, check.MergedRevision, check.MergedReviews = res.ReviewDiff, res.MergedRevision, res.MergedReviews
	return check, nil
}
