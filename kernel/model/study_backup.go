// Scribli - Refactor your thinking
// SPDX-License-Identifier: AGPL-3.0-or-later

package model

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/icha-senpai/note/kernel/util"
	"github.com/icha-senpai/note/third_party/forks/lute/ast"
	"github.com/icha-senpai/note/third_party/forks/riff"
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
		if err = os.MkdirAll(root, 0700); err != nil {
			return nil, err
		}
		stage, e := stageStudyFiles(files, revision)
		if e != nil {
			return nil, e
		}
		if err = writeStudyManifest(stage, current); err != nil {
			return nil, err
		}
		if err = os.Rename(stage, filepath.Join(root, current.ID)); err != nil {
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
	res.Backup = b
	raw, _ := json.Marshal([]any{"restore-study-v1", util.WorkspaceEpoch(), revision, b})
	res.Plan = resourceHash(raw)
	if req.Action == "preview_restore" {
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
	return check, nil
}
