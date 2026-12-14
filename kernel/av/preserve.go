// Scribli - Refactor your thinking
// SPDX-License-Identifier: AGPL-3.0-or-later

package av

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"reflect"
	"strings"
	"sync"
)

var ErrDatabaseChanged = errors.New("database changed; reload before saving")
var saveStripes [64]sync.Mutex

func DecodeDatabaseForInspection(raw []byte, id string) (*AttributeView, error) {
	var db AttributeView
	if err := json.Unmarshal(raw, &db); err != nil {
		return nil, err
	}
	if db.ID != id {
		return nil, ErrInvalidAttributeViewID
	}
	if err := CheckSpec(&db); err != nil {
		return nil, err
	}
	db.MakeProjection()
	return &db, nil
}

type databaseOrigin struct {
	id, box    string
	hash       [sha256.Size]byte
	extensions bool
}

// Only the compatibility path needs generic JSON trees. Keep JSON numbers
// intact, including future numeric IDs outside the exact float64 range.
func preserveDatabaseFields(before, after []byte, compact bool) ([]byte, error) {
	decode := func(data []byte) (map[string]any, error) {
		var object map[string]any
		decoder := json.NewDecoder(bytes.NewReader(data))
		decoder.UseNumber()
		if err := decoder.Decode(&object); err != nil {
			return nil, err
		}
		if object == nil {
			return nil, errors.New("empty database object")
		}
		return object, nil
	}
	old, err := decode(before)
	if err != nil {
		return nil, err
	}
	current, err := decode(after)
	if err != nil {
		return nil, err
	}
	if old["id"] != current["id"] {
		return nil, ErrDatabaseChanged
	}
	if spec, ok := old["spec"].(json.Number); ok {
		n, parseErr := spec.Int64()
		if parseErr != nil || n > CurrentSpec {
			return nil, ErrSpecTooNew
		}
	}
	if err = carryExtensions(old, current, reflect.TypeOf(AttributeView{})); err != nil {
		return nil, err
	}
	if compact {
		return json.Marshal(current)
	}
	return json.MarshalIndent(current, "", "\t")
}

// Keep unrecognized properties attached to their rule IDs, columns or
// nested conditions when a saved view is edited.
func MergeViewRules[T ConditionalColorRule | ViewFilter | ViewSort](before any, rules []*T) (any, error) {
	data, err := json.Marshal(rules)
	if err != nil {
		return nil, err
	}
	var next any
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.UseNumber()
	if err = decoder.Decode(&next); err != nil {
		return nil, err
	}
	return next, carryExtensions(before, next, reflect.TypeOf(rules))
}

var databaseFields sync.Map

func jsonFields(t reflect.Type) map[string]reflect.Type {
	if cached, ok := databaseFields.Load(t); ok {
		return cached.(map[string]reflect.Type)
	}
	fields := map[string]reflect.Type{}
	for i := 0; i < t.NumField(); i++ {
		f := t.Field(i)
		if !f.IsExported() {
			continue
		}
		name, _, _ := strings.Cut(f.Tag.Get("json"), ",")
		if name == "-" {
			continue
		}
		if name == "" && f.Anonymous {
			for k, v := range jsonFields(indirectType(f.Type)) {
				fields[k] = v
			}
			continue
		}
		if name == "" {
			name = f.Name
		}
		fields[name] = f.Type
	}
	databaseFields.Store(t, fields)
	return fields
}

func indirectType(t reflect.Type) reflect.Type {
	for t.Kind() == reflect.Pointer {
		t = t.Elem()
	}
	return t
}

func databaseElementKey(value any, t reflect.Type) string {
	m, _ := value.(map[string]any)
	if t == reflect.TypeOf(KeyValues{}) {
		m, _ = m["key"].(map[string]any)
		t = reflect.TypeOf(Key{})
	}
	fields := jsonFields(t)
	if t == reflect.TypeOf(Value{}) {
		// Replacing a cell can issue a new value ID; the enclosing key
		// and row membership still identify the same cell.
		if row, ok := m["blockID"].(string); ok && row != "" {
			return "row:" + row
		}
	}
	for _, key := range []string{"id", "blockID", "column", "name", "content", "keyID"} {
		if fields[key] == nil {
			continue
		}
		if id, ok := m[key].(string); ok && id != "" {
			return key + ":" + id
		}
	}
	return ""
}

// Multiple filters can share a column and anonymous nested groups have no
// ID. Match their known structure rather than transferring metadata by order.
func matchDatabaseEntry(candidates []any, entry any, t reflect.Type) (int, error) {
	if len(candidates) == 1 {
		return 0, nil
	}
	var ambiguous bool
	for i, candidate := range candidates {
		before, _ := candidate.(map[string]any)
		after, _ := entry.(map[string]any)
		match := true
		fields := jsonFields(t)
		for key, val := range before {
			if fields[key] == nil {
				ambiguous = true
				continue
			}
			if !reflect.DeepEqual(val, after[key]) {
				match = false
			}
		}
		if match {
			return i, nil
		}
	}
	if ambiguous {
		return -1, errors.New("cannot safely match database extension data after edit")
	}
	return 0, nil
}

func carryExtensions(before, after any, t reflect.Type) error {
	t = indirectType(t)
	switch t.Kind() {
	case reflect.Struct:
		old, _ := before.(map[string]any)
		current, _ := after.(map[string]any)
		if current == nil {
			return nil
		}
		fields := jsonFields(t)
		for name, value := range old {
			field, known := fields[name]
			if !known {
				current[name] = value
				continue
			}
			if next, exists := current[name]; exists {
				if err := carryExtensions(value, next, field); err != nil {
					return err
				}
			}
		}
	case reflect.Slice:
		elem := indirectType(t.Elem())
		if elem.Kind() != reflect.Struct {
			return nil
		}
		old, _ := before.([]any)
		current, _ := after.([]any)
		if len(old) == 0 || len(current) == 0 {
			return nil
		}
		index := make(map[string][]any, len(old))
		for _, entry := range old {
			id := databaseElementKey(entry, elem)
			index[id] = append(index[id], entry)
		}
		for _, entry := range current {
			id := databaseElementKey(entry, elem)
			matches := index[id]
			if len(matches) == 0 {
				continue
			}
			i, err := matchDatabaseEntry(matches, entry, elem)
			if err != nil {
				return err
			}
			match := matches[i]
			index[id] = append(matches[:i], matches[i+1:]...)
			if err := carryExtensions(match, entry, elem); err != nil {
				return err
			}
		}
	}
	return nil
}
