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

	"github.com/icha-senpai/note/inkwell/av"
	"github.com/icha-senpai/note/inkwell/filesys"
	"github.com/icha-senpai/note/inkwell/util"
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

type CheckpointRetention struct {
	ID        string `json:"id"`
	Remaining int    `json:"remaining"`
	Bytes     int64  `json:"bytes"`
	Plan      string `json:"plan"`
}

// Called under the knowledge and notebook locks. Retire the descriptor first:
// an interruption can leave a recoverable unnamed payload, never a broken alias.
func retireCheckpoint(box, id, label, source, plan string, apply bool) (*CheckpointRetention, error) {
	dir, err := checkpointDirectory(box, id)
	if err != nil || !strings.HasPrefix(label, "saved-") || !validCheckpointHash(strings.TrimPrefix(label, "saved-")) {
		return nil, errors.New("select a saved checkpoint")
	}
	cp, err := readCheckpoint(box, id, dir, label+".json")
	if err != nil {
		return nil, err
	}
	audit, err := auditCheckpoints(box, id)
	if err != nil || audit.InvalidLabels != 0 || len(audit.Missing) != 0 {
		return nil, errors.New("verify and repair checkpoint labels first")
	}
	for _, copy := range audit.Copies {
		if !copy.Verified || !slices.Contains(copy.Labels, label) {
			continue
		}
		files := []string{label + ".json"}
		if len(copy.Labels) == 1 {
			files = append(files, cp.Revision+".data")
		}
		result := &CheckpointRetention{ID: label, Remaining: len(copy.Labels) - 1}
		parts := []string{"retire", util.WorkspaceEpoch(), box, id, source, label, cp.Revision}
		for _, alias := range copy.Labels {
			raw, e := os.ReadFile(filepath.Join(dir, alias+".json"))
			if e != nil {
				return nil, e
			}
			parts = append(parts, alias, resourceHash(raw))
			if alias == label {
				result.Bytes = int64(len(raw))
			}
		}
		if result.Remaining == 0 {
			result.Bytes += cp.Bytes
		}
		result.Plan = resourceHash([]byte(strings.Join(parts, "\x00")))
		if !apply {
			return result, nil
		}
		if plan != result.Plan || util.HistoryDir == "" || util.IsSymlinkPath(util.HistoryDir) {
			return nil, errors.New("checkpoint changed; review retention again")
		}
		history, e := getHistoryDir(HistoryOpClean)
		if e != nil || util.IsSymlinkPath(history) {
			return nil, errors.New("local history unavailable")
		}
		target, e := os.MkdirTemp(history, "checkpoint-")
		if e != nil {
			return nil, e
		}
		for i, file := range files {
			if e = os.Rename(filepath.Join(dir, file), filepath.Join(target, file)); e != nil {
				if i > 0 {
					if rollback := os.Rename(filepath.Join(target, files[0]), filepath.Join(dir, files[0])); rollback != nil {
						IncSync()
						return nil, errors.New("label moved to local history; verify unnamed copy before retrying")
					}
				}
				return nil, e
			}
		}
		IncSync()
		return result, nil
	}
	return nil, errors.New("checkpoint failed verification")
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
func readCheckpointLabel(box, id, dir, file string) (DatabaseCheckpoint, error) {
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
	if cp.Bytes <= 0 || cp.Created.IsZero() || cp.Records < 0 || cp.Fields < 1 {
		return cp, errors.New("invalid checkpoint statistics")
	}
	return cp, nil
}

func readCheckpoint(box, id, dir, file string) (DatabaseCheckpoint, error) {
	cp, err := readCheckpointLabel(box, id, dir, file)
	if err != nil {
		return cp, err
	}
	path := filepath.Join(dir, cp.Revision+".data")
	stat, err := os.Lstat(path)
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
		if e = filesys.CreateFile(path, data); e != nil && !os.IsExist(e) {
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
	if err = filesys.CreateFile(path, data); err != nil {
		return cp, err
	}
	IncSync()
	return cp, nil
}

type CheckpointAudit struct {
	Missing       []MissingCheckpoint `json:"missing,omitempty"`
	Bytes         int64               `json:"bytes"`
	Verified      int                 `json:"verified"`
	Damaged       int                 `json:"damaged"`
	InvalidLabels int                 `json:"invalidLabels"`
	SharedBytes   int64               `json:"sharedBytes"`
	Recoverable   int                 `json:"recoverable"`
	Copies        []CheckpointCopy    `json:"copies"`
}

type MissingCheckpoint struct {
	Revision string   `json:"revision"`
	Labels   []string `json:"labels"`
	Source   string   `json:"source,omitempty"`
	Capture  string   `json:"capture,omitempty"`
	Plan     string   `json:"plan,omitempty"`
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
	missing := map[string][]DatabaseCheckpoint{}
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
			if label, labelErr := readCheckpointLabel(box, id, dir, f.Name()); labelErr == nil {
				if _, statErr := os.Lstat(filepath.Join(dir, label.Revision+".data")); os.IsNotExist(statErr) {
					missing[label.Revision] = append(missing[label.Revision], label)
					continue
				}
			}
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
	if len(missing) > 0 {
		if err = findMissingCheckpoints(box, id, missing, a); err != nil {
			return nil, err
		}
	}
	return a, nil
}

// Only explicit verification reads old versions. One pass can locate several
// missing payloads, even when several labels share the same revision.
func findMissingCheckpoints(box, id string, missing map[string][]DatabaseCheckpoint, audit *CheckpointAudit) error {
	scope := ""
	if IsEncryptedBox(box) {
		scope = box
	}
	var revisions []string
	for rev := range missing {
		revisions = append(revisions, rev)
	}
	slices.Sort(revisions)
	index := map[string]int{}
	for _, rev := range revisions {
		m := MissingCheckpoint{Revision: rev}
		for _, label := range missing[rev] {
			m.Labels = append(m.Labels, label.ID)
		}
		index[rev] = len(audit.Missing)
		audit.Missing = append(audit.Missing, m)
	}
	match := func(raw []byte, source, capture string) {
		rev := resourceHash(raw)
		i, ok := index[rev]
		if !ok {
			return
		}
		db, err := av.DecodeDatabaseForInspection(raw, id)
		if err != nil {
			return
		}
		primary, _, err := transferColumns(db)
		if err != nil {
			return
		}
		size := int64(len(raw))
		if scope != "" {
			sealed, e := knowledgeCrypt(box, raw, true)
			if e != nil {
				return
			}
			size = int64(len(sealed))
		}
		for _, label := range missing[rev] {
			if label.Fields != len(db.KeyValues) || label.Records != len(primary.Values) || label.Bytes != size {
				audit.InvalidLabels++
				return
			}
		}
		m := &audit.Missing[i]
		m.Source, m.Capture = source, capture
		plan, _ := json.Marshal([]any{"rebuild-checkpoint-v1", util.WorkspaceEpoch(), box, id, source, capture, missing[rev]})
		m.Plan = resourceHash(plan)
		delete(index, rev)
	}
	if raw, err := av.InspectDatabaseBytesLocked(id, scope); err == nil {
		match(raw, "live", "")
	}
	if len(index) == 0 {
		return nil
	}
	_, err := scanDatabaseHistory(box, id, nil, func(capture, path string) bool {
		if raw, e := readDatabaseHistory(path, scope, id); e == nil {
			match(raw, "history", capture)
		}
		return len(index) > 0
	})
	return err
}

func rebuildCheckpoint(req KnowledgeRequest, id string, audit *CheckpointAudit) (DatabaseCheckpoint, error) {
	box := req.Notebook
	for _, m := range audit.Missing {
		if m.Revision != req.DatabaseRevision || m.Plan == "" || m.Plan != req.Plan {
			continue
		}
		dir, err := checkpointDirectory(box, id)
		if err != nil {
			return DatabaseCheckpoint{}, err
		}
		var raw []byte
		if m.Source == "live" {
			scope := ""
			if IsEncryptedBox(box) {
				scope = box
			}
			raw, err = av.InspectDatabaseBytesLocked(id, scope)
		} else {
			raw, err = reportData(box, id, &DatabaseReport{Capture: m.Capture})
		}
		if err != nil || resourceHash(raw) != m.Revision {
			return DatabaseCheckpoint{}, errors.New("checkpoint source changed; verify again")
		}
		data, err := knowledgeCrypt(box, raw, true)
		if err != nil {
			return DatabaseCheckpoint{}, err
		}
		var labels []DatabaseCheckpoint
		for _, label := range m.Labels {
			cp, e := readCheckpointLabel(box, id, dir, label+".json")
			if e != nil || cp.Revision != m.Revision || cp.Bytes != int64(len(data)) {
				return DatabaseCheckpoint{}, errors.New("checkpoint label changed; verify again")
			}
			labels = append(labels, cp)
		}
		plan, _ := json.Marshal([]any{"rebuild-checkpoint-v1", util.WorkspaceEpoch(), box, id, m.Source, m.Capture, labels})
		if resourceHash(plan) != req.Plan {
			return DatabaseCheckpoint{}, errors.New("checkpoint labels changed; verify again")
		}
		if err = filesys.CreateFile(filepath.Join(dir, m.Revision+".data"), data); err != nil {
			return DatabaseCheckpoint{}, err
		}
		if _, err = checkpointData(box, dir, m.Revision); err != nil {
			return DatabaseCheckpoint{}, err
		}
		IncSync()
		return readCheckpoint(box, id, dir, m.Labels[0]+".json")
	}
	return DatabaseCheckpoint{}, errors.New("missing checkpoint changed or unavailable; verify again")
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
