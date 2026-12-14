package model

import (
	"cmp"
	"errors"
	"slices"
	"strings"

	"github.com/icha-senpai/note/third_party/forks/lute/ast"
)

type KnowledgeFilter struct {
	Field string `json:"field"`
	Op    string `json:"op"`
	Value any    `json:"value,omitempty"`
}

type KnowledgeQuery struct {
	LocalCollectionID string            `json:"localCollectionID,omitempty"`
	DatabaseID        string            `json:"databaseID,omitempty"`
	CaptureState      string            `json:"captureState,omitempty"`
	Relation          string            `json:"relation,omitempty"`
	From              string            `json:"from,omitempty"`
	To                string            `json:"to,omitempty"`
	Document          string            `json:"document,omitempty"`
	Kind              string            `json:"kind,omitempty"`
	TypeID            string            `json:"typeID,omitempty"`
	Search            string            `json:"search,omitempty"`
	Filters           []KnowledgeFilter `json:"filters,omitempty"`
	MatchAny          bool              `json:"matchAny,omitempty"`
	Order             string            `json:"order,omitempty"`
	Descending        bool              `json:"descending,omitempty"`
	Group             string            `json:"group,omitempty"`
	Measure           string            `json:"measure,omitempty"`
}

type KnowledgeCollection struct {
	LocalFields []string       `json:"localFields,omitempty"`
	ID          string         `json:"id"`
	Name        string         `json:"name"`
	Query       KnowledgeQuery `json:"query"`
	Archived    bool           `json:"archived"`
}

type KnowledgeSummary struct {
	GroupError bool    `json:"groupError,omitempty"`
	Key        any     `json:"key"`
	Count      int     `json:"count"`
	Values     int     `json:"values"`
	Sum        float64 `json:"sum"`
	Average    float64 `json:"average"`
	Minimum    float64 `json:"minimum"`
	Maximum    float64 `json:"maximum"`
	Errors     int     `json:"errors"`
}

type knowledgeBucket struct {
	key    any
	failed bool
}

func (s *knowledgeState) validateQuery(q KnowledgeQuery) error {
	if q.LocalCollectionID != "" && s.collections[q.LocalCollectionID].ID == "" {
		return errors.New("unknown local field collection")
	}
	if q.DatabaseID != "" && (q.Kind != "record" || !ast.IsNodeIDPattern(q.DatabaseID)) {
		return errors.New("databaseID requires record scope and a native database ID")
	}
	if q.CaptureState != "" && (q.Kind != "capture" || !slices.Contains([]string{"inbox", "filed", "archived"}, q.CaptureState)) {
		return errors.New("invalid capture filter")
	}
	if q.Kind == "relationship" {
		if q.Document != "" || q.Relation != "" && q.Relation != "native" && s.fields[q.Relation].Type != "relation" || q.From != "" && !knowledgeID(q.From) || q.To != "" && !knowledgeID(q.To) {
			return errors.New("invalid relationship query; use from and to for endpoints")
		}
	} else if q.Relation != "" || q.From != "" || q.To != "" {
		return errors.New("endpoint filters require relationship scope")
	}
	if !slices.Contains([]string{"", "document", "block", "notebook"}, q.Kind) && !knowledgeResourceKind(q.Kind) || q.TypeID != "" && s.schemas[q.TypeID].ID == "" || q.Document != "" && !ast.IsNodeIDPattern(q.Document) {
		return errors.New("unknown query scope")
	}
	if len(q.Filters) > 64 || len(q.Search) > 1024 {
		return errors.New("query exceeds limits")
	}
	for _, id := range []string{q.Order, q.Group, q.Measure} {
		if id != "" && (s.fields[id].ID == "" || s.fields[id].Type == "relation") {
			return errors.New("expected a scalar field")
		}
	}
	if q.Measure != "" && s.fields[q.Measure].Type != "number" {
		return errors.New("measure must be numeric")
	}
	for _, filter := range q.Filters {
		kind := s.fields[filter.Field].Type
		if kind == "" {
			return errors.New("unknown query field")
		}
		switch filter.Op {
		case "present", "missing", "error":
			if filter.Value != nil {
				return errors.New("presence checks do not take a value")
			}
			continue
		case "incoming", "outgoing":
			id, _ := filter.Value.(string)
			if kind != "relation" || filter.Value != nil && !knowledgeID(id) {
				return errors.New("invalid relationship filter")
			}
			continue
		case "contains":
			if kind != "text" {
				return errors.New("contains needs text")
			}
		case "lt", "lte", "gt", "gte":
			if kind == "boolean" {
				return errors.New("cannot order boolean filter values")
			}
		case "eq", "ne":
		default:
			return errors.New("unknown filter operator")
		}
		if !validKnowledgeValue(kind, filter.Value) {
			return errors.New("filter value does not match property type")
		}
	}
	return nil
}

func (s *knowledgeState) collectionChange(req KnowledgeRequest) (*KnowledgeCollection, error) {
	if req.Collection == nil {
		return nil, errors.New("collection required")
	}
	c := *req.Collection
	if c.Query.LocalCollectionID != "" {
		return nil, errors.New("saved queries use their own local fields")
	}
	c.Name = strings.TrimSpace(c.Name)
	if c.Name == "" || len(c.Name) > 160 {
		return nil, errors.New("invalid collection name")
	}
	if c.ID == "" {
		c.ID = ast.NewNodeID()
	} else if s.collections[c.ID].ID == "" {
		return nil, errors.New("unknown collection")
	}
	for _, other := range s.collections {
		if other.ID != c.ID && strings.EqualFold(c.Name, other.Name) {
			return nil, errors.New("duplicate collection name")
		}
	}
	if err := s.validateQuery(c.Query); err != nil {
		return nil, err
	}
	if err := s.validateLocalFields(c); err != nil {
		return nil, err
	}
	if c.Query.Document != "" && !c.Archived {
		doc, err := knowledgeIdentity(req.Notebook, c.Query.Document)
		if err != nil || doc.Kind != "document" {
			return nil, ErrTreeNotFound
		}
	}
	return &c, nil
}

func compareKnowledge(a, b any) int {
	if a == b {
		return 0
	}
	if a == nil {
		return 1
	}
	if b == nil {
		return -1
	}
	switch x := a.(type) {
	case string:
		return strings.Compare(x, b.(string))
	case float64:
		return cmp.Compare(x, b.(float64))
	case bool:
		if x {
			return 1
		}
	}
	return -1
}

func (f KnowledgeFilter) matches(o KnowledgeObject) bool {
	v, ok := o.Properties[f.Field]
	if f.Op == "error" {
		return o.Errors[f.Field] != ""
	}
	if f.Op == "incoming" || f.Op == "outgoing" {
		for _, edge := range o.Links {
			if edge.Field != f.Field {
				continue
			}
			source, target := edge.From, edge.To
			if f.Op == "incoming" {
				source, target = target, source
			}
			if source == o.ID && (f.Value == nil || f.Value == target) {
				return true
			}
		}
		return false
	}
	if f.Op == "present" || f.Op == "missing" {
		if !ok {
			ok = slices.ContainsFunc(o.Links, func(edge KnowledgeLink) bool { return edge.Field == f.Field && edge.From == o.ID })
		}
		return (f.Op == "present") == ok && o.Errors[f.Field] == ""
	}
	if !ok {
		return false
	}
	switch f.Op {
	case "eq":
		return v == f.Value
	case "ne":
		return v != f.Value
	case "contains":
		return strings.Contains(strings.ToLower(v.(string)), strings.ToLower(f.Value.(string)))
	case "lt":
		return compareKnowledge(v, f.Value) < 0
	case "lte":
		return compareKnowledge(v, f.Value) <= 0
	case "gt":
		return compareKnowledge(v, f.Value) > 0
	case "gte":
		return compareKnowledge(v, f.Value) >= 0
	}
	return false
}

func (q KnowledgeQuery) matches(o KnowledgeObject) bool {
	for _, f := range q.Filters {
		if f.matches(o) == q.MatchAny {
			return q.MatchAny
		}
	}
	return len(q.Filters) == 0 || !q.MatchAny
}

func (g *KnowledgeSummary) add(o KnowledgeObject, field string) {
	g.Count++
	if o.Errors[field] != "" {
		g.Errors++
		return
	}
	v, ok := o.Properties[field].(float64)
	if !ok {
		return
	}
	if g.Values == 0 {
		g.Minimum, g.Maximum = v, v
	}
	g.Minimum = min(g.Minimum, v)
	g.Maximum = max(g.Maximum, v)
	g.Values++
	g.Sum += v
	g.Average = g.Sum / float64(g.Values)
}

// Keep only IDs and sort keys while scanning. Re-project the requested
// page rather than retaining every object's properties and relationships.
type knowledgeHit struct {
	object KnowledgeObject
	key    any
}

func (q KnowledgeQuery) orderHits(hits []knowledgeHit) {
	if q.Order == "" {
		return
	}
	slices.SortStableFunc(hits, func(a, b knowledgeHit) int {
		order := compareKnowledge(a.key, b.key)
		if q.Descending && a.key != nil && b.key != nil {
			return -order
		}
		return order
	})
}
