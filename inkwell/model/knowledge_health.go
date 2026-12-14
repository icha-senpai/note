package model

import (
	"cmp"
	"encoding/json"
	"errors"
	"slices"
	"strings"

	"github.com/icha-senpai/note/inkwell/sql"
	"github.com/icha-senpai/note/third_party/forks/lute/ast"
)

type KnowledgeIssue struct {
	Label     string `json:"label,omitempty"`
	Locations int    `json:"locations,omitempty"`
	Kind      string `json:"kind"`
	Object    string `json:"object"`
	Target    string `json:"target,omitempty"`
}

type KnowledgeHealth struct {
	Scan       string           `json:"scan"`
	NextPage   int              `json:"nextPage,omitempty"`
	Checked    map[string]int   `json:"checked"`
	Counts     map[string]int   `json:"counts"`
	Incomplete []string         `json:"incomplete"`
	Issues     []KnowledgeIssue `json:"issues"`
	Total      int              `json:"total"`
}

// This is a diagnostic, never a cleanup plan. A reference outside this
// notebook can point into an intentionally closed or private notebook.
func (s *knowledgeState) health(req KnowledgeRequest) (*KnowledgeHealth, error) {
	if req.Page < 0 || req.Page > 1000000 || len(req.Search) > 512 {
		return nil, errors.New("invalid health page")
	}
	if !slices.Contains([]string{"", "resource", "external", "isolated", "duplicate", "formula", "endpoint", "shortcut", "passage", "pin", "canvasGraph", "canvasTarget", "canvasLink"}, req.Kind) {
		return nil, errors.New("unknown health finding category")
	}
	box := req.Notebook
	h := &KnowledgeHealth{Checked: map[string]int{}, Counts: map[string]int{}, Incomplete: []string{}, Issues: []KnowledgeIssue{}}
	seen := map[string]bool{}
	docs := map[string]string{}
	titles := map[string][]string{}
	connected := map[string]bool{}
	var boards []KnowledgeObject
	databaseHosts := map[string]string{}
	add := func(kind, id, target string) {
		h.Counts[kind]++
		h.Issues = append(h.Issues, KnowledgeIssue{Kind: kind, Object: id, Target: target})
	}
	for _, kind := range []string{"", "canvas", "database", "record", "asset", "card", "relationship", "capture"} {
		err := s.scanKnowledge(box, KnowledgeQuery{Kind: kind}, func(o KnowledgeObject) {
			seen[o.ID] = true
			if o.Kind == "database" && !o.Unavailable {
				for _, a := range o.Anchors {
					databaseHosts[a.Block] = o.ID
				}
			}
			if o.Kind == "canvas" && !o.Unavailable && len(o.Anchors) > 0 {
				boards = append(boards, o)
			}
			if o.Capture != nil && o.Document != "" && !seen[o.Document] {
				add("endpoint", o.ID, o.Document)
			}
			h.Checked[o.Kind]++
			if o.Kind == "document" && o.ID != box {
				name := strings.ToLower(strings.TrimSpace(o.Title[strings.LastIndex(o.Title, "/")+1:]))
				titles[name] = append(titles[name], o.ID)
				docs[o.ID] = o.ID
			} else if o.Kind == "block" {
				docs[o.ID] = o.Document
			}
			if o.Unavailable && len(o.Anchors) > 0 {
				add("resource", o.Anchors[0].Block, o.ID)
				last := &h.Issues[len(h.Issues)-1]
				last.Label = o.Title
				last.Locations = len(o.Anchors)
			}
			for id := range o.Errors {
				add("formula", o.ID, id)
			}
		})
		if err != nil {
			if kind == "" {
				kind = "documents"
			}
			h.Incomplete = append(h.Incomplete, kind)
		}
	}
	for _, ids := range titles {
		if len(ids) > 1 {
			slices.Sort(ids)
			for i, id := range ids {
				add("duplicate", id, ids[(i+1)%len(ids)])
			}
		}
	}
	for id, link := range s.relationships {
		for _, endpoint := range []string{link.From, link.To} {
			if !seen[endpoint] {
				add("endpoint", id, endpoint)
			}
			if doc := docs[endpoint]; doc != "" {
				connected[doc] = true
			}
		}
	}
	for _, id := range s.workspace.targets() {
		if s.destination(box, id).Unavailable {
			add("shortcut", box, id)
		}
	}
	// Check saved links against this notebook only. A captured graph remains a
	// snapshot: checking its provenance must never relink or rewrite the board.
	scope := CanvasStorage("")
	if IsEncryptedBox(box) {
		scope = CanvasStorage(box)
	}
	var native map[string]KnowledgeLink
	for _, board := range boards {
		raw, readErr := scope.readLocked(board.NativeID)
		var graph CanvasGraph
		anchor := board.Anchors[0].Block
		if readErr != nil || json.Unmarshal(raw, &graph) != nil || graph.Validate() != nil {
			add("canvasGraph", anchor, board.ID)
			continue
		}
		records := map[string]string{}
		for _, node := range graph.Nodes {
			s := node.Scribli
			target := s.RefID
			switch s.Kind {
			case "record":
				if s.Notebook != box {
					continue
				}
				records[node.ID] = target
			case "database":
				target = "database:" + s.DatabaseID
			case "document", "block", "executable_output":
			default:
				continue
			}
			h.Checked["canvasTargets"]++
			if !seen[target] || s.Kind == "database" && s.RefID != "" && databaseHosts[s.RefID] != target {
				add("canvasTarget", anchor, target)
				h.Issues[len(h.Issues)-1].Label = board.Title + " / " + node.ID
			} else if doc := docs[target]; doc != "" && docs[anchor] != doc {
				connected[doc], connected[docs[anchor]] = true, true
			}
		}
		for _, edge := range graph.Edges {
			link := edge.Scribli.Relationship
			from, to := records[edge.FromNode], records[edge.ToNode]
			if link == "" || from == "" || to == "" {
				continue
			}
			if native == nil {
				links, err := nativeDatabaseLinks(box)
				native = map[string]KnowledgeLink{}
				if err != nil {
					h.Incomplete = append(h.Incomplete, "canvasLinks")
				}
				for _, l := range links {
					native[l.ID] = l.KnowledgeLink
				}
			}
			if slices.Contains(h.Incomplete, "canvasLinks") {
				continue
			}
			h.Checked["canvasLinks"]++
			if l := native[link]; l.From != from || l.To != to {
				add("canvasLink", anchor, link)
				h.Issues[len(h.Issues)-1].Label = board.Title + " / " + edge.ID
			}
		}
	}
	placements, err := sql.QueryNoLimitArgsInBox(`SELECT DISTINCT b.id, a.value AS source,
		CASE WHEN EXISTS (SELECT 1 FROM attributes p WHERE p.box=b.box AND p.block_id=b.id AND p.name=?) THEN 'pin' ELSE 'passage' END AS mode
		FROM blocks b JOIN attributes a ON a.box=b.box AND a.block_id=b.id
		WHERE b.box=? AND b.type='query_embed' AND a.name=?`, box, embedPinAttr, box, embedSourceAttr)
	if err != nil {
		h.Incomplete = append(h.Incomplete, "passages")
	} else {
		for _, p := range placements {
			id, _ := p["id"].(string)
			source, _ := p["source"].(string)
			mode, _ := p["mode"].(string)
			if !seen[id] {
				continue
			}
			h.Checked["passages"]++
			if !seen[source] {
				add(mode, id, source)
			} else if docs[id] != docs[source] {
				connected[docs[id]], connected[docs[source]] = true, true
			}
		}
	}
	rows, err := sql.QueryNoLimitArgsInBox("SELECT DISTINCT block_id, def_block_id FROM refs WHERE box = ?", box, box)
	if err != nil {
		h.Incomplete = append(h.Incomplete, "refs")
	} else {
		for _, row := range rows {
			from, _ := row["block_id"].(string)
			to, _ := row["def_block_id"].(string)
			if !ast.IsNodeIDPattern(from) || !ast.IsNodeIDPattern(to) || !seen[from] {
				continue
			}
			h.Checked["refs"]++
			if !seen[to] {
				add("external", from, to)
			}
			if docs[from] != docs[to] {
				connected[docs[from]], connected[docs[to]] = true, true
			}
		}
		for id, doc := range docs {
			if id == doc && !connected[id] {
				add("isolated", id, "")
			}
		}
	}
	slices.SortFunc(h.Issues, func(a, b KnowledgeIssue) int {
		return cmp.Or(strings.Compare(a.Kind, b.Kind), strings.Compare(a.Object, b.Object), strings.Compare(a.Target, b.Target), strings.Compare(a.Label, b.Label))
	})
	// A restored attachment can change this list without a journal event.
	// Bind all filters and pages to the same ordered findings, not just the revision.
	raw, err := json.Marshal([]any{box, s.revision, h.Checked, h.Incomplete, h.Issues})
	if err != nil {
		return nil, err
	}
	h.Scan = resourceHash(raw)
	if req.HealthScan != "" && req.HealthScan != h.Scan {
		return nil, errors.New("notebook findings changed; check the notebook again")
	}
	search := strings.ToLower(strings.TrimSpace(req.Search))
	h.Issues = slices.DeleteFunc(h.Issues, func(issue KnowledgeIssue) bool {
		return req.Kind != "" && issue.Kind != req.Kind || search != "" && !strings.Contains(strings.ToLower(issue.Label+" "+issue.Object+" "+issue.Target), search)
	})
	h.Total = len(h.Issues)
	start := min(h.Total, max(0, req.Page-1)*100)
	if start+100 < h.Total {
		h.NextPage = start/100 + 2
	}
	h.Issues = h.Issues[start:min(h.Total, start+100)]
	return h, nil
}
