// Scribli - Refactor your thinking
// SPDX-License-Identifier: AGPL-3.0-or-later

package model

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/icha-senpai/note/inkwell/conf"
	"github.com/icha-senpai/note/inkwell/treenode"
	"github.com/icha-senpai/note/inkwell/util"
	"github.com/icha-senpai/note/third_party/forks/lute/ast"
)

type NotebookRestore struct {
	Closed    bool   `json:"closed"`
	Notebook  string `json:"notebook"`
	Files     int    `json:"files"`
	Documents int    `json:"documents"`
	Bytes     int64  `json:"bytes"`
	Encrypted bool   `json:"encrypted"`
	Verified  bool   `json:"verified"`
	Occupied  bool   `json:"occupied"`
	Plan      string `json:"plan,omitempty"`
	Restored  bool   `json:"restored,omitempty"`
}

func notebookHistoryLocation(p string) (string, string, error) {
	root, err := validateHistoryPath(p)
	if err != nil {
		return "", "", err
	}
	group := filepath.Dir(root)
	id := filepath.Base(root)
	if filepath.Dir(group) != filepath.Clean(util.HistoryDir) || !ast.IsNodeIDPattern(id) || !strings.HasSuffix(group, "-delete") {
		return "", "", errors.New("select a deleted notebook history entry")
	}
	if _, err = time.Parse("2006-01-02-150405", strings.TrimSuffix(filepath.Base(group), "-delete")); err != nil {
		return "", "", errors.New("invalid notebook history date")
	}
	if util.IsSymlinkPath(util.HistoryDir) || util.IsSymlinkPath(group) || util.IsSymlinkPath(root) {
		return "", "", errors.New("linked notebook history is not supported")
	}
	return root, id, nil
}

func archivedDocID(rel string) string {
	parts := strings.Split(filepath.ToSlash(rel), "/")
	for _, id := range parts[:len(parts)-1] {
		if !ast.IsNodeIDPattern(id) {
			return ""
		}
	}
	id, ok := strings.CutSuffix(parts[len(parts)-1], ".sy")
	if !ok || !ast.IsNodeIDPattern(id) {
		return ""
	}
	return id
}

// Hash paths, directory entries and file bytes in lexical order, independent
// of timestamps. Copy into a private staging directory only on application.
func scanNotebookCopy(root, dest string, report *NotebookRestore) (string, error) {
	return scanNotebookContents(root, dest, report, false)
}

func scanNotebookContents(root, dest string, report *NotebookRestore, migration bool) (string, error) {
	digest := sha256.New()
	seen := map[string]bool{}
	err := filepath.WalkDir(root, func(p string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if util.IsSymlinkPath(p) || entry.Type()&os.ModeSymlink != 0 {
			return errors.New("linked notebook files are not supported")
		}
		if p == root {
			if !entry.IsDir() {
				return errors.New("expected a notebook directory")
			}
			return nil
		}
		rel, err := filepath.Rel(root, p)
		if err != nil {
			return err
		}
		if migration && filepath.ToSlash(rel) == ".scribli/import.json" {
			return nil
		}
		fmt.Fprintf(digest, "%q:%t:", filepath.ToSlash(rel), entry.IsDir())
		if entry.IsDir() {
			if dest != "" {
				return os.Mkdir(filepath.Join(dest, rel), 0700)
			}
			return nil
		}
		info, err := entry.Info()
		if err != nil {
			return err
		}
		if !info.Mode().IsRegular() {
			return errors.New("unexpected notebook file type")
		}
		if migration && filepath.ToSlash(rel) == ".scribli/conf.json" {
			// Creating another notebook renumbers every existing sidebar entry.
			// Ignore only lifecycle state here; the actual archive plan hashes all bytes.
			var cfg map[string]json.RawMessage
			raw, e := os.ReadFile(p)
			if e != nil || json.Unmarshal(raw, &cfg) != nil || cfg == nil {
				return errors.New("invalid notebook settings")
			}
			delete(cfg, "sort")
			delete(cfg, "closed")
			raw, e = json.Marshal(cfg)
			if e != nil {
				return e
			}
			sum := sha256.Sum256(raw)
			digest.Write(sum[:])
			return nil
		}
		f, err := os.Open(p)
		if err != nil {
			return err
		}
		defer f.Close()
		h := sha256.New()
		var out io.Writer = h
		var doc bytes.Buffer
		id := archivedDocID(rel)
		if report != nil && id != "" && !report.Encrypted {
			out = io.MultiWriter(h, &doc)
		}
		var copyFile *os.File
		if dest != "" {
			copyFile, err = os.OpenFile(filepath.Join(dest, rel), os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
			if err != nil {
				return err
			}
			defer copyFile.Close()
			out = io.MultiWriter(h, copyFile)
		}
		n, err := io.Copy(out, f)
		if err != nil {
			return err
		}
		if n != info.Size() {
			return errors.New("notebook changed during inspection")
		}
		if copyFile != nil {
			if err = copyFile.Sync(); err != nil {
				return err
			}
			if err = copyFile.Close(); err != nil {
				return err
			}
			if err = os.Chtimes(filepath.Join(dest, rel), info.ModTime(), info.ModTime()); err != nil {
				return err
			}
		}
		digest.Write(h.Sum(nil))
		if report != nil {
			report.Files++
			report.Bytes += n
			if id != "" {
				report.Documents++
				if seen[id] {
					return errors.New("repeated document ID in notebook history")
				}
				seen[id] = true
				if current := treenode.GetBlockTree(id); current != nil && current.BoxID != report.Notebook {
					return errors.New("document ID already belongs to another open notebook")
				}
				if report.Encrypted {
					if n < 28 {
						return errors.New("truncated encrypted document in notebook history")
					}
				} else {
					var header struct{ ID, Type string }
					if json.Unmarshal(doc.Bytes(), &header) != nil || header.ID != id || header.Type != "NodeDocument" {
						return errors.New("damaged or mismatched document in notebook history")
					}
				}
			}
		}
		return nil
	})
	if err != nil {
		return "", err
	}
	return fmt.Sprintf("%x", digest.Sum(nil)), nil
}

func notebookDigestPath(root string) string { return root + ".sha256" }

func archiveNotebook(root, history string) error {
	return archiveReviewedNotebook(root, history, "")
}

func archiveReviewedNotebook(root, history, expected string) error {
	if _, err := os.Lstat(history); !os.IsNotExist(err) {
		return errors.New("notebook history already exists")
	}
	if util.IsSymlinkPath(util.HistoryDir) || util.IsSymlinkPath(filepath.Dir(history)) {
		return errors.New("invalid history location")
	}
	hash, err := scanNotebookCopy(root, "", nil)
	if err != nil {
		return err
	}
	if expected != "" && expected != hash {
		return errors.New("notebook changed before archival")
	}
	f, err := os.OpenFile(notebookDigestPath(history), os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	_, err = f.WriteString(hash)
	if err == nil {
		err = f.Sync()
	}
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	// Move the original directory intact. Never copy then recursively remove
	// a potentially newer set of files. Cross-volume moves fail closed.
	if err == nil {
		err = os.Rename(root, history)
	}
	if err != nil {
		os.Remove(f.Name())
	}
	return err
}

func PreviewNotebookRestore(p string) (*NotebookRestore, error) {
	root, id, err := notebookHistoryLocation(p)
	if err != nil {
		return nil, err
	}
	report := &NotebookRestore{Notebook: id}
	var cfg conf.BoxConf
	if recoveryMetadata(filepath.Join(root, ".scribli", "conf.json"), &cfg) != "present" || strings.TrimSpace(cfg.Name) == "" {
		return nil, errors.New("missing or damaged notebook configuration")
	}
	report.Encrypted = cfg.Encrypted
	report.Closed = cfg.Closed
	var backup conf.BoxEncryption
	state := recoveryMetadata(filepath.Join(root, ".scribli", "notebook-crypt-backup.json"), &backup)
	if cfg.Encrypted {
		if envelopeStatus("present", cfg.BoxCrypt) != "present" || state != "missing" && (envelopeStatus(state, &backup) != "present" || !bytes.Equal(cfg.BoxCrypt.WrappedDEK, backup.WrappedDEK) || cfg.BoxCrypt.Spec != backup.Spec) {
			return nil, errors.New("check notebook encryption recovery files before restoring")
		}
	} else if cfg.BoxCrypt != nil || state != "missing" {
		return nil, errors.New("inconsistent notebook encryption configuration")
	}
	hash, err := scanNotebookCopy(root, "", report)
	if err != nil {
		return nil, err
	}
	sidecar := notebookDigestPath(root)
	if util.IsSymlinkPath(sidecar) {
		return nil, errors.New("invalid notebook digest location")
	}
	if recorded, readErr := os.ReadFile(sidecar); readErr == nil {
		if string(recorded) != hash {
			return nil, errors.New("notebook history does not match its saved digest")
		}
		report.Verified = true
	} else if !os.IsNotExist(readErr) {
		return nil, readErr
	}
	if _, err = os.Lstat(filepath.Join(util.DataDir, id)); err == nil {
		report.Occupied = true
		return report, nil
	} else if !os.IsNotExist(err) {
		return nil, err
	}
	raw, _ := json.Marshal([]any{util.WorkspaceEpoch(), root, hash, report.Verified})
	report.Plan = resourceHash(raw)
	return report, nil
}

func RestoreNotebookHistory(p, plan string) (*NotebookRestore, error) {
	if util.ReadOnly || plan == "" {
		return nil, errors.New("preview notebook recovery before restoring")
	}
	release, err := util.TryWorkspaceWrite()
	if err != nil {
		return nil, err
	}
	defer release()
	root, id, err := notebookHistoryLocation(p)
	if err != nil {
		return nil, err
	}
	if _, busy := boxLock.LoadOrStore(id, true); busy {
		return nil, errors.New("notebook busy")
	}
	defer boxLock.Delete(id)
	report, err := PreviewNotebookRestore(p)
	if err != nil {
		return nil, err
	}
	if report.Occupied {
		return nil, errors.New("notebook already exists; recovery never merges files")
	}
	if report.Plan != plan {
		return nil, errors.New("notebook history changed; preview again")
	}
	stage, err := os.MkdirTemp(filepath.Dir(util.DataDir), ".notebook-restore-")
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(stage)
	hash, err := scanNotebookCopy(root, stage, nil)
	if err != nil {
		return nil, err
	}
	check, err := scanNotebookCopy(stage, "", nil)
	if err != nil {
		return nil, err
	}
	raw, _ := json.Marshal([]any{util.WorkspaceEpoch(), root, hash, report.Verified})
	if check != hash || resourceHash(raw) != plan {
		return nil, errors.New("notebook copy changed; preview again")
	}
	dest := filepath.Join(util.DataDir, id)
	if _, err = os.Lstat(dest); !os.IsNotExist(err) {
		return nil, errors.New("notebook destination no longer available")
	}
	if err = os.Rename(stage, dest); err != nil {
		return nil, err
	}
	report.Restored = true
	report.Plan = ""
	if report.Closed {
		util.PushReloadFiletree()
	} else {
		FullReindex(true)
	}
	IncSync()
	return report, nil
}
