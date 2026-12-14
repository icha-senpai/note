// Scribli - Refactor your thinking
// SPDX-License-Identifier: AGPL-3.0-or-later

package model

import (
	"slices"
	"strings"

	"github.com/icha-senpai/note/inkwell/av"
	"github.com/icha-senpai/note/third_party/forks/lute/ast"
)

type DatabaseLink struct {
	KnowledgeLink
	BackField string `json:"backField,omitempty"`
	FromTitle string `json:"fromTitle"`
	ToTitle   string `json:"toTitle"`
	FieldName string `json:"fieldName"`
	BackName  string `json:"backName,omitempty"`
}

func (l DatabaseLink) object() KnowledgeObject {
	return KnowledgeObject{ID: l.ID, Kind: "relationship", NativeID: l.Field, Relationship: &l.KnowledgeLink, Title: l.FieldName + ": " + l.FromTitle + " -> " + l.ToTitle}
}

// Only expose links whose two records were discovered inside this notebook.
// A reciprocal pair has one identity independent of scan order or titles.
func nativeDatabaseLinks(box string) ([]DatabaseLink, error) {
	return inspectDatabaseLinks(box, nil)
}

func inspectDatabaseLinks(box string, inspect func(*av.AttributeView, []byte)) ([]DatabaseLink, error) {
	type side struct{ from, field, to, back string }
	type detail struct{ name, token string }
	edges := map[side]detail{}
	titles := map[string]string{}
	_, err := scanKnowledgeResources(box, "database", "", func(db *av.AttributeView, raw []byte) {
		if inspect != nil {
			inspect(db, raw)
		}
		prefix := "record:" + db.ID + ":"
		for _, col := range db.KeyValues {
			key := col.Key
			if key.Type == av.KeyTypeBlock {
				for _, v := range col.Values {
					if v == nil || !ast.IsNodeIDPattern(v.BlockID) {
						continue
					}
					title := v.BlockID
					if v.Block != nil && v.Block.Content != "" {
						title = v.Block.Content
					}
					titles[prefix+v.BlockID] = title
				}
			}
			if key.Type != av.KeyTypeRelation || key.Relation == nil || !ast.IsNodeIDPattern(key.ID) {
				continue
			}
			back := ""
			if key.Relation.IsTwoWay {
				back = key.Relation.BackKeyID
				if !ast.IsNodeIDPattern(back) {
					continue
				}
			}
			for _, v := range col.Values {
				if v == nil || v.Relation == nil {
					continue
				}
				for _, target := range v.Relation.BlockIDs {
					k := side{prefix + v.BlockID, key.ID, "record:" + key.Relation.AvID + ":" + target, back}
					edges[k] = detail{key.Name, v.Relation.EdgeIDs[target]}
				}
			}
		}
	})
	if err != nil {
		return nil, err
	}
	var links []DatabaseLink
	for edge, info := range edges {
		if titles[edge.from] == "" || titles[edge.to] == "" {
			continue
		}
		var reverse detail
		if edge.back != "" {
			if edge.from+edge.field > edge.to+edge.back {
				continue
			}
			var ok bool
			reverse, ok = edges[side{edge.to, edge.back, edge.from, edge.field}]
			if !ok {
				continue
			}
		}
		id := knowledgeRelationshipID(strings.Join([]string{"native", edge.from, edge.field, edge.to, edge.back, info.token, reverse.token}, "/"))
		links = append(links, DatabaseLink{KnowledgeLink{id, edge.field, edge.from, edge.to}, edge.back, titles[edge.from], titles[edge.to], info.name, reverse.name})
	}
	slices.SortFunc(links, func(a, b DatabaseLink) int { return strings.Compare(a.ID, b.ID) })
	return links, nil
}
