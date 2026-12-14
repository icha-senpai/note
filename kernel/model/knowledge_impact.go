// Scribli - Refactor your thinking
// SPDX-License-Identifier: AGPL-3.0-or-later

package model

import (
	"encoding/json"
	"slices"
	"strings"
)

type PropertyDelta struct {
	Field  string        `json:"field"`
	Before PropertyState `json:"before"`
	After  PropertyState `json:"after"`
}

type PropertyImpact struct {
	before       KnowledgeObject
	Operation    string          `json:"operation"`
	Object       string          `json:"object"`
	Field        string          `json:"field,omitempty"`
	CollectionID string          `json:"collectionID,omitempty"`
	Target       string          `json:"target,omitempty"`
	TypeID       string          `json:"typeID,omitempty"`
	PreviousType string          `json:"previousType,omitempty"`
	Values       []PropertyDelta `json:"values"`
	Rules        []string        `json:"rules,omitempty"`
}

// Bind the review to the actual effects, not transient revision, link or run
// IDs allocated separately on each simulation.
func (impact *PropertyImpact) finish(req KnowledgeRequest, source string, after KnowledgeObject, event KnowledgeEvent) (string, error) {
	before := impact.before
	impact.before = KnowledgeObject{}
	impact.PreviousType = before.TypeID
	impact.TypeID = after.TypeID
	ids := map[string]bool{}
	for _, o := range []KnowledgeObject{before, after} {
		for id := range o.Properties {
			ids[id] = true
		}
		for id := range o.Errors {
			ids[id] = true
		}
	}
	read := func(o KnowledgeObject, id string) PropertyState {
		return PropertyState{Value: o.Properties[id], Origin: o.Origins[id], Error: o.Errors[id]}
	}
	impact.Values = []PropertyDelta{}
	for id := range ids {
		a, b := read(before, id), read(after, id)
		if a != b || id == event.Field.ID {
			impact.Values = append(impact.Values, PropertyDelta{Field: id, Before: a, After: b})
		}
	}
	slices.SortFunc(impact.Values, func(a, b PropertyDelta) int { return strings.Compare(a.Field, b.Field) })
	for _, run := range event.Runs {
		impact.Rules = append(impact.Rules, run.Rule)
	}
	raw, err := json.Marshal([]any{"knowledge-change-v1", req.Notebook, source, req.Revision, req.Value, impact})
	if err != nil {
		return "", err
	}
	return resourceHash(raw), nil
}
