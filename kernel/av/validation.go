// Scribli - Refactor your thinking
// SPDX-License-Identifier: AGPL-3.0-or-later

package av

import (
	"fmt"
	"math"
	"strings"
	"unicode/utf8"
)

type FieldValidation struct {
	MaxLinks  int      `json:"maxLinks,omitempty"`
	Hierarchy bool     `json:"hierarchy,omitempty"`
	Unique    bool     `json:"unique,omitempty"`
	Integer   bool     `json:"integer,omitempty"`
	Minimum   *float64 `json:"minimum,omitempty"`
	Maximum   *float64 `json:"maximum,omitempty"`
	MaxLength int      `json:"maxLength,omitempty"`
}

var ValidateFormulas func(*AttributeView) error

func (db *AttributeView) ValidateFields() error {
	for _, col := range db.KeyValues {
		if col != nil && col.Key != nil && col.Key.Formula != "" {
			if ValidateFormulas == nil {
				return fmt.Errorf("formula validation unavailable")
			}
			if err := ValidateFormulas(db); err != nil {
				return err
			}
			break
		}
	}
	for _, column := range db.KeyValues {
		if column == nil || column.Key == nil || column.Key.Validation == nil {
			continue
		}
		key := column.Key
		r := key.Validation
		if key.Type == KeyTypeRelation {
			if _, err := db.RelationHierarchy(column); err != nil {
				return err
			}
			continue
		}
		if r.Hierarchy || r.MaxLinks != 0 {
			return fmt.Errorf("field %s: relation rules require a relation field", key.ID)
		}
		switch key.Type {
		case KeyTypeNumber:
			if r.MaxLength != 0 || r.Minimum != nil && r.Maximum != nil && *r.Minimum > *r.Maximum {
				return fmt.Errorf("field %s: invalid numeric limits", key.ID)
			}
		case KeyTypeText, KeyTypeURL, KeyTypePhone, KeyTypeEmail:
			if r.Minimum != nil || r.Maximum != nil || r.Integer || r.MaxLength < 0 || r.MaxLength > 65536 {
				return fmt.Errorf("field %s: invalid text limits", key.ID)
			}
		default:
			return fmt.Errorf("field %s: validation is not supported for %s", key.ID, key.Type)
		}
		seen := map[any]string{}
		for _, v := range column.Values {
			if v == nil || v.IsRenderAutoFill {
				continue
			}
			if v.Type != key.Type || v.KeyID != "" && v.KeyID != key.ID {
				return fmt.Errorf("invalid cell identity in field %s", key.ID)
			}
			var token any
			if key.Type == KeyTypeNumber {
				if v.Number == nil || !v.Number.IsNotEmpty {
					continue
				}
				n := v.Number.Content
				if r.Integer && math.Trunc(n) != n {
					return fmt.Errorf("field %s, item %s: expected a whole number", key.ID, v.BlockID)
				}
				if r.Minimum != nil && n < *r.Minimum {
					return fmt.Errorf("field %s, item %s: minimum is %g", key.ID, v.BlockID, *r.Minimum)
				}
				if r.Maximum != nil && n > *r.Maximum {
					return fmt.Errorf("field %s, item %s: maximum is %g", key.ID, v.BlockID, *r.Maximum)
				}
				token = n
			} else {
				var text string
				switch key.Type {
				case KeyTypeText:
					if v.Text != nil {
						text = v.Text.Content
					}
				case KeyTypeURL:
					if v.URL != nil {
						text = v.URL.Content
					}
				case KeyTypePhone:
					if v.Phone != nil {
						text = v.Phone.Content
					}
				case KeyTypeEmail:
					if v.Email != nil {
						text = v.Email.Content
					}
				}
				if r.MaxLength > 0 && utf8.RuneCountInString(text) > r.MaxLength {
					return fmt.Errorf("field %s, item %s: maximum length is %d", key.ID, v.BlockID, r.MaxLength)
				}
				text = strings.TrimSpace(text)
				if text == "" {
					continue
				}
				token = text
			}
			if r.Unique {
				if prev, ok := seen[token]; ok {
					return fmt.Errorf("field %s: duplicate values in items %s and %s", key.ID, prev, v.BlockID)
				}
				seen[token] = v.BlockID
			}
		}
	}
	return nil
}

type HierarchyItem struct {
	ItemID   string `json:"itemID"`
	ParentID string `json:"parentID,omitempty"`
	Depth    int    `json:"depth"`
}

// Build a stable preorder without recursion so deep imported trees are safe.
func (db *AttributeView) RelationHierarchy(column *KeyValues) ([]HierarchyItem, error) {
	key := column.Key
	r := key.Validation
	if key.Relation == nil || key.Relation.AvID == "" || r.Minimum != nil || r.Maximum != nil || r.MaxLength != 0 || r.Integer || r.Unique || r.MaxLinks < 0 {
		return nil, fmt.Errorf("field %s: invalid relation rules", key.ID)
	}
	if r.Hierarchy && (key.Relation.AvID != db.ID || r.MaxLinks > 1) {
		return nil, fmt.Errorf("field %s: hierarchy requires a self-relation with at most one parent", key.ID)
	}
	parents := map[string]string{}
	for _, cell := range column.Values {
		if cell == nil || cell.IsRenderAutoFill {
			continue
		}
		if cell.Type != KeyTypeRelation || cell.KeyID != "" && cell.KeyID != key.ID {
			return nil, fmt.Errorf("field %s: invalid relation identity", key.ID)
		}
		if cell.Relation == nil {
			continue
		}
		ids := cell.Relation.BlockIDs
		if r.MaxLinks > 0 && len(ids) > r.MaxLinks || r.Hierarchy && len(ids) > 1 {
			return nil, fmt.Errorf("field %s, item %s: too many links", key.ID, cell.BlockID)
		}
		if r.Hierarchy && len(ids) == 1 {
			if ids[0] == "" || parents[cell.BlockID] != "" {
				return nil, fmt.Errorf("field %s: ambiguous parent for %s", key.ID, cell.BlockID)
			}
			parents[cell.BlockID] = ids[0]
		}
	}
	if !r.Hierarchy {
		return nil, nil
	}
	items := db.GetBlockKeyValues()
	if items == nil {
		return nil, fmt.Errorf("field %s: missing records", key.ID)
	}
	children := map[string][]string{}
	seen := map[string]bool{}
	for _, item := range items.Values {
		if item == nil || item.BlockID == "" || seen[item.BlockID] {
			return nil, fmt.Errorf("field %s: ambiguous record", key.ID)
		}
		id := item.BlockID
		seen[id] = true
		children[parents[id]] = append(children[parents[id]], id)
	}
	for id, parent := range parents {
		if !seen[id] || !seen[parent] {
			return nil, fmt.Errorf("field %s: missing record in link %s to %s", key.ID, id, parent)
		}
	}
	stack := []HierarchyItem{}
	push := func(parent string, depth int) {
		ids := children[parent]
		for i := len(ids) - 1; i >= 0; i-- {
			stack = append(stack, HierarchyItem{ItemID: ids[i], ParentID: parent, Depth: depth})
		}
	}
	push("", 0)
	result := make([]HierarchyItem, 0, len(seen))
	for len(stack) > 0 {
		item := stack[len(stack)-1]
		stack = stack[:len(stack)-1]
		result = append(result, item)
		push(item.ItemID, item.Depth+1)
	}
	if len(result) != len(seen) {
		return nil, fmt.Errorf("field %s: hierarchy cycle", key.ID)
	}
	return result, nil
}
