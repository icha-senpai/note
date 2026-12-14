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
	"unicode"

	"github.com/icha-senpai/note/kernel/av"
	"github.com/icha-senpai/note/kernel/util"
	"github.com/icha-senpai/note/third_party/forks/gulu"
	"github.com/icha-senpai/note/third_party/forks/lute/ast"
)

type DatabaseCheckpoint struct {
	SourceCapture string    `json:"sourceCapture,omitempty"`
	ID            string    `json:"id"`
	Name          string    `json:"name"`
	Revision      string    `json:"revision"`
	Created       time.Time `json:"created"`
	Records       int       `json:"records"`
	Fields        int       `json:"fields"`
	Bytes         int64     `json:"bytes"`
}

func checkpointDirectory(box, id string) (string, error) {
	if !ast.IsNodeIDPattern(box) || !ast.IsNodeIDPattern(id) {
		return "", errors.New("invalid checkpoint scope")
	}
	dir := util.DataDir
	for _, part := range []string{box, "storage", "database-checkpoints", id} {
		dir = filepath.Join(dir, part)
		if util.IsSymlinkPath(dir) {
			return "", errors.New("invalid checkpoint directory")
		}
	}
	return dir, nil
}

func checkpointID(box, id, name, revision string) string {
	return "saved-" + resourceHash([]byte(strings.Join([]string{box, id, name, revision}, "\x00")))
}

// Separate small descriptors from immutable native bytes. Listing all
// checkpoints never needs to load every prior copy of the database.
func readCheckpoint(box, id, dir, file string) (DatabaseCheckpoint, error) {
	var cp DatabaseCheckpoint
	path := filepath.Join(dir, file)
	stat, err := os.Lstat(path)
	if err != nil || !stat.Mode().IsRegular() || stat.Size() > 8192 || util.IsSymlinkPath(path) {
		return cp, errors.New("unavailable checkpoint metadata")
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return cp, err
	}
	raw, err = knowledgeCrypt(box, raw, false)
	if err != nil {
		return cp, err
	}
	if json.Unmarshal(raw, &cp) != nil || cp.ID+".json" != file || cp.ID != checkpointID(box, id, cp.Name, cp.Revision) || !validCheckpointHash(cp.Revision) {
		return cp, errors.New("invalid checkpoint metadata")
	}
	path = filepath.Join(dir, cp.Revision+".data")
	stat, err = os.Lstat(path)
	if err != nil || !stat.Mode().IsRegular() || util.IsSymlinkPath(path) || stat.Size() != cp.Bytes {
		return cp, errors.New("missing or incomplete checkpoint")
	}
	return cp, nil
}

func validCheckpointHash(s string) bool {
	return len(s) == 64 && strings.Trim(s, "0123456789abcdef") == ""
}

func checkpointData(box, dir, revision string) ([]byte, error) {
	if !validCheckpointHash(revision) {
		return nil, errors.New("invalid checkpoint revision")
	}
	path := filepath.Join(dir, revision+".data")
	info, err := os.Lstat(path)
	if err != nil || !info.Mode().IsRegular() || util.IsSymlinkPath(path) {
		return nil, errors.New("unavailable checkpoint data")
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	raw, err = knowledgeCrypt(box, raw, false)
	if err != nil || resourceHash(raw) != revision {
		return nil, errors.New("checkpoint data failed verification")
	}
	return raw, nil
}

func listCheckpoints(box, id string, r *DatabaseReport) error {
	dir, err := checkpointDirectory(box, id)
	if err != nil {
		return err
	}
	files, err := os.ReadDir(dir)
	if os.IsNotExist(err) {
		return nil
	}
	if err != nil {
		return err
	}
	for _, entry := range files {
		if entry.Type().IsRegular() {
			if info, e := entry.Info(); e == nil {
				r.CheckpointBytes += info.Size()
			}
		}
		if !strings.HasSuffix(entry.Name(), ".json") {
			continue
		}
		cp, e := readCheckpoint(box, id, dir, entry.Name())
		if e != nil {
			r.UnavailableCheckpoints++
			continue
		}
		r.Checkpoints = append(r.Checkpoints, cp)
	}
	slices.SortStableFunc(r.Checkpoints, func(a, b DatabaseCheckpoint) int { return b.Created.Compare(a.Created) })
	for _, cp := range r.Checkpoints {
		r.Captures = append(r.Captures, cp.ID)
	}
	return nil
}

func saveDatabaseCheckpoint(box, id, name, revision string) (DatabaseCheckpoint, error) {
	return retainDatabaseVersion(box, id, name, revision, "")
}

func retainDatabaseVersion(box, id, name, revision, capture string) (DatabaseCheckpoint, error) {
	var cp DatabaseCheckpoint
	name = strings.TrimSpace(name)
	if name == "" || len(name) > 256 || strings.IndexFunc(name, unicode.IsControl) >= 0 {
		return cp, errors.New("enter a checkpoint name up to 256 bytes")
	}
	dir, err := checkpointDirectory(box, id)
	if err != nil {
		return cp, err
	}
	var raw []byte
	if capture != "" {
		if strings.HasPrefix(capture, "saved-") {
			return cp, errors.New("select an ordinary history capture")
		}
		raw, err = reportData(box, id, &DatabaseReport{Capture: capture})
	} else {
		scope := ""
		if IsEncryptedBox(box) {
			scope = box
		}
		raw, err = av.ReadAttributeViewDataInBoxLocked(id, scope)
	}
	if err != nil {
		return cp, err
	}
	if resourceHash(raw) != revision {
		return cp, av.ErrDatabaseChanged
	}
	db, err := av.DecodeDatabaseForInspection(raw, id)
	if err != nil {
		return cp, err
	}
	primary, _, err := transferColumns(db)
	if err != nil {
		return cp, err
	}
	cp = DatabaseCheckpoint{ID: checkpointID(box, id, name, revision), Revision: revision, Name: name, Created: time.Now().UTC(), Records: len(primary.Values), Fields: len(db.KeyValues)}
	cp.SourceCapture = capture
	if err = os.MkdirAll(dir, 0700); err != nil {
		return cp, err
	}
	path := filepath.Join(dir, revision+".data")
	if _, err = os.Lstat(path); os.IsNotExist(err) {
		data, e := knowledgeCrypt(box, raw, true)
		if e != nil {
			return cp, e
		}
		if e = gulu.File.WriteFileSafer(path, data, 0600); e != nil {
			return cp, e
		}
	} else if err != nil {
		return cp, err
	}
	// Publish the name last. A retry can reuse a verified payload left
	// behind by an interrupted write without changing any existing label.
	if _, err = checkpointData(box, dir, revision); err != nil {
		return cp, err
	}
	stat, err := os.Lstat(path)
	if err != nil {
		return cp, err
	}
	cp.Bytes = stat.Size()
	return publishCheckpoint(box, id, dir, cp)
}

func publishCheckpoint(box, id, dir string, cp DatabaseCheckpoint) (DatabaseCheckpoint, error) {
	file := cp.ID + ".json"
	path := filepath.Join(dir, file)
	if _, err := os.Lstat(path); err == nil {
		existing, e := readCheckpoint(box, id, dir, file)
		if e == nil && existing.SourceCapture != cp.SourceCapture {
			return DatabaseCheckpoint{}, errors.New("this checkpoint name already identifies another source; choose a new name")
		}
		return existing, e
	} else if !os.IsNotExist(err) {
		return cp, err
	}
	data, err := json.Marshal(cp)
	if err != nil {
		return cp, err
	}
	data, err = knowledgeCrypt(box, data, true)
	if err != nil {
		return cp, err
	}
	if err = gulu.File.WriteFileSafer(path, data, 0600); err != nil {
		return cp, err
	}
	IncSync()
	return cp, nil
}

type CheckpointAudit struct {
	Bytes         int64            `json:"bytes"`
	Verified      int              `json:"verified"`
	Damaged       int              `json:"damaged"`
	InvalidLabels int              `json:"invalidLabels"`
	SharedBytes   int64            `json:"sharedBytes"`
	Recoverable   int              `json:"recoverable"`
	Copies        []CheckpointCopy `json:"copies"`
}

type CheckpointCopy struct {
	Revision string   `json:"revision"`
	Bytes    int64    `json:"bytes"`
	Records  int      `json:"records"`
	Fields   int      `json:"fields"`
	Labels   []string `json:"labels"`
	Verified bool     `json:"verified"`
	Plan     string   `json:"plan,omitempty"`
}

// Normal report discovery only stats the payloads. Explicit verification
// decrypts and inspects each distinct revision once, regardless of alias count.
func auditCheckpoints(box, id string) (*CheckpointAudit, error) {
	dir, err := checkpointDirectory(box, id)
	if err != nil {
		return nil, err
	}
	a := &CheckpointAudit{Copies: []CheckpointCopy{}}
	files, err := os.ReadDir(dir)
	if os.IsNotExist(err) {
		return a, nil
	}
	if err != nil {
		return nil, err
	}
	labels := map[string][]DatabaseCheckpoint{}
	for _, f := range files {
		info, e := f.Info()
		if e != nil {
			return nil, e
		}
		if info.Mode().IsRegular() {
			a.Bytes += info.Size()
		}
		if !strings.HasSuffix(f.Name(), ".json") {
			continue
		}
		cp, e := readCheckpoint(box, id, dir, f.Name())
		if e != nil {
			a.InvalidLabels++
			continue
		}
		labels[cp.Revision] = append(labels[cp.Revision], cp)
	}
	for _, f := range files {
		rev, ok := strings.CutSuffix(f.Name(), ".data")
		if !ok {
			continue
		}
		if !validCheckpointHash(rev) {
			a.Damaged++
			continue
		}
		info, e := f.Info()
		if e != nil {
			return nil, e
		}
		c := CheckpointCopy{Revision: rev, Bytes: info.Size(), Labels: []string{}}
		raw, e := checkpointData(box, dir, rev)
		if e == nil {
			db, decodeErr := av.DecodeDatabaseForInspection(raw, id)
			if decodeErr == nil {
				if primary, _, checkErr := transferColumns(db); checkErr == nil {
					c.Records, c.Fields, c.Verified = len(primary.Values), len(db.KeyValues), true
				}
			}
		}
		for _, label := range labels[rev] {
			if c.Verified && (label.Records != c.Records || label.Fields != c.Fields) {
				a.InvalidLabels++
				continue
			}
			c.Labels = append(c.Labels, label.ID)
		}
		if !c.Verified {
			a.Damaged++
		} else {
			a.Verified++
			if len(c.Labels) == 0 {
				a.Recoverable++
				c.Plan = resourceHash([]byte(strings.Join([]string{"recover-checkpoint", util.WorkspaceEpoch(), box, id, rev}, "\x00")))
			} else {
				a.SharedBytes += int64(len(c.Labels)-1) * c.Bytes
			}
		}
		a.Copies = append(a.Copies, c)
	}
	return a, nil
}

func recoverCheckpoint(req KnowledgeRequest, id string, audit *CheckpointAudit) (DatabaseCheckpoint, error) {
	var cp DatabaseCheckpoint
	name := strings.TrimSpace(req.CheckpointName)
	if name == "" || len(name) > 256 || strings.IndexFunc(name, unicode.IsControl) >= 0 {
		return cp, errors.New("enter a checkpoint name up to 256 bytes")
	}
	for _, c := range audit.Copies {
		if c.Revision != req.DatabaseRevision || c.Plan == "" || c.Plan != req.Plan {
			continue
		}
		dir, err := checkpointDirectory(req.Notebook, id)
		if err != nil {
			return cp, err
		}
		cp = DatabaseCheckpoint{ID: checkpointID(req.Notebook, id, name, c.Revision), Name: name, Revision: c.Revision, Records: c.Records, Fields: c.Fields, Bytes: c.Bytes, Created: time.Now().UTC()}
		if _, err = os.Lstat(filepath.Join(dir, cp.ID+".json")); !os.IsNotExist(err) {
			return DatabaseCheckpoint{}, errors.New("checkpoint label already exists; choose a different name")
		}
		return publishCheckpoint(req.Notebook, id, dir, cp)
	}
	return cp, errors.New("checkpoint unavailable or already named; verify copies again")
}
