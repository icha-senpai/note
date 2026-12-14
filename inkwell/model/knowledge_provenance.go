// Scribli - Refactor your thinking
// SPDX-License-Identifier: AGPL-3.0-or-later

package model

import (
	"errors"
	"slices"
	"time"
)

type PropertyState struct {
	Value  any    `json:"value"`
	Origin string `json:"origin,omitempty"`
	Error  string `json:"error,omitempty"`
}

type CalculationStep struct {
	Field   string        `json:"field"`
	Name    string        `json:"name"`
	Formula string        `json:"formula,omitempty"`
	Inputs  []string      `json:"inputs,omitempty"`
	State   PropertyState `json:"state"`
}

// Follow actual reads, not the static dependency list: choose, coalesce,
// errors and boolean short-circuiting can skip entire subexpressions.
func (s *knowledgeState) explainProperty(req KnowledgeRequest, source string, obj KnowledgeObject) (*KnowledgeResult, error) {
	id := req.Field.ID
	if s.formulas[id] == nil {
		return nil, errors.New("select a computed property at this revision")
	}
	o := s.projectLocal(req.Notebook, obj, req.CollectionID)
	result := &KnowledgeResult{Notebook: req.Notebook, Client: source, Revision: s.revision}
	steps, err := s.calculationSteps(id, o)
	if err != nil {
		return nil, err
	}
	result.Calculation = steps
	result.Total = len(steps)
	return result, nil
}

func (s *knowledgeState) calculationSteps(id string, o KnowledgeObject) ([]CalculationStep, error) {
	var steps []CalculationStep
	pending := []string{id}
	seen := map[string]bool{id: true}
	counts := map[string]int{}
	for i := 0; i < len(pending); i++ {
		if i >= 256 {
			return nil, errors.New("calculation exceeds 256 fields; inspect an intermediate formula")
		}
		key := pending[i]
		field := s.fields[key]
		step := CalculationStep{Field: key, Name: field.Name, Formula: field.Formula, State: PropertyState{Value: o.Properties[key], Origin: o.Origins[key], Error: o.Errors[key]}}
		if n, ok := counts[key]; ok {
			step.State = PropertyState{Value: n, Origin: o.ID}
		}
		if formula := s.formulas[key]; formula != nil {
			add := func(ref string) {
				if !slices.Contains(step.Inputs, ref) {
					step.Inputs = append(step.Inputs, ref)
				}
				if !seen[ref] {
					seen[ref] = true
					pending = append(pending, ref)
				}
			}
			read := func(ref string) (any, error) {
				add(ref)
				if msg := o.Errors[ref]; msg != "" {
					return nil, errors.New(msg)
				}
				return o.Properties[ref], nil
			}
			// Values and errors come from the original projection, including
			// result range checks. Only the path is collected on this pass.
			_, _ = formula.evaluateObserved(&o, read, func(ref string, n int) { add(ref); counts[ref] = n })
		}
		steps = append(steps, step)
	}
	return steps, nil
}

type PropertyRun struct {
	ID      string `json:"id"`
	Rule    string `json:"rule"`
	Trigger string `json:"trigger"`
	UndoOf  string `json:"undoOf,omitempty"`
}

type PropertyChange struct {
	Revision string         `json:"revision"`
	Previous string         `json:"previous"`
	Time     time.Time      `json:"time"`
	Source   string         `json:"source"`
	Action   string         `json:"action"`
	Object   string         `json:"object"`
	Field    string         `json:"field,omitempty"`
	Before   PropertyState  `json:"before"`
	After    PropertyState  `json:"after"`
	Link     *KnowledgeLink `json:"link,omitempty"`
	Runs     []PropertyRun  `json:"runs,omitempty"`
}

func (s *knowledgeState) propertyInputs(id string) map[string]bool {
	inputs := map[string]bool{id: true}
	var visit func(*knowledgeFormula)
	visit = func(term *knowledgeFormula) {
		if term == nil {
			return
		}
		if term.ref != "" && !inputs[term.ref] {
			inputs[term.ref] = true
			visit(s.formulas[term.ref])
		}
		for _, arg := range term.args {
			visit(arg)
		}
	}
	visit(s.formulas[id])
	return inputs
}

// Project both sides of each change using the definitions in effect then.
// This includes changes from an inherited value, formula input, template or
// automation, but not a write hidden by a more specific override.
func (j *knowledgeJournal) propertyChanges(req KnowledgeRequest, source string, end *knowledgeState, obj KnowledgeObject) (*KnowledgeResult, error) {
	field, ok := end.fields[req.Field.ID]
	if !ok {
		return nil, errors.New("select an existing property")
	}
	if req.CollectionID != "" && end.collections[req.CollectionID].ID == "" {
		return nil, errors.New("unknown collection")
	}
	if req.Explain {
		if req.Page != 0 || req.PageSize != 0 {
			return nil, errors.New("explain one revision without paging")
		}
		return end.explainProperty(req, source, obj)
	}
	if req.PageSize == 0 {
		req.PageSize = 25
	}
	if req.Page < 0 || req.Page > 1000000 || req.PageSize < 1 || req.PageSize > 100 {
		return nil, errors.New("invalid history page or size")
	}
	if req.Page > 1 && req.At == "" {
		return nil, errors.New("use at with the first page revision")
	}
	state, err := j.replay("initial")
	if err != nil {
		return nil, err
	}
	var events []PropertyChange
	var before PropertyState
	var inputs map[string]bool
	count := 0
	for _, e := range j.Events {
		if state.revision == end.revision {
			break
		}
		change := PropertyChange{Previous: state.revision, Revision: e.Revision, Time: e.Time, Source: e.Source, Action: e.Action, Object: e.Object, Field: e.Field.ID, Before: before}
		if (e.Action == "link" || e.Action == "unlink") && e.Field.ID == field.ID && (e.Object == obj.ID || e.Target == obj.ID) {
			edge := KnowledgeLink{Field: field.ID, From: e.Object, To: e.Target}
			edge.ID = state.edges[obj.ID][edge]
			if e.Action == "link" {
				edge.ID = knowledgeRelationshipID(e.Revision)
			}
			change.Link = &edge
		}
		if err = state.apply(e); err != nil {
			return nil, err
		}
		if state.fields[field.ID].ID == "" {
			continue
		}
		if inputs == nil || e.Action == "define" && inputs[e.Field.ID] {
			inputs = state.propertyInputs(field.ID)
		}
		if field.Type == "relation" {
			if change.Link == nil {
				continue
			}
			if e.Action == "link" {
				count++
			} else {
				count--
			}
			change.After = PropertyState{Value: count, Origin: obj.ID}
			if before.Value == nil {
				change.Before = PropertyState{Value: 0, Origin: obj.ID}
			}
		} else {
			if len(e.Runs) == 0 {
				switch e.Action {
				case "define", "set", "clear", "set_local", "clear_local", "link", "unlink":
					if !inputs[e.Field.ID] {
						continue
					}
				case "schema", "collection", "assign":
				default:
					continue
				}
			}
			p := state.projectLocal(req.Notebook, obj, req.CollectionID)
			change.After = PropertyState{Value: p.Properties[field.ID], Origin: p.Origins[field.ID], Error: p.Errors[field.ID]}
			if change.After == before {
				continue
			}
		}
		for _, run := range e.Runs {
			if slices.ContainsFunc(run.Changes, func(c KnowledgeEffect) bool {
				return inputs[c.Field] && (c.Object == obj.ID || state.fields[c.Field].Inherit && (c.Object == req.Notebook || c.Object == obj.Parent || c.Object == obj.Document))
			}) {
				change.Runs = append(change.Runs, PropertyRun{run.ID, run.Rule, run.Trigger, run.UndoOf})
			}
		}
		before = change.After
		events = append(events, change)
	}
	slices.Reverse(events)
	start := min(len(events), (max(req.Page, 1)-1)*req.PageSize)
	stop := min(start+req.PageSize, len(events))
	res := &KnowledgeResult{Client: source, Notebook: req.Notebook, Revision: end.revision, Total: len(events), Provenance: events[start:stop], Fields: []KnowledgeField{field}}
	if stop < len(events) {
		res.NextPage = max(req.Page, 1) + 1
	}
	return res, nil
}
