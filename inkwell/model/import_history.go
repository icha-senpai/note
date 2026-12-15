// Scribli contributors. SPDX-License-Identifier: AGPL-3.0-or-later
package model

import (
	"encoding/json"
	"errors"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/icha-senpai/note/inkwell/av"
	"github.com/icha-senpai/note/inkwell/util"
	"github.com/icha-senpai/note/third_party/forks/gulu"
	"github.com/icha-senpai/note/third_party/forks/lute/ast"
)

type NotebookImportReceipt struct {
	Layouts     map[string]string `json:"layouts,omitempty"`
	StudyBackup string            `json:"studyBackup,omitempty"`
	Notebook    string            `json:"notebook"`
	Name        string            `json:"name"`
	Format      string            `json:"format"`
	Created     time.Time         `json:"created"`
	Documents   int               `json:"documents"`
	Attachments int               `json:"attachments"`
	Cards       int               `json:"cards"`
	Tables      int               `json:"tables"`
	Incomplete  bool              `json:"incomplete"`
	Digest      string            `json:"digest,omitempty"`
	Source      string            `json:"source,omitempty"`
	Plan        string            `json:"plan,omitempty"`
}

func importReceiptFile(id string) string {
	return filepath.Join(util.DataDir, id, ".scribli", "import.json")
}

func (r *NotebookImportReceipt) save() error {
	p := importReceiptFile(r.Notebook)
	if util.IsSymlinkPath(p) || util.IsSymlinkPath(filepath.Dir(p)) {
		return errors.New("invalid notebook receipt path")
	}
	if !r.Incomplete {
		hash, err := scanNotebookContents(filepath.Join(util.DataDir, r.Notebook), "", nil, true)
		if err != nil {
			return err
		}
		r.Digest = hash
	}
	data, err := json.Marshal(r)
	if err != nil {
		return err
	}
	return gulu.File.WriteFileSafer(p, data, 0600)
}

func notebookReceipt(id string) (*NotebookImportReceipt, error) {
	if !ast.IsNodeIDPattern(id) || IsEncryptedBox(id) {
		return nil, errors.New("select an imported unencrypted notebook")
	}
	path := importReceiptFile(id)
	if util.IsSymlinkPath(path) || util.IsSymlinkPath(filepath.Dir(path)) || util.IsSymlinkPath(filepath.Join(util.DataDir, id)) {
		return nil, errors.New("invalid receipt location")
	}
	var r NotebookImportReceipt
	if recoveryMetadata(path, &r) != "present" || r.Notebook != id || r.Created.IsZero() {
		return nil, errors.New("no valid notebook import receipt")
	}
	r.Plan = ""
	return &r, nil
}

func NotebookImports() ([]NotebookImportReceipt, error) {
	boxes, err := ListNotebooks()
	if err != nil {
		return nil, err
	}
	results := []NotebookImportReceipt{}
	for _, b := range boxes {
		r, e := notebookReceipt(b.ID)
		if e != nil {
			continue
		}
		r.Name = b.Name
		r.Layouts = nil
		r.Digest, r.Source = "", ""
		results = append(results, *r)
	}
	sort.Slice(results, func(i, j int) bool { return results[i].Created.After(results[j].Created) })
	return results, nil
}

func (v *obsidianVaultContext) receipt(result *ObsidianVaultImportResult) NotebookImportReceipt {
	r := NotebookImportReceipt{Notebook: result.NotebookID, Name: result.NotebookName, Format: "obsidian", Created: time.Now().UTC(), Documents: result.MarkdownCount + result.SyntheticParentCount, Attachments: result.ImportedAttachmentCount, Incomplete: true}
	if v.Export != nil {
		r.Source = v.Export.digest
		r.Format = strings.TrimPrefix(strings.ToLower(filepath.Ext(v.Export.source)), ".")
		r.Cards = len(v.Export.cards)
		r.Tables = len(v.Export.tables) + len(v.Export.boards)
	} else {
		r.Source = v.sourceDigest()
	}
	if v.properties != nil {
		r.Tables++
	}
	return r
}

func (v *obsidianVaultContext) sourceDigest() string {
	if v.Export != nil {
		return v.Export.digest
	}
	files := map[string]string{}
	for _, doc := range v.Docs {
		if doc.Source != nil && doc.Source.canvasID == "" {
			files[doc.Source.RelPath] = doc.Source.digest
		}
	}
	for _, asset := range v.ImportAssets {
		files[asset.Source.RelPath] = asset.Source.digest
	}
	data, _ := json.Marshal(files)
	return resourceHash(data)
}

func (v *obsidianVaultContext) previousImports() ([]string, error) {
	boxes, err := ListNotebooks()
	if err != nil {
		return nil, err
	}
	digest := v.sourceDigest()
	var names []string
	for _, box := range boxes {
		r, e := notebookReceipt(box.ID)
		if e == nil && r.Source == digest {
			names = append(names, box.Name)
		}
	}
	sort.Strings(names)
	return names, nil
}

// Database bytes live outside the notebook. A native edit need not touch
// either the document or the knowledge journal.
func verifyImportedTables(id string, expected int) error {
	if expected == 0 {
		return nil
	}
	j, err := readKnowledge(filepath.Join(util.DataDir, id, "storage", "knowledge.json"), id)
	if err != nil {
		return err
	}
	count := 0
	for _, event := range j.Events {
		r := event.ImportReceipt
		if r == nil {
			continue
		}
		raw, err := av.InspectDatabaseBytesLocked(r.Database, "")
		if err != nil || resourceHash(raw) != r.Revision {
			return errors.New("imported database changed; keeping the entire notebook")
		}
		count++
	}
	if count != expected {
		return errors.New("incomplete database import history")
	}
	return nil
}

// Only move an unchanged notebook into the existing recoverable history.
// Study cards are shared outside the notebook and need a separate transaction.
func ReviewNotebookImport(id, plan string) (*NotebookImportReceipt, error) {
	if !ast.IsNodeIDPattern(id) || util.ReadOnly {
		return nil, errors.New("select a writable imported notebook")
	}
	release, err := util.TryWorkspaceWrite()
	if err != nil {
		return nil, err
	}
	defer release()
	if _, busy := boxLock.LoadOrStore(id, true); busy {
		return nil, errors.New("notebook busy")
	}
	defer boxLock.Delete(id)
	FlushTxQueue()
	createDocLock.Lock()
	defer createDocLock.Unlock()
	acquireBoxWriteLock(id)
	defer releaseBoxWriteLock(id)
	r, err := notebookReceipt(id)
	if err != nil {
		return nil, err
	}
	if r.Incomplete || r.Cards > 0 {
		return nil, errors.New("incomplete or shared study imports require separate recovery")
	}
	root := filepath.Join(util.DataDir, id)
	current, err := scanNotebookContents(root, "", nil, true)
	if err != nil {
		return nil, err
	}
	if current != r.Digest {
		return nil, errors.New("notebook changed after import; keeping the entire notebook")
	}
	if err = verifyImportedTables(id, r.Tables); err != nil {
		return nil, err
	}
	for board, digest := range r.Layouts {
		data, e := CanvasStorage("").Read(board)
		if e != nil || resourceHash(data) != digest {
			return nil, errors.New("imported Canvas changed after import; keeping the entire notebook")
		}
	}
	r.Layouts = nil
	full, err := scanNotebookCopy(root, "", nil)
	if err != nil {
		return nil, err
	}
	data, _ := json.Marshal([]string{"archive-import", id, full, util.WorkspaceEpoch()})
	r.Plan = resourceHash(data)
	r.Digest, r.Source = "", ""
	if plan == "" {
		return r, nil
	}
	if r.Plan != plan {
		return nil, errors.New("review this import again before archiving")
	}
	dir, err := getHistoryDir(HistoryOpDelete)
	if err != nil {
		return nil, err
	}
	if err = archiveReviewedNotebook(root, filepath.Join(dir, id), full); err != nil {
		return nil, err
	}
	revokeConnector(id)
	(&Box{ID: id}).Unindex()
	IncSync()
	evt := util.NewCmdResult("removeBox", 0, util.PushModeBroadcast)
	evt.Data = map[string]any{"box": id}
	util.PushEvent(evt)
	r.Plan = ""
	return r, nil
}
