// Scribli - Refactor your thinking
// SPDX-License-Identifier: AGPL-3.0-or-later

package model

import (
	"encoding/binary"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
	"unicode"

	"github.com/icha-senpai/note/inkwell/filesys"
	"github.com/icha-senpai/note/inkwell/util"
)

// Preserve the reviewed projections, not the underlying private rows.
// Replay must not re-evaluate formulas, date buckets, or document excerpts.
type DashboardCopy struct {
	Verified  bool              `json:"verified,omitempty"`
	ID        string            `json:"id"`
	Name      string            `json:"name"`
	Created   time.Time         `json:"created"`
	Databases int               `json:"databases"`
	Widgets   int               `json:"widgets"`
	Bytes     int64             `json:"bytes"`
	Controls  DashboardControls `json:"controls"`
}

type dashboardImage struct {
	Notebook  string            `json:"notebook"`
	Name      string            `json:"name"`
	Revision  string            `json:"revision"`
	Controls  DashboardControls `json:"controls"`
	Workspace NotebookWorkspace `json:"workspace"`
	Widgets   []DashboardResult `json:"widgets"`
}

const dashboardImageLimit = 64 << 20

func readDashboardCopy(box, dir, id string, full bool) (DashboardCopy, *dashboardImage, error) {
	var cp DashboardCopy
	bad := errors.New("dashboard checkpoint unavailable or damaged")
	if !validCheckpointHash(id) {
		return cp, nil, bad
	}
	path := filepath.Join(dir, id+".dashboard")
	info, err := os.Lstat(path)
	if err != nil || !info.Mode().IsRegular() || util.IsSymlinkPath(path) || info.Size() > dashboardImageLimit+16384 {
		return cp, nil, bad
	}
	f, err := os.Open(path)
	if err != nil {
		return cp, nil, bad
	}
	defer f.Close()
	var size uint32
	if binary.Read(f, binary.BigEndian, &size) != nil || size == 0 || size > 8192 {
		return cp, nil, bad
	}
	header := make([]byte, size)
	if _, err = io.ReadFull(f, header); err != nil {
		return cp, nil, bad
	}
	header, err = knowledgeCrypt(box, header, false)
	if err != nil || json.Unmarshal(header, &cp) != nil || cp.ID != id || cp.Bytes != info.Size()-int64(size)-4 || cp.Bytes <= 0 {
		return cp, nil, bad
	}
	cp.Verified = false
	if !full {
		return cp, nil, nil
	}
	raw := make([]byte, cp.Bytes)
	if _, err = io.ReadFull(f, raw); err != nil {
		return cp, nil, bad
	}
	raw, err = knowledgeCrypt(box, raw, false)
	var image dashboardImage
	if err != nil || resourceHash(raw) != id || json.Unmarshal(raw, &image) != nil || image.Notebook != box || image.Name != cp.Name || image.Controls != cp.Controls || len(image.Widgets) != cp.Widgets {
		return cp, nil, bad
	}
	if len(image.Workspace.Widgets) != cp.Widgets || cp.Widgets == 0 || cp.Created.IsZero() {
		return cp, nil, bad
	}
	databases := map[string]bool{}
	for i, widget := range image.Widgets {
		definition := image.Workspace.Widgets[i]
		if widget.ID != definition.ID || widget.Unavailable || widget.ComparisonUnavailable {
			return cp, nil, bad
		}
		if widget.Report != nil || widget.Compare != nil {
			databases[definition.Object] = true
		}
	}
	if len(databases) != cp.Databases {
		return cp, nil, bad
	}
	cp.Verified = true
	return cp, &image, nil
}

func (s *knowledgeState) dashboardCopy(req KnowledgeRequest, source string) (*KnowledgeResult, error) {
	box := req.Notebook
	dir := filepath.Join(util.DataDir, box, "storage", "dashboard-checkpoints")
	if util.IsSymlinkPath(dir) || req.At != "" {
		return nil, errors.New("select a dashboard checkpoint without a separate layout revision")
	}
	res := &KnowledgeResult{Notebook: box, Client: source, Revision: s.revision}
	if req.Action == "dashboard_copies" {
		files, err := os.ReadDir(dir)
		if os.IsNotExist(err) {
			return res, nil
		}
		if err != nil {
			return nil, err
		}
		for _, file := range files {
			id, ok := strings.CutSuffix(file.Name(), ".dashboard")
			if !ok {
				continue
			}
			cp, _, err := readDashboardCopy(box, dir, id, req.VerifyCopies)
			if err != nil {
				res.DamagedCopies++
				if validCheckpointHash(id) {
					res.DamagedCopyIDs = append(res.DamagedCopyIDs, id)
				}
				continue
			}
			res.DashboardCopies = append(res.DashboardCopies, cp)
		}
		slices.SortStableFunc(res.DashboardCopies, func(a, b DashboardCopy) int { return b.Created.Compare(a.Created) })
		return res, nil
	}
	if req.Action == "dashboard" {
		if req.Dashboard != (DashboardControls{Copy: req.Dashboard.Copy}) {
			return nil, errors.New("saved dashboard controls are fixed")
		}
		cp, image, err := readDashboardCopy(box, dir, req.Dashboard.Copy, true)
		if err != nil {
			return nil, err
		}
		res.DashboardCopy, res.Revision, res.Workspace, res.Widgets = &cp, image.Revision, image.Workspace, image.Widgets
		return res, nil
	}
	name := strings.TrimSpace(req.CheckpointName)
	if name == "" || len(name) > 256 || strings.IndexFunc(name, unicode.IsControl) >= 0 || req.Dashboard.Copy != "" || len(s.workspace.Widgets) == 0 {
		return nil, errors.New("name a current dashboard with at least one widget")
	}
	res.Workspace = s.workspace
	res.Workspace.normalizeLists()
	widgets, err := s.dashboard(req)
	if err != nil {
		return nil, err
	}
	revisions := map[string]string{}
	dbs := map[string]bool{}
	for i, w := range widgets {
		if w.Unavailable || w.ComparisonUnavailable {
			return nil, errors.New("resolve unavailable widgets before saving a dashboard")
		}
		for _, r := range []*DatabaseReport{w.Report, w.Compare} {
			if r == nil {
				continue
			}
			obj := s.workspace.Widgets[i].Object
			dbs[obj] = true
			key := obj + "/" + r.Capture
			if previous, ok := revisions[key]; ok && previous != r.Revision {
				return nil, errors.New("dashboard sources changed during review")
			}
			revisions[key] = r.Revision
			r.Captures, r.Checkpoints = []string{}, nil
			r.HistoryBytes, r.CheckpointBytes, r.UnavailableCheckpoints = 0, 0, 0
			r.HistoryWindows = nil
		}
	}
	res.Widgets = widgets
	raw, err := json.Marshal(dashboardImage{box, name, s.revision, req.Dashboard, res.Workspace, widgets})
	if err != nil || len(raw) > dashboardImageLimit {
		return nil, errors.New("dashboard checkpoint exceeds 64 MiB")
	}
	cp := DashboardCopy{ID: resourceHash(raw), Name: name, Widgets: len(widgets), Databases: len(dbs), Controls: req.Dashboard, Bytes: int64(len(raw))}
	// Validate a complete header during preview, before offering a save.
	if len(req.Dashboard.From)+len(req.Dashboard.Through)+len(req.Dashboard.Capture)+len(req.Dashboard.Cell)+len(req.Dashboard.FilterWidget)+len(req.Dashboard.Revision) > 1024 {
		return nil, errors.New("dashboard controls too large")
	}
	res.Plan = resourceHash([]byte("dashboard-v2/" + util.WorkspaceEpoch() + "/" + source + "/" + cp.ID))
	res.DashboardCopy = &cp
	if req.Action == "preview_dashboard" {
		return res, nil
	}
	if req.Plan != res.Plan {
		return nil, errors.New("dashboard changed; preview again")
	}
	if err = os.MkdirAll(dir, 0700); err != nil {
		return nil, err
	}
	path := filepath.Join(dir, cp.ID+".dashboard")
	if _, err = os.Lstat(path); err == nil {
		existing, _, e := readDashboardCopy(box, dir, cp.ID, true)
		if e != nil {
			return nil, e
		}
		res.DashboardCopy = &existing
		return res, nil
	} else if !os.IsNotExist(err) {
		return nil, err
	}
	body, err := knowledgeCrypt(box, raw, true)
	if err != nil {
		return nil, err
	}
	cp.Created, cp.Bytes = time.Now().UTC(), int64(len(body))
	header, err := json.Marshal(cp)
	if err != nil {
		return nil, err
	}
	header, err = knowledgeCrypt(box, header, true)
	if err != nil {
		return nil, err
	}
	if len(header) > 8192 {
		return nil, errors.New("dashboard controls too large")
	}
	// One atomic publication; listing needs only the small sealed header.
	data := binary.BigEndian.AppendUint32(nil, uint32(len(header)))
	data = append(data, header...)
	if err = filesys.CreateFile(path, append(data, body...)); err != nil && !os.IsExist(err) {
		return nil, err
	}
	published, _, err := readDashboardCopy(box, dir, cp.ID, true)
	if err != nil {
		return nil, err
	}
	res.DashboardCopy = &published
	IncSync()
	return res, nil
}
