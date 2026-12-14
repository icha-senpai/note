// SPDX-License-Identifier: AGPL-3.0-or-later

package model

import (
	"errors"
	"maps"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/icha-senpai/note/inkwell/util"
	"github.com/icha-senpai/note/third_party/forks/dejavu"
	"github.com/icha-senpai/note/third_party/forks/dejavu/entity"
	"github.com/icha-senpai/note/third_party/forks/lute/ast"
)

func studySyncPaths(files []*entity.File) map[string]string {
	paths := map[string]string{}
	for _, f := range files {
		if name, ok := strings.CutPrefix(f.Path, "/storage/riff/"); ok {
			paths[name] = strings.Join(f.Chunks, ":")
		}
	}
	return paths
}

// Upload-only does not fetch remote chunks. Do not replace unseen history
// with a local generation that has never incorporated those reviews.
func checkStudyUpload(local, remote, base []*entity.File) error {
	incoming := studySyncPaths(remote)
	if !maps.Equal(incoming, studySyncPaths(local)) && !maps.Equal(incoming, studySyncPaths(base)) {
		return errors.New("remote study files changed; download first and review local study backups before uploading")
	}
	return nil
}

// Run before the repository resolves individual files. The losing generation
// can include a schedule and several log months, not just the conflict file.
func preserveStudySync(repo *dejavu.Repo, download bool) func(local, remote, base []*entity.File) error {
	return func(local, remote, base []*entity.File) error {
		current, incoming, previous := studySyncPaths(local), studySyncPaths(remote), studySyncPaths(base)
		if len(current) == 0 || maps.Equal(current, incoming) || maps.Equal(current, previous) || !download && maps.Equal(incoming, previous) {
			return nil
		}
		if filepath.Clean(repo.DataPath) != filepath.Clean(util.DataDir) || util.IsSymlinkPath(studyBackupDir()) {
			return errors.New("invalid study sync workspace")
		}
		live, _, err := readStudyFiles(getRiffDir(), true)
		if err != nil {
			return err
		}
		if err = keepStudyGeneration(live, "Local before sync"); err != nil {
			return err
		}
		if len(incoming) == 0 {
			return nil
		}
		other := map[string][]byte{}
		for _, f := range remote {
			name, ok := strings.CutPrefix(f.Path, "/storage/riff/")
			if !ok {
				continue
			}
			month, log := strings.CutPrefix(name, "logs/")
			if log {
				if _, err := time.Parse("200601.msgpack", month); err != nil {
					return errors.New("unsupported incoming study log")
				}
			} else if ext := filepath.Ext(name); ext != ".deck" && ext != ".cards" || !ast.IsNodeIDPattern(strings.TrimSuffix(name, ext)) {
				return errors.New("unsupported incoming study file")
			}
			raw, err := repo.OpenFile(f)
			if err != nil || int64(len(raw)) != f.Size || other[name] != nil {
				return errors.New("cannot verify incoming study generation")
			}
			other[name] = raw
		}
		return keepStudyGeneration(other, "Incoming before sync")
	}
}

func keepStudyGeneration(files map[string][]byte, label string) error {
	revision := studyRevision(files)
	if len(files) == 0 {
		return nil
	}
	res, err := inspectStudy(StudyRequest{Action: "sync_inventory"}, files, revision)
	if err != nil {
		return err
	}
	list, err := listStudyBackups()
	if err != nil {
		return err
	}
	for _, b := range list.Backups {
		if b.Revision == revision {
			if _, got, e := readStudyFiles(filepath.Join(studyBackupDir(), b.ID, "riff"), true); e == nil && got == revision {
				return nil
			}
		}
	}
	now := time.Now().UTC()
	return saveStudyGeneration(files, &StudyBackup{Version: 1, ID: ast.NewNodeID(), Name: label + " " + now.Format(time.RFC3339), Created: now,
		Revision: revision, Cards: res.StoredCards, Reviews: res.StoredReviews, Bytes: res.Bytes})
}

func saveStudyGeneration(files map[string][]byte, b *StudyBackup) error {
	root := studyBackupDir()
	if err := os.MkdirAll(root, 0700); err != nil {
		return err
	}
	stage, err := stageStudyFiles(files, b.Revision)
	if err != nil {
		return err
	}
	if err = writeStudyManifest(stage, b); err != nil {
		return err
	}
	return os.Rename(stage, filepath.Join(root, b.ID))
}
