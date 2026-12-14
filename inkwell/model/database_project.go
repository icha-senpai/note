// Scribli - Refactor your thinking
// SPDX-License-Identifier: AGPL-3.0-or-later

package model

import (
	"errors"
	"math"
	"slices"
	"strings"
	"time"

	"github.com/icha-senpai/note/inkwell/av"
)

type ProjectRequest struct {
	Repeat       string `json:"repeat,omitempty"`
	Advance      bool   `json:"advance,omitempty"`
	Schedule     string `json:"schedule"`
	Predecessors string `json:"predecessors,omitempty"`
	Milestone    string `json:"milestone,omitempty"`
	Completed    string `json:"completed,omitempty"`
	Owner        string `json:"owner,omitempty"`
	Hours        string `json:"hours,omitempty"`
	Baseline     string `json:"baseline,omitempty"`
	Move         string `json:"move,omitempty"`
	Days         int    `json:"days,omitempty"`
	Cascade      bool   `json:"cascade,omitempty"`
	Revision     string `json:"revision,omitempty"`
}

type ProjectTask struct {
	Repeat       string        `json:"repeat,omitempty"`
	Next         string        `json:"next,omitempty"`
	ItemID       string        `json:"itemID"`
	Title        string        `json:"title"`
	Owner        string        `json:"owner"`
	Hours        *float64      `json:"hours"`
	Completed    bool          `json:"completed"`
	Milestone    bool          `json:"milestone"`
	Schedule     *ProjectDates `json:"schedule,omitempty"`
	Baseline     *ProjectDates `json:"baseline,omitempty"`
	Slip         *int          `json:"slip,omitempty"`
	Predecessors []string      `json:"predecessors,omitempty"`
	Conflicts    []string      `json:"conflicts,omitempty"`
	Cycle        bool          `json:"cycle,omitempty"`
	Blocked      bool          `json:"blocked,omitempty"`
}

type ProjectDates struct {
	Start            string `json:"start"`
	End              string `json:"end"`
	first, last      time.Time
	hasEnd, dateOnly bool
}

type ProjectLoad struct {
	Owner       string  `json:"owner"`
	Open        int     `json:"open"`
	Hours       float64 `json:"hours"`
	Unestimated int     `json:"unestimated"`
}

type DatabaseProject struct {
	Checkpoints []DatabaseCheckpoint `json:"checkpoints,omitempty"`
	Revision    string               `json:"revision"`
	Captures    []string             `json:"captures"`
	Tasks       []*ProjectTask       `json:"tasks"`
	Workload    []*ProjectLoad       `json:"workload"`
	Changes     []DatabaseCellChange `json:"changes,omitempty"`
}

func projectDates(v *av.Value) *ProjectDates {
	if v == nil || v.Date == nil || !v.Date.IsNotEmpty {
		return nil
	}
	d := v.Date
	start := time.UnixMilli(d.Content).Local()
	end := start
	hasEnd := d.HasEndDate && d.IsNotEmpty2
	if hasEnd {
		end = time.UnixMilli(d.Content2).Local()
	}
	return &ProjectDates{Start: start.Format(time.DateOnly), End: end.Format(time.DateOnly), first: start, last: end, hasEnd: hasEnd, dateOnly: d.IsNotTime}
}

func calendarDistance(a, b time.Time) int {
	// Count calendar boundaries, not 24-hour intervals across DST changes.
	day := func(t time.Time) int64 {
		return time.Date(t.Year(), t.Month(), t.Day(), 0, 0, 0, 0, time.UTC).Unix() / 86400
	}
	return int(day(a) - day(b))
}

func (d *ProjectDates) shift(days int) {
	d.first = d.first.AddDate(0, 0, days)
	d.last = d.last.AddDate(0, 0, days)
	d.Start, d.End = d.first.Format(time.DateOnly), d.last.Format(time.DateOnly)
}

func nextOccurrence(t time.Time, rule string) time.Time {
	switch strings.ToLower(strings.TrimSpace(rule)) {
	case "daily":
		return t.AddDate(0, 0, 1)
	case "weekdays":
		for {
			t = t.AddDate(0, 0, 1)
			if t.Weekday() != time.Saturday && t.Weekday() != time.Sunday {
				return t
			}
		}
	case "weekly":
		return t.AddDate(0, 0, 7)
	case "biweekly":
		return t.AddDate(0, 0, 14)
	case "monthly", "quarterly", "yearly":
		months := map[string]int{"monthly": 1, "quarterly": 3, "yearly": 12}[strings.ToLower(strings.TrimSpace(rule))]
		first := t.AddDate(0, months, 1-t.Day())
		last := first.AddDate(0, 1, -1)
		if t.AddDate(0, 0, 1).Day() == 1 || t.Day() > last.Day() {
			return last
		}
		return first.AddDate(0, 0, t.Day()-1)
	}
	return time.Time{}
}

func projectColumns(db *av.AttributeView, q *ProjectRequest) (map[string]map[string]*av.Value, []*av.Value, error) {
	cols := map[string]*av.KeyValues{}
	var primary *av.KeyValues
	for _, col := range db.KeyValues {
		if col == nil || col.Key == nil || col.Key.ID == "" || cols[col.Key.ID] != nil {
			return nil, nil, errors.New("invalid project schema")
		}
		cols[col.Key.ID] = col
		if col.Key.Type == av.KeyTypeBlock {
			primary = col
		}
	}
	if primary == nil || q.Schedule == "" {
		return nil, nil, errors.New("select a date field and database records")
	}
	if _, err := projectDatabaseFormulas(db, ""); err != nil {
		return nil, nil, err
	}
	index := map[string]map[string]*av.Value{}
	for _, role := range []struct {
		id   string
		kind av.KeyType
	}{
		{q.Repeat, av.KeyTypeText}, {q.Schedule, av.KeyTypeDate}, {q.Predecessors, av.KeyTypeRelation}, {q.Owner, av.KeyTypeText}, {q.Hours, av.KeyTypeNumber}, {q.Completed, av.KeyTypeCheckbox}, {q.Milestone, av.KeyTypeCheckbox},
	} {
		if role.id == "" {
			continue
		}
		col := cols[role.id]
		if col == nil || col.Key.Type != role.kind && !(role.kind == av.KeyTypeText && col.Key.Type == av.KeyTypeSelect) {
			return nil, nil, errors.New("project field missing or incompatible")
		}
		if role.kind == av.KeyTypeRelation && (col.Key.Relation == nil || col.Key.Relation.AvID != db.ID) {
			return nil, nil, errors.New("predecessors must link to this database")
		}
		index[role.id] = map[string]*av.Value{}
		for _, v := range col.Values {
			if v == nil {
				continue
			}
			if v.Type != col.Key.Type || index[role.id][v.BlockID] != nil {
				return nil, nil, errors.New("invalid project cell")
			}
			index[role.id][v.BlockID] = v
		}
	}
	return index, primary.Values, nil
}

func databaseProject(box string, o KnowledgeObject, q *ProjectRequest) (*DatabaseProject, error) {
	if o.Kind != "database" || o.Unavailable || q == nil {
		return nil, errors.New("select an available database and project")
	}
	source := &DatabaseReport{Captures: []string{}}
	raw, err := reportData(box, o.NativeID, source)
	if err != nil {
		return nil, err
	}
	result := &DatabaseProject{Revision: resourceHash(raw), Captures: source.Captures, Tasks: []*ProjectTask{}, Workload: []*ProjectLoad{}}
	result.Checkpoints = source.Checkpoints
	if q.Move != "" && q.Revision == "" || q.Revision != "" && q.Revision != result.Revision {
		return nil, av.ErrDatabaseChanged
	}
	db, err := av.DecodeDatabaseForInspection(raw, o.NativeID)
	if err != nil {
		return nil, err
	}
	var baseline map[string]*av.Value
	if q.Baseline != "" {
		prior, err := reportData(box, o.NativeID, &DatabaseReport{Capture: q.Baseline})
		if err != nil {
			return nil, err
		}
		old, err := av.DecodeDatabaseForInspection(prior, o.NativeID)
		if err != nil {
			return nil, err
		}
		fields, _, err := projectColumns(old, &ProjectRequest{Schedule: q.Schedule})
		if err != nil {
			return nil, err
		}
		baseline = fields[q.Schedule]
	}
	if err = result.prepare(db, q, baseline); err != nil {
		return nil, err
	}
	return result, nil
}

func (r *DatabaseProject) prepare(db *av.AttributeView, q *ProjectRequest, baseline map[string]*av.Value) error {
	index, items, err := projectColumns(db, q)
	if err != nil {
		return err
	}
	tasks := map[string]*ProjectTask{}
	loads := map[string]*ProjectLoad{}
	for _, item := range items {
		if item == nil || item.BlockID == "" || tasks[item.BlockID] != nil {
			return errors.New("invalid project record")
		}
		id := item.BlockID
		t := &ProjectTask{ItemID: id, Schedule: projectDates(index[q.Schedule][id]), Baseline: projectDates(baseline[id])}
		if item.Block != nil {
			t.Title = item.Block.Content
		}
		if t.Schedule != nil && t.Schedule.last.Before(t.Schedule.first) {
			return errors.New("project ends before it starts")
		}
		t.Completed, _ = batchValue(index[q.Completed][id]).(bool)
		t.Repeat, _ = reportDimension(index[q.Repeat][id], "").Value.(string)
		if t.Schedule != nil && t.Repeat != "" {
			if next := nextOccurrence(t.Schedule.first, t.Repeat); !next.IsZero() {
				t.Next = next.Format(time.DateOnly)
				if q.Advance && q.Move == id {
					if q.Days != 0 || q.Cascade {
						return errors.New("advance an occurrence separately from shifting tasks")
					}
					q.Days = calendarDistance(next, t.Schedule.first)
					if t.Completed {
						r.Changes = append(r.Changes, DatabaseCellChange{ItemID: id, KeyID: q.Completed, Value: false})
						t.Completed = false
					}
				}
			}
		}
		t.Milestone, _ = batchValue(index[q.Milestone][id]).(bool)
		if v := index[q.Predecessors][id]; v != nil && v.Relation != nil {
			t.Predecessors = slices.Clone(v.Relation.BlockIDs)
		}
		t.Owner, _ = reportDimension(index[q.Owner][id], "").Value.(string)
		if n, ok := batchValue(index[q.Hours][id]).(float64); ok {
			if n < 0 {
				return errors.New("estimated hours must be non-negative")
			}
			t.Hours = &n
		}
		if !t.Completed {
			load := loads[t.Owner]
			if load == nil {
				load = &ProjectLoad{Owner: t.Owner}
				loads[t.Owner] = load
				r.Workload = append(r.Workload, load)
			}
			load.Open++
			if t.Hours == nil {
				load.Unestimated++
			} else {
				load.Hours += *t.Hours
			}
			if math.IsInf(load.Hours, 0) {
				return errors.New("workload out of range")
			}
		}
		tasks[id] = t
		r.Tasks = append(r.Tasks, t)
	}
	slices.SortFunc(r.Workload, func(a, b *ProjectLoad) int { return strings.Compare(a.Owner, b.Owner) })
	if q.Advance && (tasks[q.Move] == nil || tasks[q.Move].Next == "") {
		return errors.New("select a scheduled task with a supported recurrence")
	}
	if q.Move != "" && (tasks[q.Move] == nil || tasks[q.Move].Schedule == nil || q.Days == 0 || q.Days > 36500 || q.Days < -36500) {
		return errors.New("select a scheduled task and nonzero calendar day offset")
	}
	// Tarjan components catch overlapping cycles; following predecessors
	// first also puts the acyclic tasks in scheduling order.
	state := map[string]int{}
	low := map[string]int{}
	onStack := map[string]bool{}
	var stack, ordered []*ProjectTask
	var visit func(*ProjectTask)
	visit = func(t *ProjectTask) {
		if state[t.ItemID] != 0 {
			return
		}
		stack = append(stack, t)
		onStack[t.ItemID] = true
		state[t.ItemID] = len(state) + 1
		low[t.ItemID] = state[t.ItemID]
		for _, id := range t.Predecessors {
			if p := tasks[id]; p != nil {
				if state[id] == 0 {
					visit(p)
					low[t.ItemID] = min(low[t.ItemID], low[id])
				} else if onStack[id] {
					low[t.ItemID] = min(low[t.ItemID], state[id])
				}
			}
		}
		if low[t.ItemID] != state[t.ItemID] {
			return
		}
		cycle := stack[len(stack)-1] != t || slices.Contains(t.Predecessors, t.ItemID)
		for {
			member := stack[len(stack)-1]
			stack = stack[:len(stack)-1]
			delete(onStack, member.ItemID)
			member.Cycle = cycle
			ordered = append(ordered, member)
			if member == t {
				break
			}
		}
	}
	for _, t := range r.Tasks {
		visit(t)
	}
	moved := map[string]bool{}
	for _, t := range ordered {
		d := t.Schedule
		if t.ItemID == q.Move {
			d.shift(q.Days)
			moved[t.ItemID] = true
		}
		push := q.Cascade && q.Days > 0 && !t.Completed && d != nil && slices.ContainsFunc(t.Predecessors, func(id string) bool { return moved[id] })
		for _, id := range t.Predecessors {
			p := tasks[id]
			if p == nil || !p.Completed {
				t.Blocked = true
			}
			if push && p != nil && p.Schedule != nil {
				if shift := calendarDistance(p.Schedule.last, d.first) + 1; shift > 0 {
					d.shift(shift)
					moved[t.ItemID] = true
				}
			}
		}
		if moved[t.ItemID] {
			if t.Cycle {
				return errors.New("cannot reschedule a dependency cycle")
			}
			if t.Next != "" {
				t.Next = nextOccurrence(d.first, t.Repeat).Format(time.DateOnly)
			}
			value := map[string]any{"start": float64(d.first.UnixMilli()), "dateOnly": d.dateOnly}
			if d.hasEnd {
				value["end"] = float64(d.last.UnixMilli())
			}
			r.Changes = append(r.Changes, DatabaseCellChange{ItemID: t.ItemID, KeyID: q.Schedule, Value: value})
		}
	}
	for _, t := range r.Tasks {
		if t.Schedule != nil && t.Baseline != nil {
			slip := calendarDistance(t.Schedule.last, t.Baseline.last)
			t.Slip = &slip
		}
		for _, id := range t.Predecessors {
			p := tasks[id]
			if p == nil || p.Schedule == nil || t.Schedule == nil || !t.Schedule.first.After(p.Schedule.last) || t.Schedule.Start == p.Schedule.End {
				t.Conflicts = append(t.Conflicts, id)
			}
		}
	}
	slices.SortStableFunc(r.Tasks, func(a, b *ProjectTask) int {
		if a.Schedule == nil && b.Schedule == nil {
			return 0
		}
		if a.Schedule == nil {
			return 1
		}
		if b.Schedule == nil {
			return -1
		}
		return a.Schedule.first.Compare(b.Schedule.first)
	})
	return nil
}
