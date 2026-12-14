package model

import (
	"errors"
	"slices"
	"strings"
)

type KnowledgeSchema struct {
	ID     string          `json:"id"`
	Name   string          `json:"name"`
	Parent string          `json:"parent,omitempty"`
	Role   string          `json:"role,omitempty"`
	Layout string          `json:"layout,omitempty"`
	Fields []KnowledgeSlot `json:"fields"`
}

type KnowledgeSlot struct {
	Field   string `json:"field"`
	Default any    `json:"default,omitempty"`
}

// Parent lists are validated on replay too, before following any references.
func (s *knowledgeState) lineage(id string) []string {
	var result []string
	for id != "" {
		result = append(result, id)
		id = s.schemas[id].Parent
	}
	slices.Reverse(result)
	return result
}

func (s *knowledgeState) checkSchema(next KnowledgeSchema) error {
	if next.Name == "" || len(next.Name) > 160 || len(next.Role) > 160 || !slices.Contains([]string{"", "list", "grid"}, next.Layout) {
		return errors.New("invalid type name, role or layout")
	}
	if next.Parent != "" && s.schemas[next.Parent].ID == "" {
		return errors.New("unknown parent type")
	}
	if slices.Contains(s.lineage(next.Parent), next.ID) {
		return errors.New("circular type inheritance")
	}
	for _, other := range s.schemas {
		if next.ID != other.ID && strings.EqualFold(next.Name, other.Name) {
			return errors.New("type name already exists")
		}
	}
	seen := map[string]bool{}
	for _, slot := range next.Fields {
		field, ok := s.fields[slot.Field]
		if !ok || seen[slot.Field] {
			return errors.New("unknown or duplicate type field")
		}
		seen[slot.Field] = true
		if slot.Default != nil && (field.Formula != "" || !validKnowledgeValue(field.Type, slot.Default)) {
			return errors.New("invalid default for " + field.Name)
		}
	}
	return nil
}

// Type templates supply the lowest-priority defaults. Notebook, document
// and explicit values still win, and switching type never clears them.
func (s *knowledgeState) applyDefaults(o *KnowledgeObject) {
	seen := map[string]bool{}
	for _, id := range s.lineage(o.TypeID) {
		t := s.schemas[id]
		if t.Layout != "" {
			o.Layout = t.Layout
		}
		if t.Role != "" {
			o.Role = t.Role
		}
		for _, slot := range t.Fields {
			if !seen[slot.Field] {
				o.FieldOrder = append(o.FieldOrder, slot.Field)
				seen[slot.Field] = true
			}
			if slot.Default != nil {
				o.Properties[slot.Field] = slot.Default
				o.Origins[slot.Field] = id
			}
		}
	}
}
