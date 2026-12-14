// Scribli - Refactor your thinking
// SPDX-License-Identifier: AGPL-3.0-or-later

package model

import (
	"errors"
	"slices"
)

func (s *knowledgeState) validateLocalFields(c KnowledgeCollection) error {
	seen := map[string]bool{}
	for _, id := range c.LocalFields {
		field, ok := s.fields[id]
		if !ok || field.Formula != "" || field.Type == "relation" || seen[id] {
			return errors.New("choose distinct writable scalar fields for local overrides")
		}
		seen[id] = true
	}
	for _, rule := range s.rules {
		if rule.CollectionID == c.ID && !rule.Disabled && (seen[rule.Field] || seen[rule.Watch]) {
			return errors.New("disable the source automation before making its fields local")
		}
	}
	return nil
}

func (s *knowledgeState) collectionQuery(c KnowledgeCollection) KnowledgeQuery {
	q := c.Query
	if len(c.LocalFields) > 0 {
		q.LocalCollectionID = c.ID
	}
	return q
}

func localKey(collection, object string) string { return "collection:" + collection + ":" + object }

func (s *knowledgeState) applyLocal(e KnowledgeEvent) error {
	c, ok := s.collections[e.CollectionID]
	field := s.fields[e.Field.ID]
	if !ok || c.Archived || !slices.Contains(c.LocalFields, field.ID) {
		return errors.New("select an active collection-local field")
	}
	key := localKey(c.ID, e.Object)
	if e.Action == "clear_local" {
		if _, exists := s.values[key][field.ID]; !exists {
			return errors.New("no local override to clear")
		}
		delete(s.values[key], field.ID)
		return nil
	}
	if !validKnowledgeValue(field.Type, e.Value) {
		return errors.New("invalid local property value")
	}
	if s.values[key] == nil {
		s.values[key] = map[string]any{}
	}
	s.values[key][field.ID] = e.Value
	return nil
}

func (s *knowledgeState) localChange(req KnowledgeRequest, event KnowledgeEvent) (KnowledgeEvent, error) {
	c, ok := s.collections[req.CollectionID]
	if !ok || c.Archived || !slices.Contains(c.LocalFields, event.Field.ID) {
		return event, errors.New("select an active collection-local field")
	}
	obj, err := s.identity(req.Notebook, req.Object)
	if err != nil {
		return event, err
	}
	// Filtering a row out must not prevent clearing the override that hid it.
	if req.Action == "set_local" && (!s.inScope(c.Query, obj) || !c.Query.matches(s.projectLocal(req.Notebook, obj, c.ID))) {
		return event, errors.New("source no longer matches the collection")
	}
	event.CollectionID = c.ID
	if req.Action == "set_local" {
		event.Value = req.Value
	}
	return event, nil
}
