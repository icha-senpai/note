package model

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"time"

	"github.com/icha-senpai/note/inkwell/treenode"
	"github.com/icha-senpai/note/third_party/forks/lute/ast"
)

type KnowledgeRule struct {
	Start        string `json:"start,omitempty"`
	EveryMinutes int    `json:"everyMinutes,omitempty"`
	ID           string `json:"id"`
	Name         string `json:"name"`
	CollectionID string `json:"collectionID"`
	Trigger      string `json:"trigger"`
	Watch        string `json:"watch,omitempty"`
	Field        string `json:"field"`
	Value        any    `json:"value"`
	Disabled     bool   `json:"disabled"`
}

type KnowledgeEffect struct {
	Object string `json:"object"`
	Field  string `json:"field"`
	Before any    `json:"before"`
	After  any    `json:"after"`
}

type KnowledgeRun struct {
	Slot    string            `json:"slot,omitempty"`
	Failure string            `json:"failure,omitempty"`
	ID      string            `json:"id"`
	Rule    string            `json:"rule"`
	Name    string            `json:"name"`
	Time    time.Time         `json:"time"`
	Source  string            `json:"source"`
	Trigger string            `json:"trigger"`
	UndoOf  string            `json:"undoOf,omitempty"`
	Changes []KnowledgeEffect `json:"changes"`
}

type knowledgeAutomation struct {
	schedules map[string]scheduleState
	rules     map[string]KnowledgeRule
	runs      []KnowledgeRun
	lastWrite map[[2]string]string
	undone    map[string]bool
}

func (s *knowledgeState) validateRule(rule KnowledgeRule) error {
	f, ok := s.fields[rule.Field]
	if !ok || f.Formula != "" || !validKnowledgeValue(f.Type, rule.Value) {
		return errors.New("automation requires a writable field and matching typed value")
	}
	c, ok := s.collections[rule.CollectionID]
	if !rule.Disabled && (slices.Contains(c.LocalFields, rule.Field) || slices.Contains(c.LocalFields, rule.Watch)) {
		return errors.New("source automation cannot watch or write collection-local fields")
	}
	if !ok || c.Archived && !rule.Disabled {
		return errors.New("select an active collection")
	}
	if !ast.IsNodeIDPattern(rule.ID) || rule.Name == "" || len(rule.Name) > 160 {
		return errors.New("invalid rule name or ID")
	}
	for _, r := range s.rules {
		if r.ID != rule.ID && strings.EqualFold(r.Name, rule.Name) {
			return errors.New("duplicate rule name")
		}
		if r.ID != rule.ID && !r.Disabled && !rule.Disabled && rule.Trigger == "change" && r.Trigger == "change" && r.Watch == rule.Watch && r.Field == rule.Field {
			return errors.New("another enabled rule already writes this field for that trigger")
		}
	}
	if rule.Trigger != "schedule" && (rule.Start != "" || rule.EveryMinutes != 0) {
		return errors.New("only scheduled rules accept a start and interval")
	}
	switch rule.Trigger {
	case "schedule":
		if _, err := time.Parse(time.RFC3339, rule.Start); err != nil || rule.Watch != "" || rule.EveryMinutes < 0 || rule.EveryMinutes > 525600 {
			return errors.New("choose a scheduled start and an interval of 0 to 525600 minutes")
		}
	case "button":
		if c.Query.Kind != "record" || c.Query.DatabaseID == "" || rule.Watch != "" {
			return errors.New("buttons require a collection scoped to one database")
		}
	case "manual":
		if rule.Watch != "" {
			return errors.New("manual rules cannot watch a field")
		}
	case "change":
		w, ok := s.fields[rule.Watch]
		if !ok || w.Formula != "" || rule.Field == rule.Watch {
			return errors.New("watch a different non-computed field")
		}
	default:
		return errors.New("unknown rule trigger")
	}
	return nil
}

func (s *knowledgeState) recordRun(run KnowledgeRun) error {
	if run.ID == "" || s.rules[run.Rule].ID == "" {
		return errors.New("unknown automation run")
	}
	if run.Trigger == "schedule" {
		state, ok := s.schedules[run.Rule]
		if !ok || run.Slot == "" || run.Slot <= state.last {
			return errors.New("invalid or duplicate schedule slot")
		}
		state.last = run.Slot
		s.schedules[run.Rule] = state
	}
	for _, change := range run.Changes {
		f, ok := s.fields[change.Field]
		if !ok || f.Formula != "" || !knowledgeID(change.Object) || change.After != nil && !validKnowledgeValue(f.Type, change.After) || s.values[change.Object][change.Field] != change.Before {
			return errors.New("automation history mismatch")
		}
		if s.values[change.Object] == nil {
			s.values[change.Object] = map[string]any{}
		}
		if change.After == nil {
			delete(s.values[change.Object], change.Field)
		} else {
			s.values[change.Object][change.Field] = change.After
		}
		s.lastWrite[[2]string{change.Object, change.Field}] = run.ID
	}
	if run.UndoOf != "" {
		s.undone[run.UndoOf] = true
	}
	s.runs = append(s.runs, run)
	return nil
}

func (s *knowledgeState) plan(req KnowledgeRequest, source string) (KnowledgeRun, string, error) {
	run := KnowledgeRun{Source: source, Time: time.Now().UTC(), Trigger: "manual", Changes: []KnowledgeEffect{}}
	if req.RunID != "" {
		idx := slices.IndexFunc(s.runs, func(r KnowledgeRun) bool { return r.ID == req.RunID })
		if idx < 0 || s.undone[req.RunID] || s.runs[idx].UndoOf != "" || len(s.runs[idx].Changes) == 0 {
			return run, "", errors.New("run unavailable for undo")
		}
		old := s.runs[idx]
		run.Rule, run.Name, run.UndoOf, run.Trigger = old.Rule, old.Name, old.ID, "undo"
		for _, change := range old.Changes {
			if s.lastWrite[[2]string{change.Object, change.Field}] != old.ID {
				return run, "", errors.New("a later edit prevents undo")
			}
			if _, err := s.identity(req.Notebook, change.Object); err != nil {
				return run, "", err
			}
			run.Changes = append(run.Changes, KnowledgeEffect{change.Object, change.Field, change.After, change.Before})
		}
	} else {
		rule, ok := s.rules[req.RuleID]
		if !ok || rule.Disabled && rule.Trigger != "schedule" || s.collections[rule.CollectionID].Archived {
			return run, "", errors.New("rule or collection is not active")
		}
		if rule.Trigger == "schedule" && req.Action == "run" {
			return run, "", errors.New("scheduled previews authorize activation, not manual execution")
		}
		run.Rule, run.Name = rule.ID, rule.Name
		query := s.collectionQuery(s.collections[rule.CollectionID])
		query.Order, query.Group, query.Measure = "", "", ""
		if rule.Trigger == "button" {
			if !strings.HasPrefix(req.Object, "record:"+query.DatabaseID+":") {
				return run, "", errors.New("choose a record in the button database")
			}
			run.Trigger = "button"
		}
		matched := false
		// Collect changes from the same snapshot, not from successive pages
		// that might change membership as the rule runs.
		err := s.scanKnowledge(req.Notebook, query, func(o KnowledgeObject) {
			if rule.Trigger == "button" && o.ID != req.Object {
				return
			}
			matched = true
			if before := s.values[o.ID][rule.Field]; before != rule.Value {
				run.Changes = append(run.Changes, KnowledgeEffect{o.ID, rule.Field, before, rule.Value})
			}
		})
		if err != nil {
			return run, "", err
		}
		if rule.Trigger == "button" && !matched {
			return run, "", errors.New("record does not match button conditions")
		}
		if len(run.Changes) > 10000 {
			return run, "", errors.New("narrow the collection to at most 10000 changes")
		}
	}
	raw, err := json.Marshal([]any{req.Notebook, s.revision, source, run.Rule, run.UndoOf, run.Changes})
	if err != nil {
		return run, "", err
	}
	digest := sha256.Sum256(raw)
	return run, hex.EncodeToString(digest[:]), nil
}

// Trigger once for the directly edited object. Generated writes are part
// of the original event, not new triggers, so rule chains cannot recurse.
func (s *knowledgeState) triggered(box string, o KnowledgeObject, e KnowledgeEvent) []KnowledgeRun {
	if e.Action != "set" && e.Action != "clear" && e.Action != "link" && e.Action != "unlink" {
		return nil
	}
	var runs []KnowledgeRun
	for _, r := range s.rules {
		c := s.collections[r.CollectionID]
		if r.Disabled || c.Archived || r.Trigger != "change" || r.Watch != e.Field.ID || s.values[o.ID][r.Field] == r.Value {
			continue
		}
		if !s.inScope(c.Query, o) || !c.Query.matches(s.projectLocal(box, o, c.ID)) {
			continue
		}
		runs = append(runs, KnowledgeRun{ID: rand.Text(), Rule: r.ID, Name: r.Name, Time: e.Time, Source: e.Source, Trigger: "change", Changes: []KnowledgeEffect{{o.ID, r.Field, s.values[o.ID][r.Field], r.Value}}})
	}
	slices.SortFunc(runs, func(a, b KnowledgeRun) int { return strings.Compare(a.Rule, b.Rule) })
	return runs
}

func (s *knowledgeState) inScope(q KnowledgeQuery, o KnowledgeObject) bool {
	if q.DatabaseID != "" && o.Parent != "database:"+q.DatabaseID {
		return false
	}
	if c := o.Capture; c != nil {
		if q.CaptureState != "" && c.State != q.CaptureState {
			return false
		}
		if q.Search != "" {
			o.Title += " " + c.Text
		}
	}
	if rel := o.Relationship; rel != nil {
		if o.NativeID != "" && q.Relation != "native" {
			return false
		}
		if q.Relation != "" && q.Relation != rel.Field && !(q.Relation == "native" && o.NativeID != "") || q.From != "" && q.From != rel.From || q.To != "" && q.To != rel.To {
			return false
		}
	}
	return (q.Document == "" || o.Document == q.Document || slices.ContainsFunc(o.Anchors, func(a KnowledgeAnchor) bool { return a.Document == q.Document })) && (q.Kind == o.Kind || q.Kind == "" && !knowledgeResourceKind(o.Kind)) &&
		(q.TypeID == "" || slices.Contains(s.lineage(s.types[o.ID]), q.TypeID)) &&
		(q.Search == "" || strings.Contains(strings.ToLower(o.Title+" "+o.ID), strings.ToLower(strings.TrimSpace(q.Search))))
}

func (s *knowledgeState) scanKnowledge(box string, q KnowledgeQuery, visit func(KnowledgeObject)) error {
	if q.Kind == "capture" {
		s.scanCaptures(box, q, visit)
		return nil
	}
	if q.Kind == "relationship" {
		if q.Relation == "native" {
			links, err := nativeDatabaseLinks(box)
			if err != nil {
				return err
			}
			for _, link := range links {
				obj := link.object()
				if !s.inScope(q, obj) {
					continue
				}
				obj = s.projectLocal(box, obj, q.LocalCollectionID)
				if q.matches(obj) {
					visit(obj)
				}
			}
			return nil
		}
		ids := make([]string, 0, len(s.relationships))
		for id := range s.relationships {
			ids = append(ids, id)
		}
		slices.Sort(ids)
		for _, id := range ids {
			obj := s.relationship(id)
			if !s.inScope(q, obj) {
				continue
			}
			obj = s.projectLocal(box, obj, q.LocalCollectionID)
			if q.matches(obj) {
				visit(obj)
			}
		}
		return nil
	}
	if knowledgeResourceKind(q.Kind) {
		objects, err := knowledgeResources(box, q.Kind, q.Document)
		if err != nil {
			return err
		}
		for _, o := range objects {
			if !s.inScope(q, o) {
				continue
			}
			o = s.projectLocal(box, o, q.LocalCollectionID)
			if q.matches(o) {
				visit(o)
			}
		}
		return nil
	}
	var entries []*treenode.BlockTree
	if q.Document != "" {
		doc, err := knowledgeIdentity(box, q.Document)
		if err != nil || doc.Kind != "document" {
			return ErrTreeNotFound
		}
		entries = treenode.GetBlockTreesByRootIDInBox(q.Document, box)
	} else {
		entries = treenode.GetBlockTreesByBoxID(box)
	}
	slices.SortFunc(entries, func(a, b *treenode.BlockTree) int { return strings.Compare(a.HPath+a.ID, b.HPath+b.ID) })
	add := func(o KnowledgeObject) {
		if !s.inScope(q, o) {
			return
		}
		o = s.projectLocal(box, o, q.LocalCollectionID)
		if q.matches(o) {
			visit(o)
		}
	}
	if q.Document == "" {
		notebook, _ := knowledgeIdentity(box, box)
		add(notebook)
	}
	// Old blocktree indexes can contain multiple rows for one native ID.
	seen := make(map[string]bool, len(entries))
	for _, bt := range entries {
		if bt.BoxID == box && !seen[bt.ID] {
			seen[bt.ID] = true
			add(knowledgeBlock(bt))
		}
	}
	return nil
}
