// Scribli - Refactor your thinking
// SPDX-License-Identifier: AGPL-3.0-or-later

package model

import (
	"crypto/rand"
	"errors"
	"os"
	"slices"
	"time"

	"github.com/icha-senpai/note/inkwell/util"
	"github.com/icha-senpai/note/third_party/forks/logging"
)

type scheduleState struct {
	source string
	last   string
}

// Coalesce missed intervals to one run. Persist the UTC slot together
// with its effects so a restart cannot repeat a completed interval.
func (rule KnowledgeRule) due(now time.Time, last string) string {
	start, err := time.Parse(time.RFC3339, rule.Start)
	if err != nil || rule.Disabled || rule.Trigger != "schedule" || now.Before(start) {
		return ""
	}
	if rule.EveryMinutes > 0 {
		interval := int64(rule.EveryMinutes) * 60
		count := (now.Unix() - start.Unix()) / interval
		start = time.Unix(start.Unix()+count*interval, int64(start.Nanosecond()))
		if start.After(now) {
			start = start.Add(-time.Duration(interval) * time.Second)
		}
	}
	slot := start.UTC().Format("2006-01-02T15:04:05.000000000Z")
	if slot <= last {
		return ""
	}
	return slot
}

func (s *knowledgeState) scheduledEvents(box string, now time.Time, access KnowledgeAccess) ([]KnowledgeEvent, error) {
	var ids []string
	for id := range s.schedules {
		ids = append(ids, id)
	}
	slices.Sort(ids)
	var events []KnowledgeEvent
	for _, id := range ids {
		state := s.schedules[id]
		rule := s.rules[id]
		slot := rule.due(now, state.last)
		if slot == "" || !access.allows(state.source, "run") {
			continue
		}
		run, _, err := s.plan(KnowledgeRequest{Notebook: box, RuleID: id}, state.source)
		if err != nil {
			run = KnowledgeRun{Rule: id, Name: rule.Name, Source: state.source, Failure: "schedule evaluation failed", Changes: []KnowledgeEffect{}}
		}
		run.Trigger, run.Slot, run.ID, run.Time = "schedule", slot, rand.Text(), now.UTC()
		event := KnowledgeEvent{Action: "run", Source: state.source, Revision: run.ID, Time: run.Time, Object: box, Runs: []KnowledgeRun{run}}
		if err = s.apply(event); err != nil {
			return nil, err
		}
		events = append(events, event)
	}
	return events, nil
}

// Cache file identity only, never notebook contents or decrypted rules.
// Any replacement, sync, or subsequent journal write forces rediscovery.
var idleScheduleJournals = map[string]os.FileInfo{}

func runNotebookSchedules(box string, now time.Time) error {
	if util.ReadOnly {
		return nil
	}
	release, err := util.TryWorkspaceWrite()
	if err != nil {
		return err
	}
	defer release()
	knowledgeLock.Lock()
	defer knowledgeLock.Unlock()
	HoldBoxReadLock(box)
	defer ReleaseBoxReadLock(box)
	if IsEncryptedBox(box) && !IsBoxUnlocked(box) {
		return nil
	}
	if _, err := os.Lstat(kitPath(box)); !os.IsNotExist(err) {
		return nil
	}
	path, err := knowledgePath(box)
	if err != nil {
		return err
	}
	stat, err := os.Stat(path)
	if os.IsNotExist(err) {
		delete(idleScheduleJournals, path)
		return nil
	}
	if err != nil {
		return err
	}
	if prior := idleScheduleJournals[path]; prior != nil && os.SameFile(prior, stat) && prior.Size() == stat.Size() && prior.ModTime() == stat.ModTime() {
		return nil
	}
	delete(idleScheduleJournals, path)
	j, err := readKnowledge(path, box)
	if err != nil {
		return err
	}
	access, err := j.access()
	if err != nil {
		return err
	}
	s, err := j.replay("")
	if err != nil {
		return err
	}
	native, nativeErr := s.runDatabaseSchedules(box, now, access)
	if len(s.schedules) == 0 && !native {
		idleScheduleJournals[path] = stat
		return nil
	}
	events, err := s.scheduledEvents(box, now, access)
	if err != nil || len(events) == 0 {
		return errors.Join(nativeErr, err)
	}
	j.Events = append(j.Events, events...)
	return errors.Join(nativeErr, j.save(path))
}

func KnowledgeScheduleJob() {
	if util.ReadOnly || Conf == nil {
		return
	}
	for _, box := range Conf.GetOpenedBoxes() {
		if err := runNotebookSchedules(box.ID, time.Now()); err != nil {
			logging.LogWarnf("notebook schedule check failed [%s]: %s", box.ID, err)
		}
	}
}
