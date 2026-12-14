// Scribli - Refactor your thinking
// SPDX-License-Identifier: AGPL-3.0-or-later

package model

import (
	"testing"
	"time"
)

func TestRecurringCalendarBoundaries(t *testing.T) {
	zone, err := time.LoadLocation("America/New_York")
	if err != nil {
		t.Fatal(err)
	}
	for _, test := range []struct {
		start, rule, end string
		days             int
	}{
		{"2024-01-31", "monthly", "2024-02-29", 29},
		{"2024-02-29", "monthly", "2024-03-31", 31},
		{"2024-02-29", "yearly", "2025-02-28", 365},
		{"2024-03-08", "weekdays", "2024-03-11", 3},
		{"2024-11-02", "weekly", "2024-11-09", 7},
		{"2024-11-30", "quarterly", "2025-02-28", 90},
	} {
		start, err := time.ParseInLocation(time.DateOnly, test.start, zone)
		if err != nil {
			t.Fatal(err)
		}
		start = start.Add(9 * time.Hour)
		next := nextOccurrence(start, test.rule)
		if next.Hour() != 9 || next.Format(time.DateOnly) != test.end || calendarDistance(next, start) != test.days {
			t.Fatalf("%+v: got %v", test, next)
		}
	}
}
