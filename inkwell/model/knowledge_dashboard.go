// Scribli - Refactor your thinking
// SPDX-License-Identifier: AGPL-3.0-or-later

package model

import (
	"errors"
	"reflect"
	"slices"
	"strings"

	"github.com/icha-senpai/note/third_party/forks/lute/ast"
)

type DashboardWidget struct {
	ID      string         `json:"id"`
	Name    string         `json:"name"`
	Object  string         `json:"object"`
	Wide    bool           `json:"wide,omitempty"`
	Height  int            `json:"height,omitempty"`
	Metric  string         `json:"metric,omitempty"`
	Style   string         `json:"style,omitempty"`
	Report  *ReportRequest `json:"report,omitempty"`
	Compare *ReportRequest `json:"compare,omitempty"`
}

type DashboardControls struct {
	Copy         string `json:"copy,omitempty"`
	From         string `json:"from,omitempty"`
	Through      string `json:"through,omitempty"`
	Capture      string `json:"capture,omitempty"`
	FilterWidget string `json:"filterWidget,omitempty"`
	Cell         string `json:"cell,omitempty"`
	Revision     string `json:"revision,omitempty"`
}

type DashboardResult struct {
	Checkpoints           []DatabaseCheckpoint `json:"checkpoints,omitempty"`
	Captures              []string             `json:"captures,omitempty"`
	ID                    string               `json:"id"`
	Excerpt               string               `json:"excerpt,omitempty"`
	Report                *DatabaseReport      `json:"report,omitempty"`
	Compare               *DatabaseReport      `json:"compare,omitempty"`
	Unavailable           bool                 `json:"unavailable,omitempty"`
	ComparisonUnavailable bool                 `json:"comparisonUnavailable,omitempty"`
	Filtered              bool                 `json:"filtered,omitempty"`
}

func (w DashboardWidget) sameSource(old []DashboardWidget) bool {
	return slices.ContainsFunc(old, func(prev DashboardWidget) bool {
		return prev.ID == w.ID && prev.Object == w.Object && reflect.DeepEqual(prev.Report, w.Report) && reflect.DeepEqual(prev.Compare, w.Compare)
	})
}

func validateWidgets(widgets []DashboardWidget) error {
	if len(widgets) > 12 {
		return errors.New("at most 12 dashboard widgets")
	}
	seen := map[string]bool{}
	for _, w := range widgets {
		if !ast.IsNodeIDPattern(w.ID) || seen[w.ID] || strings.TrimSpace(w.Name) == "" || len(w.Name) > 160 || w.Height != 0 && (w.Height < 140 || w.Height > 800) {
			return errors.New("invalid dashboard widget ID, name or height")
		}
		seen[w.ID] = true
		if w.Report == nil {
			if !ast.IsNodeIDPattern(w.Object) || w.Compare != nil || w.Style != "" || w.Metric != "" {
				return errors.New("select a document or block")
			}
			continue
		}
		id, ok := strings.CutPrefix(w.Object, "database:")
		if !ok || !ast.IsNodeIDPattern(id) || !slices.Contains([]string{"count", "values", "sum", "average", "minimum", "maximum", "errors"}, w.Metric) || !slices.Contains([]string{"bars", "pivot", "metric"}, w.Style) || w.Metric != "count" && w.Report.Measure == "" {
			return errors.New("invalid dashboard report")
		}
		for _, q := range []*ReportRequest{w.Report, w.Compare} {
			if q == nil {
				continue
			}
			if q.ExplainItem != "" || q.Revision != "" || q.Page != 0 || q.Drill != "" || q.Row != w.Report.Row || q.Column != w.Report.Column || q.Measure != w.Report.Measure || q.Period != w.Report.Period || q.DateField != w.Report.DateField {
				return errors.New("save matching report definitions without transient drill selections")
			}
		}
	}
	return nil
}

func (s *knowledgeState) readWidget(box string, w DashboardWidget, c DashboardControls, historical bool, filter *DatabaseReport) (DashboardResult, error) {
	out := DashboardResult{ID: w.ID}
	if w.Report == nil {
		if historical || c.Capture != "" {
			return out, errors.New("document is live only")
		}
		md, _, err := s.sectionSource(box, w.Object)
		if err != nil {
			return out, err
		}
		text := []rune(md)
		out.Excerpt = string(text[:min(len(text), 2000)])
		return out, nil
	}
	obj, err := s.identity(box, w.Object)
	if err != nil {
		return out, err
	}
	q := *w.Report
	if c.Capture != "" {
		q.Capture = c.Capture
	}
	if historical && q.Capture == "" {
		if obj.Kind != "database" || obj.Unavailable {
			return out, errors.New("database unavailable")
		}
		r := &DatabaseReport{}
		if _, err := reportCaptures(box, obj.NativeID, r); err != nil {
			return out, err
		}
		out.Captures, out.Unavailable = r.Captures, true
		out.Checkpoints = r.Checkpoints
		return out, nil
	}
	if q.DateField != "" && (c.From != "" || c.Through != "") {
		q.From, q.Through = c.From, c.Through
	}
	if c.FilterWidget == w.ID {
		q.collect, q.Revision = c.Cell, c.Revision
	} else if filter != nil && filter.Capture == q.Capture {
		q.selection, q.Revision = filter.selected, filter.Revision
		out.Filtered = true
	}
	out.Report, err = databaseReport(box, obj, &q)
	if err != nil {
		return out, err
	}
	if w.Compare != nil {
		prior := *w.Compare
		if prior.Capture == q.Capture {
			prior.Revision, prior.selection = out.Report.Revision, q.selection
		}
		if (historical || c.Capture != "") && prior.Capture == "" || out.Filtered && prior.Capture != q.Capture {
			out.ComparisonUnavailable = true
		} else {
			out.Compare, err = databaseReport(box, obj, &prior)
			out.ComparisonUnavailable = err != nil
		}
	}
	return out, nil
}

func (s *knowledgeState) dashboard(req KnowledgeRequest) ([]DashboardResult, error) {
	c := req.Dashboard
	widgets := s.workspace.Widgets
	results := make([]DashboardResult, len(widgets))
	var source string
	var filter *DatabaseReport
	if c.FilterWidget != "" || c.Cell != "" || c.Revision != "" {
		i := slices.IndexFunc(widgets, func(w DashboardWidget) bool { return w.ID == c.FilterWidget && w.Report != nil })
		if i < 0 || c.Cell == "" || c.Revision == "" {
			return nil, errors.New("select a widget, cell and revision")
		}
		r, err := s.readWidget(req.Notebook, widgets[i], c, req.At != "", nil)
		if err != nil {
			return nil, err
		}
		if r.Report == nil || len(r.Report.selected) == 0 {
			return nil, errors.New("dashboard selection no longer matches")
		}
		results[i], source, filter = r, widgets[i].Object, r.Report
	}
	for i, w := range widgets {
		if w.ID == c.FilterWidget {
			continue
		}
		var linked *DatabaseReport
		if w.Object == source {
			linked = filter
		}
		r, err := s.readWidget(req.Notebook, w, c, req.At != "", linked)
		if err != nil {
			r = DashboardResult{ID: w.ID, Unavailable: true}
		}
		results[i] = r
	}
	return results, nil
}
