package model

import (
	"errors"
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"math"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

// Parse expressions, never execute Go. Only explicitly typed operations
// below can read an object's already-resolved fields.
type knowledgeFormula struct {
	kind    string
	ref     string
	op      string
	literal any
	args    []*knowledgeFormula
}

func compileKnowledgeFormula(source string, fields map[string]KnowledgeField) (*knowledgeFormula, error) {
	if len(source) > 2048 {
		return nil, errors.New("formula exceeds 2048 bytes")
	}
	expr, err := parser.ParseExpr(source)
	if err != nil {
		return nil, errors.New("invalid formula syntax")
	}
	return compileTerm(expr, fields, 0)
}

func compileTerm(expr ast.Expr, fields map[string]KnowledgeField, depth int) (*knowledgeFormula, error) {
	if depth > 32 {
		return nil, errors.New("formula is nested too deeply")
	}
	f := &knowledgeFormula{}
	var args []ast.Expr
	switch n := expr.(type) {
	case *ast.ParenExpr:
		return compileTerm(n.X, fields, depth+1)
	case *ast.BasicLit:
		switch n.Kind {
		case token.STRING:
			text, err := strconv.Unquote(n.Value)
			if err != nil || !utf8.ValidString(text) {
				return nil, errors.New("invalid text literal")
			}
			f.kind, f.literal = "text", text
		case token.INT, token.FLOAT:
			num, err := strconv.ParseFloat(n.Value, 64)
			if err != nil || !validKnowledgeValue("number", num) {
				return nil, errors.New("invalid number")
			}
			f.kind, f.literal = "number", num
		default:
			return nil, errors.New("unsupported literal")
		}
		return f, nil
	case *ast.Ident:
		if n.Name != "true" && n.Name != "false" {
			return nil, errors.New("use field(\"ID\") to reference a property")
		}
		f.kind, f.literal = "boolean", n.Name == "true"
		return f, nil
	case *ast.UnaryExpr:
		f.op, args = n.Op.String(), []ast.Expr{n.X}
	case *ast.BinaryExpr:
		f.op, args = n.Op.String(), []ast.Expr{n.X, n.Y}
	case *ast.CallExpr:
		name, ok := n.Fun.(*ast.Ident)
		if !ok || n.Ellipsis.IsValid() {
			return nil, errors.New("unsupported function")
		}
		f.op, args = name.Name, n.Args
	default:
		return nil, errors.New("unsupported formula expression")
	}
	for _, arg := range args {
		a, err := compileTerm(arg, fields, depth+1)
		if err != nil {
			return nil, err
		}
		f.args = append(f.args, a)
	}
	a := f.args
	switch len(a) {
	case 1:
		switch f.op {
		case "field", "count":
			id, ok := a[0].literal.(string)
			field, found := fields[id]
			if !ok || !found || (field.Type == "relation") != (f.op == "count") {
				return nil, errors.New("unknown or incompatible field reference")
			}
			f.ref, f.kind = id, field.Type
			if f.op == "count" {
				f.kind = "number"
			}
		case "present":
			f.kind = "boolean"
		case "-", "abs", "round":
			if a[0].kind == "number" {
				f.kind = "number"
			}
		case "!":
			if a[0].kind == "boolean" {
				f.kind = "boolean"
			}
		case "length":
			if a[0].kind == "text" {
				f.kind = "number"
			}
		}
	case 2:
		if a[0].kind == a[1].kind {
			k := a[0].kind
			switch f.op {
			case "coalesce":
				f.kind = k
			case "==", "!=":
				f.kind = "boolean"
			case ">", "<", ">=", "<=":
				if k != "boolean" {
					f.kind = "boolean"
				}
			case "&&", "||":
				if k == "boolean" {
					f.kind = k
				}
			case "+":
				if k == "text" || k == "number" {
					f.kind = k
				}
			case "-", "*", "/", "min", "max":
				if k == "number" {
					f.kind = k
				}
			case "days":
				if k == "date" {
					f.kind = "number"
				}
			case "contains":
				if k == "text" {
					f.kind = "boolean"
				}
			}
		}
	case 3:
		if f.op == "choose" && a[0].kind == "boolean" && a[1].kind == a[2].kind {
			f.kind = a[1].kind
		}
	}
	if f.kind == "" {
		return nil, fmt.Errorf("unsupported operation or incompatible arguments: %s", f.op)
	}
	return f, nil
}

func (s *knowledgeState) installFormula(field KnowledgeField) error {
	f, err := compileKnowledgeFormula(field.Formula, s.fields)
	if err != nil {
		return err
	}
	if f.kind != field.Type {
		return fmt.Errorf("formula returns %s, expected %s", f.kind, field.Type)
	}
	s.formulas[field.ID] = f
	visiting, done := map[string]bool{}, map[string]bool{}
	var walk func(*knowledgeFormula, int) error
	walk = func(term *knowledgeFormula, depth int) error {
		if depth > 64 {
			return errors.New("formula dependency chain too long")
		}
		if next := s.formulas[term.ref]; next != nil {
			if visiting[term.ref] {
				return errors.New("circular formula reference")
			}
			if done[term.ref] {
				return nil
			}
			visiting[term.ref] = true
			if err := walk(next, depth+1); err != nil {
				return err
			}
			delete(visiting, term.ref)
			done[term.ref] = true
		}
		for _, arg := range term.args {
			if err := walk(arg, depth); err != nil {
				return err
			}
		}
		return nil
	}
	return walk(f, 0)
}

func (s *knowledgeState) calculate(o *KnowledgeObject) {
	if len(s.formulas) == 0 {
		return
	}
	o.Errors = map[string]string{}
	var read func(string) (any, error)
	read = func(id string) (any, error) {
		if msg := o.Errors[id]; msg != "" {
			return nil, errors.New(msg)
		}
		if v, ok := o.Properties[id]; ok {
			return v, nil
		}
		f := s.formulas[id]
		if f == nil {
			return nil, nil
		}
		value, err := f.evaluate(o, read)
		if err == nil && value != nil && !validKnowledgeValue(f.kind, value) {
			err = errors.New("formula result out of range")
		}
		if err != nil {
			o.Errors[id] = err.Error()
			return nil, err
		}
		o.Properties[id] = value
		o.Origins[id] = "formula"
		return value, nil
	}
	for id := range s.formulas {
		_, _ = read(id)
	}
	for id := range s.formulas {
		if o.Properties[id] == nil {
			delete(o.Properties, id)
			delete(o.Origins, id)
		}
	}
}

func (f *knowledgeFormula) evaluate(o *KnowledgeObject, read func(string) (any, error)) (any, error) {
	return f.evaluateObserved(o, read, nil)
}

func (f *knowledgeFormula) evaluateObserved(o *KnowledgeObject, read func(string) (any, error), counted func(string, int)) (any, error) {
	if f.literal != nil {
		return f.literal, nil
	}
	if f.op == "field" {
		return read(f.ref)
	}
	if f.op == "count" {
		count := 0
		for _, link := range o.Links {
			if link.From == o.ID && link.Field == f.ref {
				count++
			}
		}
		if counted != nil {
			counted(f.ref, count)
		}
		return float64(count), nil
	}
	a, err := f.args[0].evaluateObserved(o, read, counted)
	if err != nil {
		return nil, err
	}
	if f.op == "present" {
		return a != nil, nil
	}
	if f.op == "coalesce" {
		if a != nil {
			return a, nil
		}
		return f.args[1].evaluateObserved(o, read, counted)
	}
	if a == nil {
		return nil, nil
	}
	if f.op == "choose" {
		idx := 2
		if a.(bool) {
			idx = 1
		}
		return f.args[idx].evaluateObserved(o, read, counted)
	}
	if f.op == "&&" && a == false || f.op == "||" && a == true {
		return a, nil
	}
	if len(f.args) == 1 {
		switch f.op {
		case "!":
			return !a.(bool), nil
		case "-":
			return -a.(float64), nil
		case "length":
			return float64(utf8.RuneCountInString(a.(string))), nil
		case "abs":
			return math.Abs(a.(float64)), nil
		case "round":
			return math.Round(a.(float64)), nil
		}
	}
	b, err := f.args[1].evaluateObserved(o, read, counted)
	if err != nil || b == nil {
		return nil, err
	}
	switch f.op {
	case "==":
		return a == b, nil
	case "!=":
		return a != b, nil
	case "&&", "||":
		return b, nil
	}
	var less bool
	switch x := a.(type) {
	case float64:
		y := b.(float64)
		less = x < y
		switch f.op {
		case "+":
			return x + y, nil
		case "-":
			return x - y, nil
		case "*":
			return x * y, nil
		case "/":
			if y == 0 {
				return nil, errors.New("division by zero")
			}
			return x / y, nil
		case "min":
			return min(x, y), nil
		case "max":
			return max(x, y), nil
		}
	case string:
		y := b.(string)
		less = x < y
		switch f.op {
		case "contains":
			return strings.Contains(x, y), nil
		case "+":
			if len(x)+len(y) > 65536 {
				return nil, errors.New("text result too long")
			}
			return x + y, nil
		case "days":
			start, _ := time.Parse("2006-01-02", x)
			end, _ := time.Parse("2006-01-02", y)
			return float64(end.Unix()-start.Unix()) / 86400, nil
		}
	}
	switch f.op {
	case "<":
		return less, nil
	case "<=":
		return less || a == b, nil
	case ">":
		return !less && a != b, nil
	case ">=":
		return !less, nil
	}
	return nil, errors.New("invalid operation")
}
