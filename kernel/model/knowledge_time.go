// Scribli - Refactor your thinking
// SPDX-License-Identifier: AGPL-3.0-or-later

package model

import (
	"errors"
	"slices"
	"strings"
	"time"

	"github.com/icha-senpai/note/third_party/forks/lute/ast"
)

type TimeChange struct {
	Operation string `json:"operation"`
	Record    string `json:"record,omitempty"`
	ID        string `json:"id,omitempty"`
	Minutes   int    `json:"minutes,omitempty"`
}

type TimeEntry struct {
	ID      string     `json:"id"`
	Record  string     `json:"record"`
	Started time.Time  `json:"started"`
	Ended   *time.Time `json:"ended,omitempty"`
	Millis  int64      `json:"millis"`
	Manual  bool       `json:"manual,omitempty"`
	Voided  bool       `json:"voided,omitempty"`
}

type TimeLog struct {
	Active  *TimeEntry       `json:"active,omitempty"`
	Entries []TimeEntry      `json:"entries"`
	Totals  map[string]int64 `json:"totals"`
}

func (s *knowledgeState) timeChange(req KnowledgeRequest, e KnowledgeEvent) (KnowledgeEvent, error) {
	if req.TimeChange == nil || req.Object != req.Notebook {
		return e, errors.New("supply a notebook time change")
	}
	change := req.TimeChange
	entry := TimeEntry{ID: ast.NewNodeID(), Record: change.Record, Started: e.Time}
	switch change.Operation {
	case "start", "log":
		if change.ID != "" {
			return e, errors.New("new entries use generated IDs")
		}
		obj, err := s.identity(req.Notebook, change.Record)
		if err != nil || obj.Kind != "record" || obj.Unavailable {
			return e, errors.New("select an available database record")
		}
		if change.Operation == "start" {
			if s.activeTimer != "" || change.Minutes != 0 {
				return e, errors.New("stop the active timer before starting another")
			}
		} else {
			if change.Minutes < 1 || change.Minutes > 1440 {
				return e, errors.New("log 1 to 1440 minutes")
			}
			entry.Manual = true
			entry.Ended = &e.Time
			entry.Millis = int64(change.Minutes) * 60000
			entry.Started = e.Time.Add(-time.Duration(change.Minutes) * time.Minute)
		}
	case "stop", "void":
		old, ok := s.timeEntries[change.ID]
		if !ok || old.Voided || change.Record != "" && change.Record != old.Record {
			return e, errors.New("unknown time entry")
		}
		entry = old
		if change.Operation == "stop" {
			if change.ID != s.activeTimer || e.Time.Before(old.Started) {
				return e, errors.New("timer not running or clock moved backwards")
			}
			entry.Ended = &e.Time
			entry.Millis = e.Time.Sub(old.Started).Milliseconds()
		} else {
			entry.Voided = true
		}
	default:
		return e, errors.New("unknown time operation")
	}
	e.TimeEntry = &entry
	return e, nil
}

func (s *knowledgeState) applyTime(entry *TimeEntry) error {
	if entry == nil || !ast.IsNodeIDPattern(entry.ID) || !strings.HasPrefix(entry.Record, "record:") || !knowledgeID(entry.Record) || entry.Millis < 0 || entry.Started.IsZero() {
		return errors.New("invalid time entry")
	}
	if s.timeEntries == nil {
		s.timeEntries = map[string]TimeEntry{}
	}
	if old, ok := s.timeEntries[entry.ID]; ok && (old.Record != entry.Record || old.Voided || !old.Started.Equal(entry.Started) || old.Ended != nil && !entry.Voided) {
		return errors.New("time entry history mismatch")
	}
	if entry.Ended == nil && !entry.Voided {
		if s.activeTimer != "" {
			return errors.New("overlapping active timers")
		}
		s.activeTimer = entry.ID
	} else if s.activeTimer == entry.ID {
		s.activeTimer = ""
	}
	s.timeEntries[entry.ID] = *entry
	return nil
}

func (s *knowledgeState) timeLog() *TimeLog {
	log := &TimeLog{Entries: []TimeEntry{}, Totals: map[string]int64{}}
	for _, entry := range s.timeEntries {
		if entry.Voided {
			continue
		}
		if entry.ID == s.activeTimer {
			log.Active = &entry
			continue
		}
		log.Entries = append(log.Entries, entry)
		log.Totals[entry.Record] += entry.Millis
	}
	slices.SortFunc(log.Entries, func(a, b TimeEntry) int {
		if cmp := b.Ended.Compare(*a.Ended); cmp != 0 {
			return cmp
		}
		return strings.Compare(a.ID, b.ID)
	})
	return log
}
