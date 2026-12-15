// Scribli contributors. SPDX-License-Identifier: AGPL-3.0-or-later
package model

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"

	"github.com/icha-senpai/note/inkwell/util"
)

type ImportPart struct {
	Job   string `json:"job"`
	Part  int    `json:"part"`
	Total int    `json:"total"`
}

func (p *ImportPart) valid() bool {
	return p != nil && validCheckpointHash(p.Job) && p.Part >= 1 && p.Part <= p.Total && p.Total >= 2 && p.Total <= 10000
}

type streamProgress struct {
	Job              string
	Completed, Total int
	Fields, Headers  []string
	Encoded          bool
	RowHashes        []byte `json:",omitempty"`
	PartialIndex     bool   `json:",omitempty"`
}

// Hash parsed source rows before mapping. Do not keep a second copy of the
// source text or count a repeat twice when it also occurs in this part.
func (s *streamProgress) indexRows(rows [][]string, save bool) (int, error) {
	if len(s.RowHashes)%sha256.Size != 0 {
		return 0, errors.New("invalid streamed row index")
	}
	if s.Completed > 0 && len(s.RowHashes) == 0 {
		s.PartialIndex = true
	}
	seen := make(map[[sha256.Size]byte]bool, len(s.RowHashes)/sha256.Size+len(rows))
	for chunk := range slices.Chunk(s.RowHashes, sha256.Size) {
		seen[[sha256.Size]byte(chunk)] = true
	}
	duplicates := 0
	for _, row := range rows {
		raw, err := json.Marshal(row)
		if err != nil {
			return 0, err
		}
		key := sha256.Sum256(raw)
		if seen[key] {
			duplicates++
			continue
		}
		seen[key] = true
		if save {
			s.RowHashes = append(s.RowHashes, key[:]...)
		}
	}
	return duplicates, nil
}

// Follow exact previous revisions only. Report one title per removed row,
// not every imported cell, and replace the database once after approval.
func streamRollback(dir, box, id, job string, prior databaseRecovery, primary string) (databaseRecovery, error) {
	invalid := errors.New("streamed import recovery chain is incomplete or changed")
	last := prior.Progress
	if last == nil || last.Completed < 1 || last.Completed > last.Total || last.Total > 10000 {
		return databaseRecovery{}, invalid
	}
	var titles []DatabaseDelta
	for part := last.Completed; part > 0; part-- {
		p := prior.Progress
		if p == nil || p.Job != job || p.Completed != part || p.Total != last.Total || p.Encoded != last.Encoded ||
			!slices.Equal(p.Headers, last.Headers) || !slices.Equal(p.Fields, last.Fields) ||
			prior.Group || prior.Execution != nil || prior.FieldID != "" || prior.Import && part != 1 {
			return databaseRecovery{}, invalid
		}
		before := len(titles)
		for _, d := range prior.Changes {
			if d.KeyID == primary {
				titles = append(titles, d)
			}
		}
		if len(titles) == before {
			return databaseRecovery{}, invalid
		}
		if part == 1 {
			prior.Changes = titles
			return prior, nil
		}
		rev := prior.OriginalRevision
		path := filepath.Join(dir, rev+".json")
		if !validCheckpointHash(rev) || util.IsSymlinkPath(path) {
			return databaseRecovery{}, invalid
		}
		data, err := readKnowledgeData(path, box)
		if err != nil {
			return databaseRecovery{}, err
		}
		prior = databaseRecovery{}
		if json.Unmarshal(data, &prior) != nil || prior.Database != id || prior.Revision != rev || resourceHash(prior.Original) != prior.OriginalRevision {
			return databaseRecovery{}, invalid
		}
	}
	return databaseRecovery{}, invalid
}

func loadStreamProgress(box, id, rev string, p *ImportPart) (*streamProgress, error) {
	start := &streamProgress{Job: p.Job, Total: p.Total}
	dir := filepath.Join(util.DataDir, box, "storage", "database-recovery")
	if util.IsSymlinkPath(dir) {
		return nil, errors.New("invalid import recovery location")
	}
	base, e := recoveryRevision(dir, box, id, rev)
	if e != nil || base == "" {
		return start, e
	}
	path := filepath.Join(dir, base+".json")
	if util.IsSymlinkPath(path) {
		return nil, errors.New("invalid import receipt path")
	}
	data, e := os.ReadFile(path)
	if e != nil {
		return nil, e
	}
	data, e = knowledgeCrypt(box, data, false)
	if e != nil {
		return nil, e
	}
	var receipt struct {
		Database, Revision string
		Progress           *streamProgress
	}
	if json.Unmarshal(data, &receipt) != nil || receipt.Database != id || receipt.Revision != base {
		return nil, errors.New("invalid import receipt")
	}
	if prior := receipt.Progress; prior != nil && prior.Job == p.Job {
		if prior.Total != p.Total || prior.Completed < 1 || prior.Completed > prior.Total {
			return nil, errors.New("streamed source changed")
		}
		return prior, nil
	}
	return start, nil
}

func (s *streamProgress) advance(q *DatabaseTransfer) error {
	if !q.Stream.valid() || s.Job != q.Stream.Job || s.Total != q.Stream.Total || q.Stream.Part != s.Completed+1 {
		return errors.New("choose the next unprocessed part for this database revision")
	}
	rows, e := q.parse()
	if e != nil {
		return e
	}
	if s.Completed != 0 && (!slices.Equal(q.Fields, s.Fields) || !slices.Equal(rows[0], s.Headers) || q.Encoded != s.Encoded) {
		return errors.New("streamed mapping changed; reuse the first part's fields")
	}
	duplicates, err := s.indexRows(rows[1:], true)
	if err != nil {
		return err
	}
	if duplicates > 0 && !q.AllowDuplicate {
		return errors.New("confirm duplicate rows in this streamed import")
	}
	s.Completed++
	s.Headers, s.Fields, s.Encoded = rows[0], q.Fields, q.Encoded
	return nil
}
