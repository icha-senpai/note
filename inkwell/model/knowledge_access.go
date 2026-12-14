package model

import (
	"errors"
	"slices"
)

type KnowledgeAccess struct {
	HTTP string `json:"http"`
	MCP  string `json:"mcp"`
}

func (a KnowledgeAccess) valid() bool {
	levels := []string{"off", "read", "edit", "manage"}
	return slices.Contains(levels, a.HTTP) && slices.Contains(levels, a.MCP)
}

func (a KnowledgeAccess) allows(source, action string) bool {
	if source == "local-ui" {
		return true
	}
	if action == "access" {
		return false
	}
	level := a.HTTP
	if source == "mcp" || source == "agent" {
		level = a.MCP
	}
	switch level {
	case "manage":
		return true
	case "edit":
		if action == "apply_record" {
			return true
		}
		return KnowledgeRead(action) || slices.Contains([]string{"set", "clear", "set_local", "clear_local", "link", "unlink", "assign", "capture", "apply_cells", "time_change"}, action)
	case "read":
		return KnowledgeRead(action)
	default:
		return false
	}
}

// Always consult current permissions even when reading a past revision.
// Existing notebooks keep their authenticated admin access until changed.
func (j *knowledgeJournal) access() (KnowledgeAccess, error) {
	for i := len(j.Events) - 1; i >= 0; i-- {
		e := j.Events[i]
		if e.Action != "access" {
			continue
		}
		if e.Source != "local-ui" || e.Access == nil || !e.Access.valid() {
			return KnowledgeAccess{}, errors.New("invalid knowledge access policy")
		}
		return *e.Access, nil
	}
	return KnowledgeAccess{HTTP: "manage", MCP: "manage"}, nil
}
