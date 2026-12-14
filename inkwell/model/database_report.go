// Scribli - Refactor your thinking
// SPDX-License-Identifier: AGPL-3.0-or-later

package model

import (
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/icha-senpai/note/inkwell/av"
	"github.com/icha-senpai/note/inkwell/util"
)

type ReportRequest struct {
	ExplainItem string `json:"explainItem,omitempty"`
	selection   map[string]bool
	collect     string
	DateField   string `json:"dateField,omitempty"`
	From        string `json:"from,omitempty"`
	Through     string `json:"through,omitempty"`
	Row         string `json:"row,omitempty"`
	Column      string `json:"column,omitempty"`
	Measure     string `json:"measure,omitempty"`
	Period      string `json:"period,omitempty"`
	Capture     string `json:"capture,omitempty"`
	Drill       string `json:"drill,omitempty"`
	Revision    string `json:"revision,omitempty"`
	Page        int    `json:"page,omitempty"`
}

type ReportDimension struct {
	Value any  `json:"value"`
	Error bool `json:"error,omitempty"`
}

type ReportCell struct {
	ID     string           `json:"id"`
	Row    ReportDimension  `json:"row"`
	Column ReportDimension  `json:"column"`
	Stats  KnowledgeSummary `json:"stats"`
}

type ReportRecord struct {
	ItemID string `json:"itemID"`
	Title  string `json:"title"`
	Value  any    `json:"value"`
	Error  string `json:"error,omitempty"`
}

type DatabaseHistoryWindow struct {
	Capture    string    `json:"capture"`
	Bytes      int64     `json:"bytes"`
	EligibleAt time.Time `json:"eligibleAt"`
	Eligible   bool      `json:"eligible"`
}

type DatabaseReport struct {
	Computed               bool                    `json:"computed,omitempty"`
	Calculation            []CalculationStep       `json:"calculation,omitempty"`
	HistoryWindows         []DatabaseHistoryWindow `json:"historyWindows,omitempty"`
	Checkpoints            []DatabaseCheckpoint    `json:"checkpoints,omitempty"`
	CheckpointBytes        int64                   `json:"checkpointBytes"`
	UnavailableCheckpoints int                     `json:"unavailableCheckpoints"`
	HistoryBytes           int64                   `json:"historyBytes"`
	selected               map[string]bool
	Undated                int              `json:"undated"`
	Revision               string           `json:"revision"`
	Captures               []string         `json:"captures"`
	Capture                string           `json:"capture"`
	Timezone               string           `json:"timezone"`
	Total                  KnowledgeSummary `json:"total"`
	Cells                  []ReportCell     `json:"cells"`
	Records                []ReportRecord   `json:"records"`
	Matches                int              `json:"matches"`
}

// Only accept a name discovered under the same storage scope. Do not
// search other notebooks or substitute today's database for missing data.
func reportCaptures(box, id string, report *DatabaseReport) (string, error) {
	if err := listCheckpoints(box, id, report); err != nil {
		return "", err
	}
	return scanDatabaseHistory(box, id, report, nil)
}

func scanDatabaseHistory(box, id string, report *DatabaseReport, visit func(capture, path string) bool) (string, error) {
	scope := ""
	if IsEncryptedBox(box) {
		scope = box
	}
	if util.IsSymlinkPath(util.HistoryDir) {
		return "", errors.New("invalid database history location")
	}
	entries, err := os.ReadDir(util.HistoryDir)
	if err != nil && !os.IsNotExist(err) {
		return "", err
	}
	var selected string
	now := time.Now()
	for i := len(entries) - 1; i >= 0; i-- {
		e := entries[i]
		if !e.IsDir() || len(e.Name()) < 17 {
			continue
		}
		if _, err := time.Parse("2006-01-02-150405", e.Name()[:17]); err != nil {
			continue
		}
		dir := filepath.Join(util.HistoryDir, e.Name())
		path := filepath.Join(dir, scope, "storage", "av", id+".json")
		info, err := os.Lstat(path)
		if err != nil || !info.Mode().IsRegular() || util.IsSymlinkPath(path) {
			continue
		}
		safe := true
		for p := filepath.Dir(path); p != filepath.Clean(util.HistoryDir); p = filepath.Dir(p) {
			if util.IsSymlinkPath(p) || p == filepath.Dir(p) {
				safe = false
				break
			}
		}
		if !safe {
			continue
		}
		if visit != nil {
			if !visit(e.Name(), path) {
				break
			}
			continue
		}
		report.Captures = append(report.Captures, e.Name())
		report.HistoryBytes += info.Size()
		if Conf.Editor != nil {
			if folder, err := e.Info(); err == nil {
				// Cleanup compares whole seconds with a strict less-than.
				at := time.Unix(historyRetentionBase(folder)+1, 0).Add(time.Duration(Conf.Editor.HistoryRetentionDays) * 24 * time.Hour).UTC()
				report.HistoryWindows = append(report.HistoryWindows, DatabaseHistoryWindow{Capture: e.Name(), Bytes: info.Size(), EligibleAt: at, Eligible: !now.Before(at)})
			}
		}
		if e.Name() == report.Capture {
			selected = path
		}
	}
	return selected, nil
}

func reportData(box, id string, report *DatabaseReport) ([]byte, error) {
	selected, err := reportCaptures(box, id, report)
	if err != nil {
		return nil, err
	}
	scope := ""
	if IsEncryptedBox(box) {
		scope = box
	}
	if report.Capture == "" {
		return av.ReadAttributeViewDataInBoxLocked(id, scope)
	}
	if strings.HasPrefix(report.Capture, "saved-") {
		for _, cp := range report.Checkpoints {
			if cp.ID == report.Capture {
				dir, e := checkpointDirectory(box, id)
				if e != nil {
					return nil, e
				}
				return checkpointData(box, dir, cp.Revision)
			}
		}
		return nil, errors.New("saved database checkpoint unavailable")
	}
	if selected == "" {
		return nil, errors.New("database not captured in this history version")
	}
	return readDatabaseHistory(selected, scope, id)
}

func readDatabaseHistory(selected, scope, id string) ([]byte, error) {
	data, err := os.ReadFile(selected)
	if err != nil {
		return nil, err
	}
	if scope != "" {
		if !util.IsCiphertext(data) {
			return nil, errors.New("missing encrypted database capture")
		}
		return av.DecryptAVDataLocked(scope, id, data)
	}
	return data, nil
}

// Generated fields have no stored cells. Use only the membership clocks in
// this database revision, never the current attributes of a linked block.
func reportRecordDimension(v, item *av.Value, kind av.KeyType, period string) ReportDimension {
	if kind == av.KeyTypeCreated || kind == av.KeyTypeUpdated {
		if item.Block == nil {
			return ReportDimension{}
		}
		ms := item.Block.Created
		if kind == av.KeyTypeUpdated {
			ms = item.Block.Updated
		}
		if ms <= 0 {
			return ReportDimension{}
		}
		return reportDateDimension(ms, period)
	}
	return reportDimension(v, period)
}

func reportDimension(v *av.Value, period string) ReportDimension {
	if v == nil || v.FormulaEmpty && v.FormulaError == "" {
		return ReportDimension{}
	}
	if v.FormulaError != "" {
		return ReportDimension{Error: true}
	}
	var value any
	if v.Type == av.KeyTypeDate {
		if v.Date == nil || !v.Date.IsNotEmpty {
			return ReportDimension{}
		}
		return reportDateDimension(v.Date.Content, period)
	} else if v.Type == av.KeyTypeSelect || v.Type == av.KeyTypeMSelect {
		for _, option := range v.MSelect {
			if option != nil {
				value = option.Content
				break
			}
		}
	} else {
		value = batchValue(v)
	}
	return ReportDimension{Value: value}
}

func reportDateDimension(ms int64, period string) ReportDimension {
	var value string
	d := time.UnixMilli(ms).Local()
	switch period {
	case "year":
		value = d.Format("2006")
	case "quarter":
		value = fmt.Sprintf("%04d-Q%d", d.Year(), (d.Month()-1)/3+1)
	case "month":
		value = d.Format("2006-01")
	case "week":
		y, w := d.ISOWeek()
		value = fmt.Sprintf("%04d-W%02d", y, w)
	default:
		value = d.Format("2006-01-02")
	}
	return ReportDimension{Value: value}
}

func databaseReport(box string, obj KnowledgeObject, q *ReportRequest) (*DatabaseReport, error) {
	if obj.Kind != "database" || obj.Unavailable || q == nil {
		return nil, errors.New("select an available database and report")
	}
	r := &DatabaseReport{Capture: q.Capture, Timezone: time.Local.String(), Captures: []string{}, Cells: []ReportCell{}, Records: []ReportRecord{}}
	raw, err := reportData(box, obj.NativeID, r)
	if err != nil {
		return nil, err
	}
	r.Revision = resourceHash(raw)
	if q.Revision != "" && q.Revision != r.Revision || (q.Drill != "" || q.ExplainItem != "") && q.Revision == "" {
		return nil, errors.New("database changed; refresh the report")
	}
	db, err := av.DecodeDatabaseForInspection(raw, obj.NativeID)
	if err != nil {
		return nil, err
	}
	if q.ExplainItem != "" {
		if q.Measure == "" || q.Drill != "" || q.Page != 0 || q.Row != "" || q.Column != "" || q.DateField != "" || q.From != "" || q.Through != "" || q.Period != "" {
			return nil, errors.New("explain a single computed field without report groups or filters")
		}
		inspect := formulaInspection{item: q.ExplainItem, field: q.Measure}
		if _, err = projectFormulaRows(db, "", &inspect); err != nil {
			return nil, err
		}
		if inspect.steps == nil {
			return nil, errors.New("formula or record unavailable in this version")
		}
		r.Computed, r.Calculation = true, inspect.steps
		return r, nil
	}
	if err = aggregateReport(db, q, r); err != nil {
		return nil, err
	}
	return r, nil
}

func aggregateReport(db *av.AttributeView, q *ReportRequest, r *DatabaseReport) error {
	if q.Page < 0 || q.Page > 1000000 || !slices.Contains([]string{"", "day", "week", "month", "quarter", "year"}, q.Period) {
		return errors.New("invalid report page or date grouping")
	}
	cols := map[string]*av.KeyValues{}
	var primary *av.KeyValues
	for _, col := range db.KeyValues {
		if col == nil || col.Key == nil || col.Key.ID == "" || cols[col.Key.ID] != nil {
			return errors.New("invalid report schema")
		}
		cols[col.Key.ID] = col
		if col.Key.Type == av.KeyTypeBlock {
			primary = col
		}
	}
	if primary == nil {
		return errors.New("missing database records")
	}
	if q.DateField != "" {
		if c := cols[q.DateField]; c == nil || !av.CalendarDateType(c.Key.Type) {
			return errors.New("select an available date field")
		}
	}
	for _, bound := range []string{q.From, q.Through} {
		if bound == "" {
			continue
		}
		if _, err := time.Parse(time.DateOnly, bound); err != nil || q.DateField == "" {
			return errors.New("report dates require a date field and YYYY-MM-DD")
		}
	}
	if q.Through != "" && q.From > q.Through {
		return errors.New("report start date is after end date")
	}
	if _, err := projectDatabaseFormulas(db, ""); err != nil {
		return err
	}
	index := map[string]map[string]*av.Value{}
	kinds := map[string]av.KeyType{}
	for _, id := range []string{q.Row, q.Column, q.Measure, q.DateField} {
		if id == "" || index[id] != nil {
			continue
		}
		col := cols[id]
		if col == nil {
			return errors.New("report field unavailable in this version")
		}
		switch col.Key.Type {
		case av.KeyTypeNumber, av.KeyTypeCheckbox, av.KeyTypeText, av.KeyTypeDate, av.KeyTypeCreated, av.KeyTypeUpdated, av.KeyTypeSelect, av.KeyTypeEmail, av.KeyTypePhone, av.KeyTypeURL:
		default:
			return errors.New("unsupported report field")
		}
		if id == q.Measure && col.Key.Type != av.KeyTypeNumber && col.Key.Type != av.KeyTypeCheckbox {
			return errors.New("measure must be numeric or checkbox")
		}
		if id == q.Measure {
			r.Computed = col.Key.Formula != ""
		}
		kinds[id] = col.Key.Type
		index[id] = make(map[string]*av.Value, len(col.Values))
		for _, v := range col.Values {
			if v == nil {
				continue
			}
			if v.Type != col.Key.Type {
				return errors.New("report field and value types disagree")
			}
			if index[id][v.BlockID] != nil {
				return errors.New("duplicate report value")
			}
			index[id][v.BlockID] = v
		}
	}
	rowType, columnType, dateType := kinds[q.Row], kinds[q.Column], kinds[q.DateField]
	seen := make(map[string]bool, len(primary.Values))
	groups := map[[2]ReportDimension]int{}
	start := max(0, q.Page-1) * 100
	o := KnowledgeObject{Properties: map[string]any{}, Errors: map[string]string{}}
	for _, item := range primary.Values {
		if item == nil || item.BlockID == "" || seen[item.BlockID] {
			return errors.New("invalid report record")
		}
		id := item.BlockID
		seen[id] = true
		if q.selection != nil && !q.selection[id] {
			continue
		}
		if q.From != "" || q.Through != "" {
			date, ok := reportRecordDimension(index[q.DateField][id], item, dateType, "day").Value.(string)
			if !ok {
				r.Undated++
				continue
			}
			if date < q.From || q.Through != "" && date > q.Through {
				continue
			}
		}
		key := [2]ReportDimension{reportRecordDimension(index[q.Row][id], item, rowType, q.Period), reportRecordDimension(index[q.Column][id], item, columnType, q.Period)}
		pos, ok := groups[key]
		if !ok {
			if len(groups) >= 10000 {
				return errors.New("more than 10000 report groups; choose a coarser grouping")
			}
			raw, _ := json.Marshal([]any{db.ID, q.Row, q.Column, q.Period, key})
			pos = len(r.Cells)
			groups[key] = pos
			r.Cells = append(r.Cells, ReportCell{ID: resourceHash(raw), Row: key[0], Column: key[1]})
		}
		cell := &r.Cells[pos]
		if q.collect == cell.ID {
			if r.selected == nil {
				r.selected = map[string]bool{}
			}
			r.selected[id] = true
		}
		v := index[q.Measure][id]
		value := batchValue(v)
		o.Errors[q.Measure] = ""
		if v != nil {
			o.Errors[q.Measure] = v.FormulaError
		}
		o.Properties[q.Measure] = value
		if b, ok := value.(bool); ok {
			o.Properties[q.Measure] = float64(0)
			if b {
				o.Properties[q.Measure] = float64(1)
			}
		}
		cell.Stats.add(o, q.Measure)
		r.Total.add(o, q.Measure)
		if math.IsInf(cell.Stats.Sum, 0) || math.IsInf(r.Total.Sum, 0) {
			return errors.New("report sum out of range")
		}
		if q.Drill != "" && (q.Drill == cell.ID || q.Drill == "total") {
			if r.Matches >= start && len(r.Records) < 100 {
				row := ReportRecord{ItemID: id, Value: value, Error: o.Errors[q.Measure]}
				if item.Block != nil {
					row.Title = item.Block.Content
				}
				r.Records = append(r.Records, row)
			}
			r.Matches++
		}
	}
	if q.Drill != "" && q.Drill != "total" && r.Matches == 0 {
		return errors.New("unknown report group")
	}
	slices.SortFunc(r.Cells, func(a, b ReportCell) int {
		if cmp := compareKnowledge(a.Row.Value, b.Row.Value); cmp != 0 {
			return cmp
		}
		if cmp := compareKnowledge(a.Column.Value, b.Column.Value); cmp != 0 {
			return cmp
		}
		return strings.Compare(a.ID, b.ID)
	})
	return nil
}
