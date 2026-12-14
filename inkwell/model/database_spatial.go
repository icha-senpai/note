// Scribli - Refactor your thinking
// SPDX-License-Identifier: AGPL-3.0-or-later

package model

import (
	"encoding/json"
	"errors"
	"math"
	"slices"
	"strings"
	"time"

	"github.com/icha-senpai/note/inkwell/av"
	"github.com/icha-senpai/note/third_party/forks/lute/ast"
)

type SpatialRequest struct {
	Mode      string `json:"mode"`
	Latitude  string `json:"latitude,omitempty"`
	Longitude string `json:"longitude,omitempty"`
	Relation  string `json:"relation,omitempty"`
	Focus     string `json:"focus,omitempty"`
	Depth     int    `json:"depth,omitempty"`
	Search    string `json:"search,omitempty"`
}

type SpatialNode struct {
	ID        string   `json:"id"`
	Title     string   `json:"title"`
	Distance  int      `json:"distance"`
	Latitude  *float64 `json:"latitude,omitempty"`
	Longitude *float64 `json:"longitude,omitempty"`
	Issue     string   `json:"issue,omitempty"`
}

type DatabaseSpatial struct {
	Revision string         `json:"revision"`
	Name     string         `json:"name"`
	Nodes    []SpatialNode  `json:"nodes"`
	Links    []DatabaseLink `json:"links"`
	Plan     string         `json:"plan,omitempty"`
	CanvasID string         `json:"canvasID,omitempty"`
}

func spatialCoordinates(db *av.AttributeView, q SpatialRequest) (map[string][2]*float64, map[string]bool, error) {
	if q.Latitude == q.Longitude {
		return nil, nil, errors.New("choose distinct latitude and longitude fields")
	}
	if _, err := projectDatabaseFormulas(db, ""); err != nil {
		return nil, nil, err
	}
	points := map[string][2]*float64{}
	invalid := map[string]bool{}
	for i, id := range []string{q.Latitude, q.Longitude} {
		col, err := db.GetKeyValues(id)
		if err != nil || col.Key.Type != av.KeyTypeNumber {
			return nil, nil, errors.New("coordinates require numeric fields")
		}
		seen := map[string]bool{}
		for _, v := range col.Values {
			if v == nil || seen[v.BlockID] {
				return nil, nil, errors.New("ambiguous coordinate cell")
			}
			seen[v.BlockID] = true
			if v.FormulaError != "" || v.Type != av.KeyTypeNumber {
				invalid[v.BlockID] = true
				continue
			}
			if v.Number == nil || !v.Number.IsNotEmpty || v.FormulaEmpty {
				continue
			}
			n := v.Number.Content
			if math.Abs(n) > float64(90*(i+1)) {
				invalid[v.BlockID] = true
				continue
			}
			p := points[v.BlockID]
			p[i] = &n
			points[v.BlockID] = p
		}
	}
	return points, invalid, nil
}

func databaseSpatial(req KnowledgeRequest, o KnowledgeObject, source string) (*DatabaseSpatial, error) {
	q := *req.Spatial
	if q.Depth == 0 {
		q.Depth = 1
	}
	if q.Depth < 1 || q.Depth > 4 || len(q.Search) > 512 {
		return nil, errors.New("choose 1 to 4 relationship hops and a shorter search")
	}
	view := &DatabaseSpatial{Name: o.Title, Nodes: []SpatialNode{}, Links: []DatabaseLink{}}
	var db *av.AttributeView
	var edges []DatabaseLink
	var err error
	switch q.Mode {
	case "graph":
		edges, err = inspectDatabaseLinks(req.Notebook, func(candidate *av.AttributeView, raw []byte) {
			if candidate.ID == o.NativeID {
				db = candidate
				view.Revision = resourceHash(raw)
			}
		})
	case "map":
		scope := ""
		if IsEncryptedBox(req.Notebook) {
			scope = req.Notebook
		}
		raw, e := av.ReadAttributeViewDataInBoxLocked(o.NativeID, scope)
		if e != nil {
			return nil, e
		}
		view.Revision = resourceHash(raw)
		db, err = av.DecodeDatabaseForInspection(raw, o.NativeID)
	default:
		return nil, errors.New("choose graph or map")
	}
	if err != nil {
		return nil, err
	}
	if db == nil {
		return nil, errors.New("database unavailable for visualization")
	}
	primary, cols, err := transferColumns(db)
	if err != nil {
		return nil, err
	}
	var points map[string][2]*float64
	var invalid map[string]bool
	if q.Mode == "map" {
		points, invalid, err = spatialCoordinates(db, q)
		if err != nil {
			return nil, err
		}
	} else if q.Relation != "" && (cols[q.Relation] == nil || cols[q.Relation].Key.Type != av.KeyTypeRelation) {
		return nil, errors.New("unknown relation field")
	}
	prefix := "record:" + db.ID + ":"
	search := strings.ToLower(strings.TrimSpace(q.Search))
	distance := map[string]int{}
	for _, row := range primary.Values {
		id := prefix + row.BlockID
		title := row.Block.Content
		if title == "" {
			title = row.BlockID
		}
		if q.Focus != "" && id != q.Focus || !strings.Contains(strings.ToLower(title+" "+id), search) {
			continue
		}
		n := SpatialNode{ID: id, Title: title}
		if q.Mode == "map" {
			p := points[row.BlockID]
			if invalid[row.BlockID] {
				n.Issue = "invalid"
			} else if p[0] == nil || p[1] == nil {
				n.Issue = "missing"
			} else {
				n.Latitude, n.Longitude = p[0], p[1]
			}
		}
		view.Nodes = append(view.Nodes, n)
		distance[id] = 0
	}
	if q.Focus != "" && len(view.Nodes) == 0 {
		return nil, errors.New("focus record not found in the current selection")
	}
	if q.Mode == "map" {
		return view, nil
	}
	// Traverse undirected adjacency, retaining the original directed link
	// and its annotation identity exactly once, including two-way relations.
	for level := 0; level < q.Depth; level++ {
		for _, e := range edges {
			if q.Relation != "" && e.Field != q.Relation && e.BackField != q.Relation {
				continue
			}
			a, from := distance[e.From]
			b, to := distance[e.To]
			if from && a == level && !to {
				distance[e.To] = level + 1
				view.Nodes = append(view.Nodes, SpatialNode{ID: e.To, Title: e.ToTitle, Distance: level + 1})
			} else if to && b == level && !from {
				distance[e.From] = level + 1
				view.Nodes = append(view.Nodes, SpatialNode{ID: e.From, Title: e.FromTitle, Distance: level + 1})
			}
		}
	}
	for _, e := range edges {
		_, from := distance[e.From]
		_, to := distance[e.To]
		if from && to && (q.Relation == "" || q.Relation == e.Field || q.Relation == e.BackField) {
			view.Links = append(view.Links, e)
		}
	}
	slices.SortFunc(view.Nodes, func(a, b SpatialNode) int {
		if a.Distance != b.Distance {
			return a.Distance - b.Distance
		}
		return strings.Compare(a.Title+a.ID, b.Title+b.ID)
	})
	if len(view.Nodes) == 0 || len(view.Nodes) > 250 || len(view.Links) > 1000 {
		return view, nil
	}
	raw, err := json.Marshal([]any{req.Notebook, source, db.ID, q, view})
	if err != nil {
		return nil, err
	}
	view.Plan = resourceHash(raw)
	return view, nil
}

func saveSpatialCanvas(box string, view *DatabaseSpatial, plan string) error {
	if view.Plan == "" || view.Plan != plan {
		return errors.New("graph changed or exceeds Canvas limits; preview again")
	}
	id := ast.NewNodeID()
	ids := map[string]string{}
	nodes, edges := []any{}, []any{}
	width := int(math.Ceil(math.Sqrt(float64(len(view.Nodes)))))
	for i, n := range view.Nodes {
		ids[n.ID] = ast.NewNodeID()
		nodes = append(nodes, map[string]any{"id": ids[n.ID], "type": "text", "x": (i % width) * 300, "y": (i / width) * 180, "width": 250, "height": 120, "text": n.Title,
			"scribli": map[string]string{"kind": "record", "label": n.Title, "refID": n.ID, "notebook": box}})
	}
	for _, e := range view.Links {
		edges = append(edges, map[string]any{"id": ast.NewNodeID(), "fromNode": ids[e.From], "toNode": ids[e.To], "label": e.FieldName, "scribli": map[string]string{"relationship": e.ID}})
	}
	now := time.Now().UTC().Format(time.RFC3339)
	data, err := json.Marshal(map[string]any{"nodes": nodes, "edges": edges, "scribli": map[string]string{"id": id, "title": view.Name, "format": "json-canvas", "created": now, "updated": now, "graphRevision": view.Plan}})
	if err != nil {
		return err
	}
	scope := ""
	if IsEncryptedBox(box) {
		scope = box
	}
	if err = ValidateCanvasGraph(data); err != nil {
		return err
	}
	if err = CanvasStorage(scope).writeLocked(id, data, true); err != nil {
		return err
	}
	view.CanvasID = id
	IncSync()
	return nil
}
