// Scribli - Refactor your thinking
// SPDX-License-Identifier: AGPL-3.0-or-later

package model

import (
	"fmt"
	"testing"
	"time"

	"github.com/icha-senpai/note/inkwell/av"
)

func BenchmarkReportWeeklyPivot(b *testing.B) {
	for _, size := range []int{1000, 10000, 50000} {
		b.Run(fmt.Sprint(size), func(b *testing.B) {
			primary := &av.KeyValues{Key: &av.Key{ID: "row", Type: av.KeyTypeBlock}}
			date := &av.KeyValues{Key: &av.Key{ID: "date", Type: av.KeyTypeDate}}
			done := &av.KeyValues{Key: &av.Key{ID: "done", Type: av.KeyTypeCheckbox}}
			db := &av.AttributeView{ID: "project", KeyValues: []*av.KeyValues{primary, date, done}}
			start := time.Date(2025, 1, 1, 12, 0, 0, 0, time.Local)
			for i := 0; i < size; i++ {
				id := fmt.Sprintf("20250101120000-%07d", i)
				primary.Values = append(primary.Values, &av.Value{BlockID: id})
				date.Values = append(date.Values, &av.Value{BlockID: id, Type: av.KeyTypeDate, Date: &av.ValueDate{IsNotEmpty: true, Content: start.AddDate(0, 0, i%365).UnixMilli()}})
				done.Values = append(done.Values, &av.Value{BlockID: id, Type: av.KeyTypeCheckbox, Checkbox: &av.ValueCheckbox{Checked: i%2 == 0}})
			}
			q := &ReportRequest{Row: "date", Column: "done", Measure: "done", Period: "week"}
			b.ReportAllocs()
			b.ResetTimer()
			for i := 0; i < b.N; i++ {
				r := &DatabaseReport{}
				if err := aggregateReport(db, q, r); err != nil || r.Total.Count != size || r.Total.Sum != float64(size/2) {
					b.Fatal("incorrect pivot", r.Total, err)
				}
			}
		})
	}
}

func TestReportRecordTimestamps(t *testing.T) {
	created := time.Date(2020, 12, 31, 23, 59, 0, 0, time.Local).UnixMilli()
	updated := time.Date(2021, 1, 1, 0, 1, 0, 0, time.Local).UnixMilli()
	db := &av.AttributeView{ID: "log", KeyValues: []*av.KeyValues{
		{Key: &av.Key{ID: "title", Type: av.KeyTypeBlock}, Values: []*av.Value{
			{BlockID: "linked", Block: &av.ValueBlock{ID: "20250201120000-abcdefg", Created: created, Updated: updated}},
			{BlockID: "missing", Block: &av.ValueBlock{Created: created}, UpdatedAt: updated},
		}},
		{Key: &av.Key{ID: "entered", Type: av.KeyTypeCreated}},
		{Key: &av.Key{ID: "edited", Type: av.KeyTypeUpdated}},
	}}
	q := &ReportRequest{Row: "entered", Column: "edited", Period: "quarter", DateField: "edited", From: "2021-01-01", Through: "2021-01-01"}
	r := &DatabaseReport{}
	if err := aggregateReport(db, q, r); err != nil || r.Undated != 1 || len(r.Cells) != 1 || r.Cells[0].Row.Value != "2020-Q4" || r.Cells[0].Column.Value != "2021-Q1" {
		t.Fatal("expected only the stored membership dates", r, err)
	}
	q.Drill = r.Cells[0].ID
	r = &DatabaseReport{}
	if err := aggregateReport(db, q, r); err != nil || len(r.Records) != 1 || r.Records[0].ItemID != "linked" {
		t.Fatal("wrong timestamp drill", r, err)
	}
	q.Drill, q.Measure = "", "edited"
	if aggregateReport(db, q, &DatabaseReport{}) == nil {
		t.Fatal("timestamp accepted as a numeric measure")
	}
}

func TestReportPivotDrillAndMissingValues(t *testing.T) {
	primary := &av.KeyValues{Key: &av.Key{ID: "record", Type: av.KeyTypeBlock}}
	date := &av.KeyValues{Key: &av.Key{ID: "date", Type: av.KeyTypeDate}}
	done := &av.KeyValues{Key: &av.Key{ID: "done", Type: av.KeyTypeCheckbox}}
	db := &av.AttributeView{ID: "projects", KeyValues: []*av.KeyValues{primary, date, done}}
	for i := 0; i < 103; i++ {
		id := fmt.Sprint(i)
		primary.Values = append(primary.Values, &av.Value{BlockID: id})
		if i == 102 {
			continue
		}
		date.Values = append(date.Values, &av.Value{BlockID: id, Type: av.KeyTypeDate, Date: &av.ValueDate{IsNotEmpty: true, Content: time.Date(2021, 1, 1, 12, 0, 0, 0, time.Local).UnixMilli()}})
		done.Values = append(done.Values, &av.Value{BlockID: id, Type: av.KeyTypeCheckbox, Checkbox: &av.ValueCheckbox{Checked: i == 101}})
	}
	q := &ReportRequest{Row: "date", Column: "done", Measure: "done", Period: "week"}
	run := func() *DatabaseReport {
		t.Helper()
		r := &DatabaseReport{}
		if err := aggregateReport(db, q, r); err != nil {
			t.Fatal(err)
		}
		return r
	}
	r := run()
	if r.Total.Count != 103 || r.Total.Values != 102 || r.Total.Sum != 1 || len(r.Cells) != 3 {
		t.Fatal(r)
	}
	if c := r.Cells[0]; c.Row.Value != "2020-W53" || c.Column.Value != false || c.Stats.Values != 101 || c.Stats.Sum != 0 || r.Cells[2].Stats.Values != 0 {
		t.Fatal(r.Cells)
	}
	q.Drill = r.Cells[0].ID
	q.Page = 2
	if d := run(); d.Matches != 101 || len(d.Records) != 1 || d.Records[0].ItemID != "100" || d.Records[0].Value != false {
		t.Fatal(d)
	}
	q.Drill = ""
	q.Period = "quarter"
	if run().Cells[0].Row.Value != "2021-Q1" {
		t.Fatal("incorrect calendar quarter")
	}
	q.DateField, q.From, q.Through = "date", "2021-01-01", "2021-01-01"
	if d := run(); d.Total.Count != 102 || d.Undated != 1 {
		t.Fatal("inclusive date boundary or undated count")
	}
	q.From = "2021-01-02"
	if aggregateReport(db, q, &DatabaseReport{}) == nil {
		t.Fatal("accepted reverse period")
	}
	q.Through = ""
	if d := run(); d.Total.Count != 0 || len(d.Cells) != 0 {
		t.Fatal("empty period populated")
	}
	q.Measure = "absent"
	if aggregateReport(db, q, &DatabaseReport{}) == nil {
		t.Fatal("missing measure silently counted as zero")
	}
}
