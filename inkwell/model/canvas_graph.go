// SPDX-License-Identifier: AGPL-3.0-or-later

package model

import (
	"encoding/json"
	"errors"
	"strings"
)

// Decode only identity and navigation fields. Never reserialize a projection
// over the original board: extensions may contain unknown or high-precision data.
type CanvasGraph struct {
	Scribli struct{ ID, Title, Updated string }
	Nodes   []struct {
		ID, Text, Label, File, URL string
		Scribli                    struct {
			Label, Kind, RefID, Notebook, DatabaseID, ViewID, AssetPath, Query string
			Ink                                                                *CanvasInk
		}
	}
	Edges []struct {
		ID, FromNode, ToNode, Label string
		Scribli                     struct{ Relationship string }
	}
}

func (g *CanvasGraph) Validate() error {
	if g.Nodes == nil || g.Edges == nil {
		return errors.New("expected Canvas nodes and edges")
	}
	nodes, edges := map[string]bool{}, map[string]bool{}
	for _, n := range g.Nodes {
		if strings.TrimSpace(n.ID) == "" || nodes[n.ID] {
			return errors.New("missing or duplicate Canvas node ID")
		}
		nodes[n.ID] = true
		if n.Scribli.Kind == "ink" {
			if err := n.Scribli.Ink.validate(); err != nil {
				return err
			}
		}
	}
	for _, e := range g.Edges {
		if strings.TrimSpace(e.ID) == "" || edges[e.ID] {
			return errors.New("missing or duplicate Canvas connector ID")
		}
		if !nodes[e.FromNode] || !nodes[e.ToNode] {
			return errors.New("unknown Canvas edge endpoint")
		}
		edges[e.ID] = true
	}
	return nil
}

func ValidateCanvasGraph(data []byte) error {
	var graph CanvasGraph
	if json.Unmarshal(data, &graph) != nil {
		return errors.New("invalid Canvas graph")
	}
	return graph.Validate()
}

func (g *CanvasGraph) Matches(query string) (cards, connectors int) {
	if query == "" {
		return
	}
	match := func(fields ...string) bool {
		for _, field := range fields {
			if strings.Contains(strings.ToLower(field), query) {
				return true
			}
		}
		return false
	}
	for _, n := range g.Nodes {
		s := n.Scribli
		if match(n.ID, n.Text, n.Label, n.File, n.URL, s.Label, s.RefID, s.DatabaseID, s.ViewID, s.AssetPath, s.Query) {
			cards++
		}
	}
	for _, e := range g.Edges {
		if match(e.ID, e.Label, e.Scribli.Relationship) {
			connectors++
		}
	}
	return
}
