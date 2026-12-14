// Scribli - Refactor your thinking
// SPDX-License-Identifier: AGPL-3.0-or-later

package model

import (
	"errors"
	"fmt"
	"slices"
	"sync"
	"time"

	"github.com/icha-senpai/note/inkwell/av"
	"github.com/icha-senpai/note/third_party/forks/lute/ast"
)

func init() {
	av.ValidateFormulas = func(db *av.AttributeView) error {
		_, err := compileDatabaseFormulas(db)
		return err
	}
}

func databaseFormulaKind(t av.KeyType) string {
	switch t {
	case av.KeyTypeNumber:
		return "number"
	case av.KeyTypeCheckbox:
		return "boolean"
	case av.KeyTypeText, av.KeyTypeBlock, av.KeyTypeEmail, av.KeyTypePhone, av.KeyTypeURL:
		return "text"
	case av.KeyTypeDate:
		return "date"
	case av.KeyTypeRelation:
		return "relation"
	}
	return ""
}

type databaseFormula struct {
	column     *av.KeyValues
	expression *knowledgeFormula
	refs       []string
}

func formulaReferences(term *knowledgeFormula) []string {
	var refs []string
	var visit func(*knowledgeFormula)
	visit = func(t *knowledgeFormula) {
		if t.ref != "" && !slices.Contains(refs, t.ref) {
			refs = append(refs, t.ref)
		}
		for _, arg := range t.args {
			visit(arg)
		}
	}
	visit(term)
	return refs
}

func compileDatabaseFormulas(db *av.AttributeView) ([]databaseFormula, error) {
	fields := map[string]KnowledgeField{}
	for _, c := range db.KeyValues {
		if c == nil || c.Key == nil {
			return nil, errors.New("invalid database field")
		}
		if kind := databaseFormulaKind(c.Key.Type); kind != "" {
			if _, exists := fields[c.Key.ID]; exists {
				return nil, errors.New("duplicate field identity")
			}
			fields[c.Key.ID] = KnowledgeField{ID: c.Key.ID, Type: kind}
		}
	}
	byID := map[string]databaseFormula{}
	for _, c := range db.KeyValues {
		k := c.Key
		if k.Formula == "" {
			continue
		}
		if k.Type != av.KeyTypeNumber && k.Type != av.KeyTypeCheckbox && k.Type != av.KeyTypeText || k.Validation != nil {
			return nil, errors.New("formula results must be number, text or checkbox fields without stored validation")
		}
		for _, v := range c.Values {
			if v == nil || !v.IsRenderAutoFill {
				return nil, fmt.Errorf("computed field %s is read-only", k.ID)
			}
		}
		f, err := compileKnowledgeFormula(k.Formula, fields)
		if err != nil {
			return nil, fmt.Errorf("formula %s: %w", k.ID, err)
		}
		if f.kind != fields[k.ID].Type {
			return nil, fmt.Errorf("formula returns %s, expected %s", f.kind, fields[k.ID].Type)
		}
		byID[k.ID] = databaseFormula{c, f, formulaReferences(f)}
	}
	var ordered []databaseFormula
	state := map[string]int{}
	var visit func(string, int) error
	visit = func(id string, depth int) error {
		f, ok := byID[id]
		if !ok || state[id] == 2 {
			return nil
		}
		if state[id] == 1 {
			return errors.New("circular formula reference")
		}
		if depth > 64 {
			return errors.New("formula dependency chain too long")
		}
		state[id] = 1
		for _, ref := range f.refs {
			if err := visit(ref, depth+1); err != nil {
				return err
			}
		}
		state[id] = 2
		ordered = append(ordered, f)
		return nil
	}
	for _, col := range db.KeyValues {
		if err := visit(col.Key.ID, 0); err != nil {
			return nil, err
		}
	}
	return ordered, nil
}

func (f databaseFormula) evaluate(row *KnowledgeObject) (any, error) {
	read := func(id string) (any, error) {
		if message := row.Errors[id]; message != "" {
			return nil, errors.New(message)
		}
		return row.Properties[id], nil
	}
	value, err := f.expression.evaluate(row, read)
	if err != nil {
		return nil, err
	}
	if value != nil && !validKnowledgeValue(f.expression.kind, value) {
		return nil, errors.New("formula result out of range")
	}
	return value, nil
}

type formulaResult struct {
	value   any
	message string
}

// Keep only the last public revision. Input indexes point into the freshly
// decoded columns, never into a previous render's mutable cell objects.
type formulaSnapshot struct {
	revision    string
	positions   map[string]map[string]int
	results     map[string]map[string]formulaResult
	dirty       map[string]map[string]bool
	size        int
	evaluations int
}

var formulaCache struct {
	sync.Mutex
	current *formulaSnapshot
}

func advanceFormulaRevision(before, after string, changes []DatabaseDelta) {
	if before == "" || after == "" || before == after {
		return
	}
	formulaCache.Lock()
	defer formulaCache.Unlock()
	s := formulaCache.current
	if s == nil || s.revision != before {
		return
	}
	for _, change := range changes {
		if _, used := s.positions[change.KeyID]; !used {
			continue
		}
		if s.dirty[change.ItemID] == nil {
			s.dirty[change.ItemID] = map[string]bool{}
		}
		s.dirty[change.ItemID][change.KeyID] = true
		if change.Before == nil || change.After == nil {
			s.positions[change.KeyID] = nil
		}
	}
	s.revision = after
}

type FormulaSample struct {
	ItemID string `json:"itemID"`
	Value  any    `json:"value"`
	Error  string `json:"error,omitempty"`
}

func projectDatabaseFormulas(db *av.AttributeView, preview string) ([]FormulaSample, error) {
	return projectFormulaRows(db, preview, nil)
}

type formulaInspection struct {
	item, field string
	steps       []CalculationStep
}

func projectFormulaRows(db *av.AttributeView, preview string, inspect *formulaInspection) ([]FormulaSample, error) {
	if !slices.ContainsFunc(db.KeyValues, func(c *av.KeyValues) bool { return c != nil && c.Key != nil && c.Key.Formula != "" }) {
		return nil, nil
	}
	ordered, err := compileDatabaseFormulas(db)
	if err != nil {
		return nil, err
	}
	primary := db.GetBlockKeyValues()
	if primary == nil {
		return nil, errors.New("missing database records")
	}
	revision := db.FormulaRevision()
	if preview != "" || inspect != nil {
		revision = ""
	}
	var snapshot *formulaSnapshot
	if revision != "" {
		formulaCache.Lock()
		defer formulaCache.Unlock()
		if formulaCache.current != nil && formulaCache.current.revision == revision {
			snapshot = formulaCache.current
		}
		formulaCache.current = nil
	}
	if snapshot == nil {
		snapshot = &formulaSnapshot{revision: revision, positions: map[string]map[string]int{}, results: map[string]map[string]formulaResult{}, dirty: map[string]map[string]bool{}}
	}
	snapshot.evaluations = 0
	inputs := map[string][]*av.Value{}
	for _, f := range ordered {
		f.column.Values = nil
		for _, id := range f.refs {
			inputs[id] = nil
		}
	}
	for _, c := range db.KeyValues {
		if _, ok := inputs[c.Key.ID]; !ok || c.Key.Formula != "" {
			continue
		}
		inputs[c.Key.ID] = c.Values
		if snapshot.positions[c.Key.ID] != nil {
			continue
		}
		index := map[string]int{}
		for pos, v := range c.Values {
			if v == nil || v.IsRenderAutoFill {
				continue
			}
			if v.Type != c.Key.Type || index[v.BlockID] != 0 {
				return nil, errors.New("ambiguous formula input")
			}
			index[v.BlockID] = pos + 1
		}
		snapshot.positions[c.Key.ID] = index
	}
	var samples []FormulaSample
	for _, item := range primary.Values {
		if item == nil {
			return nil, errors.New("missing database row")
		}
		if inspect != nil {
			if item.BlockID != inspect.item {
				continue
			}
			if inspect.steps != nil {
				return nil, errors.New("ambiguous database record")
			}
		}
		row := KnowledgeObject{ID: item.BlockID, Properties: map[string]any{}, Errors: map[string]string{}}
		previous := snapshot.results[row.ID]
		dirty := snapshot.dirty[row.ID]
		if previous == nil {
			previous = map[string]formulaResult{}
			snapshot.results[row.ID] = previous
		}
		load := func(id string) error {
			pos := snapshot.positions[id][row.ID]
			if pos == 0 {
				return nil
			}
			if pos > len(inputs[id]) {
				return errors.New("formula input index changed")
			}
			v := inputs[id][pos-1]
			if v == nil || v.BlockID != row.ID {
				return errors.New("formula input identity changed")
			}
			if _, loaded := row.Properties[id]; loaded {
				return nil
			}
			switch v.Type {
			case av.KeyTypeBlock:
				if v.Block != nil {
					row.Properties[id] = v.Block.Content
				}
			case av.KeyTypeDate:
				if v.Date != nil && v.Date.IsNotEmpty {
					row.Properties[id] = time.UnixMilli(v.Date.Content).Format("2006-01-02")
				}
			case av.KeyTypeRelation:
				if v.Relation != nil {
					row.Properties[id] = nil
					for _, target := range v.Relation.BlockIDs {
						row.Links = append(row.Links, KnowledgeLink{From: row.ID, Field: id, To: target})
					}
				}
			default:
				row.Properties[id] = batchValue(v)
			}
			return nil
		}
		for _, f := range ordered {
			k := f.column.Key
			result, ok := previous[k.ID]
			if !ok || slices.ContainsFunc(f.refs, func(id string) bool { return dirty[id] }) {
				for _, id := range f.refs {
					if err := load(id); err != nil {
						return nil, err
					}
				}
				snapshot.evaluations++
				next, evalErr := f.evaluate(&row)
				updated := formulaResult{value: next}
				if evalErr != nil {
					updated.message = evalErr.Error()
				}
				if ok && updated != result {
					if dirty == nil {
						dirty = map[string]bool{}
					}
					dirty[k.ID] = true
				}
				if old, ok := result.value.(string); ok {
					snapshot.size -= len(old)
				}
				if text, ok := next.(string); ok {
					snapshot.size += len(text)
				}
				result = updated
				previous[k.ID] = updated
			}
			value := result.value
			if result.message != "" {
				row.Errors[k.ID] = result.message
			}
			row.Properties[k.ID] = value
			if inspect != nil {
				continue
			}
			if preview == k.ID && len(samples) < 20 {
				samples = append(samples, FormulaSample{row.ID, value, row.Errors[k.ID]})
			}
			cell := &av.Value{ID: ast.NewNodeID(), BlockID: row.ID, KeyID: k.ID, Type: k.Type, Computed: true, IsRenderAutoFill: true, FormulaError: row.Errors[k.ID], FormulaEmpty: value == nil}
			switch x := value.(type) {
			case float64:
				cell.Number = av.NewFormattedValueNumber(x, k.NumberFormat)
			case bool:
				cell.Checkbox = &av.ValueCheckbox{Checked: x}
			case string:
				cell.Text = &av.ValueText{Content: x}
			}
			f.column.Values = append(f.column.Values, cell)
		}
		if inspect != nil {
			// Use the exact typed inputs and errors from this uncached row,
			// including local dates and stored outgoing relation IDs.
			state := knowledgeState{fields: map[string]KnowledgeField{}, formulas: map[string]*knowledgeFormula{}}
			row.Origins = map[string]string{}
			for _, col := range db.KeyValues {
				k := col.Key
				state.fields[k.ID] = KnowledgeField{ID: k.ID, Name: k.Name, Formula: k.Formula}
				if row.Properties[k.ID] != nil {
					row.Origins[k.ID] = item.BlockID
				}
			}
			for _, f := range ordered {
				key := f.column.Key.ID
				state.formulas[key] = f.expression
				row.Origins[key] = "formula"
			}
			if state.formulas[inspect.field] == nil {
				return nil, errors.New("select a computed database field in this version")
			}
			inspect.steps, err = state.calculationSteps(inspect.field, row)
			if err != nil {
				return nil, err
			}
		}
	}
	if revision != "" && len(primary.Values)*(len(ordered)+len(inputs)) <= 250000 && snapshot.size <= 8<<20 {
		clear(snapshot.dirty)
		formulaCache.current = snapshot
	}
	return samples, nil
}
