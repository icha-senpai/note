// SPDX-License-Identifier: AGPL-3.0-or-later

package model

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"

	"github.com/icha-senpai/note/inkwell/av"
	"github.com/icha-senpai/note/inkwell/treenode"
	"github.com/icha-senpai/note/inkwell/util"
)

type CanvasRecord struct {
	ID       string `json:"id"`
	Title    string `json:"title"`
	Database string `json:"database"`
}

type CanvasRecordPage struct {
	Items       []CanvasRecord `json:"items"`
	Unavailable []string       `json:"unavailable"`
	Total       int            `json:"total"`
	NextPage    int            `json:"nextPage"`
	Scan        string         `json:"scan"`
}

// Discovery may skip broken databases, unlike a query used for automation.
// A selected ID is still resolved from its actual notebook placement.
func (scope CanvasStorage) Records(box, board, block, source, search, scan, selected string, page int) (*CanvasRecordPage, error) {
	if page < 1 || page > 1000000 || len(search) > 1024 || page > 1 && scan == "" {
		return nil, errors.New("use a valid page and the record scan from page one")
	}
	knowledgeLock.Lock()
	defer knowledgeLock.Unlock()
	HoldBoxReadLock(box)
	defer ReleaseBoxReadLock(box)
	path, err := knowledgePath(box)
	if err != nil || IsEncryptedBox(box) != (scope != "") || scope != "" && (string(scope) != box || !IsBoxUnlocked(box)) {
		return nil, errors.New("Canvas notebook unavailable")
	}
	j, err := readKnowledge(path, box)
	if err != nil {
		return nil, err
	}
	access, err := j.access()
	if err != nil || !access.allows(source, "get") {
		return nil, errors.New("notebook knowledge access denied")
	}
	host := treenode.GetBlockTreeInBox(block, box)
	if host == nil || host.BoxID != box {
		return nil, errors.New("Canvas notebook context changed")
	}
	boards, _, err := notebookReferences(box, "canvas", host.RootID)
	if err != nil || !slices.Contains(boards[BranchResourceRef{"canvas", board}], KnowledgeAnchor{host.RootID, block}) {
		return nil, errors.New("select the block embedding this Canvas")
	}
	refs, _, err := notebookReferences(box, "database", "")
	if err != nil {
		return nil, err
	}
	var ids []string
	for ref := range refs {
		if selected == "" || scan != "" || strings.HasPrefix(selected, "record:"+ref.Source+":") {
			ids = append(ids, ref.Source)
		}
	}
	slices.Sort(ids)
	result := &CanvasRecordPage{Items: []CanvasRecord{}, Unavailable: []string{}}
	term := strings.ToLower(strings.TrimSpace(search))
	hash := sha256.New()
	encoder := json.NewEncoder(hash)
	_ = encoder.Encode([]string{util.WorkspaceEpoch(), box, board, block, term})
	start := (page - 1) * 100
	for _, id := range ids {
		raw, e := av.InspectDatabaseBytesLocked(id, string(scope))
		db, decodeErr := av.DecodeDatabaseForInspection(raw, id)
		if e != nil || decodeErr != nil {
			result.Unavailable = append(result.Unavailable, id)
			continue
		}
		primary, _, e := transferColumns(db)
		if e != nil {
			result.Unavailable = append(result.Unavailable, id)
			continue
		}
		rows := make([]CanvasRecord, 0, len(primary.Values))
		for _, row := range primary.Values {
			item := CanvasRecord{ID: "record:" + id + ":" + row.BlockID, Title: row.Block.Content, Database: db.Name}
			if item.Title == "" {
				item.Title = db.Name
			}
			if term == "" || strings.Contains(strings.ToLower(item.Title+" "+item.Database+" "+item.ID), term) {
				rows = append(rows, item)
			}
		}
		slices.SortFunc(rows, func(a, b CanvasRecord) int { return strings.Compare(a.ID, b.ID) })
		for _, item := range rows {
			_ = encoder.Encode(item)
			if selected != "" && item.ID == selected || selected == "" && result.Total >= start && len(result.Items) < 100 {
				result.Items = append(result.Items, item)
			}
			result.Total++
		}
	}
	_ = encoder.Encode(result.Unavailable)
	result.Scan = fmt.Sprintf("%x", hash.Sum(nil))
	if scan != "" && scan != result.Scan {
		return nil, errors.New("record results changed; restart the search")
	}
	if result.Total > start+100 {
		result.NextPage = page + 1
	}
	return result, nil
}
