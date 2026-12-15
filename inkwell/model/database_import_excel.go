// Scribli contributors. SPDX-License-Identifier: AGPL-3.0-or-later

package model

import (
	"archive/zip"
	"bytes"
	"encoding/base64"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"math"
	"path"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/icha-senpai/note/inkwell/av"
)

type workbookCell struct {
	Ref     string `xml:"r,attr"`
	Type    string `xml:"t,attr"`
	Style   int    `xml:"s,attr"`
	Value   string `xml:"v"`
	Formula *struct {
		Type  string `xml:"t,attr"`
		Group string `xml:"si,attr"`
		Body  string `xml:",chardata"`
	} `xml:"f"`
	Text string   `xml:"is>t"`
	Runs []string `xml:"is>r>t"`
}

type sheetFormula struct {
	row         int
	ref, source string
}
type importFormula struct {
	Column     int    `json:"column"`
	Expression string `json:"expression"`
}

type workbookStyle struct {
	number      av.NumberFormat
	date, clock bool
	padding     int
}

var sheetDatePattern = regexp.MustCompile(`^(?:yyyy|yy|m{1,4}|d{1,4})(?:[-./ ,]+(?:yyyy|yy|m{1,4}|d{1,4})){1,3}(?:[ t]+h{1,2}:mm(?::ss(?:\.0{1,3})?)?(?: am/pm)?)?$`)

func workbookFormat(id int, code string) workbookStyle {
	switch id {
	case 3, 4, 37, 38, 39, 40:
		return workbookStyle{number: av.NumberFormatCommas}
	case 9, 10:
		return workbookStyle{number: av.NumberFormatPercent}
	case 14, 15, 16, 17:
		return workbookStyle{date: true}
	case 22:
		return workbookStyle{date: true, clock: true}
	}
	first, _, _ := strings.Cut(code, ";")
	first = strings.TrimSpace(strings.NewReplacer(`"`, "", `\`, "").Replace(first))
	if len(first) > 1 && len(first) <= 64 && strings.Trim(first, "0") == "" {
		return workbookStyle{padding: len(first)}
	}
	lower := strings.ToLower(first)
	if sheetDatePattern.MatchString(lower) && strings.ContainsAny(lower, "yd") {
		return workbookStyle{date: true, clock: strings.Contains(lower, ":")}
	}
	if !strings.ContainsAny(first, "0#") {
		return workbookStyle{}
	}
	if strings.HasSuffix(first, "%") {
		return workbookStyle{number: av.NumberFormatPercent}
	}
	for _, currency := range databaseNumberFormats {
		if len(currency) == 3 && strings.Contains(first, string(currency)) {
			return workbookStyle{number: currency}
		}
	}
	switch {
	case strings.Contains(first, "\u20ac"):
		return workbookStyle{number: av.NumberFormatEUR}
	case strings.Contains(first, "\u00a3"):
		return workbookStyle{number: av.NumberFormatGBP}
	case strings.Contains(first, "[$$-409]") || strings.Contains(first, "[$$-en-US]"):
		return workbookStyle{number: av.NumberFormatUSD}
	case strings.HasPrefix(first, "#,##0"):
		return workbookStyle{number: av.NumberFormatCommas}
	}
	return workbookStyle{}
}

var sheetToken = regexp.MustCompile(`^\s*(\$?[A-Z]{1,3}[1-9][0-9]*|(?:0|[1-9][0-9]*)(?:\.[0-9]+)?|<>|<=|>=|[()+*/=<>%,:-]|[A-Z]+\()`)

func sheetColumn(name string) int {
	col := 0
	for _, ch := range name {
		col = col*26 + int(ch-'A') + 1
	}
	return col
}

type sheetParser struct {
	tokens []string
	row    string
	fields map[string]KnowledgeField
	refs   int
}

func (p *sheetParser) column(token string) int {
	i := strings.IndexAny(token, "0123456789")
	if i <= 0 || token[i:] != p.row {
		return 0
	}
	return sheetColumn(token[:i])
}

func (p *sheetParser) field(col int) string {
	key := "col" + strconv.Itoa(col-1)
	if col < 1 || col > 256 || p.fields[key].Type != "number" {
		return ""
	}
	p.refs++
	return `field("` + key + `")`
}

// Keep the native compiler responsible for operator precedence and type
// checking. Only expand ranges when they occupy a whole aggregate argument.
func (p *sheetParser) expression(depth int) string {
	if depth > 24 {
		return ""
	}
	var parts []string
	for len(p.tokens) > 0 && p.tokens[0] != "," && p.tokens[0] != ")" {
		t := p.tokens[0]
		p.tokens = p.tokens[1:]
		switch {
		case t == "(":
			inner := p.expression(depth + 1)
			if inner == "" || len(p.tokens) == 0 || p.tokens[0] != ")" {
				return ""
			}
			p.tokens = p.tokens[1:]
			t = "(" + inner + ")"
		case strings.HasSuffix(t, "("):
			t = p.call(strings.TrimSuffix(t, "("), depth+1)
		case t == "=":
			t = "=="
		case t == "<>":
			t = "!="
		case t == ":" || t == "%":
			return ""
		case t[0] >= 'A' && t[0] <= 'Z':
			t = p.field(p.column(t))
		}
		if t == "" {
			return ""
		}
		if len(p.tokens) > 0 && p.tokens[0] == "%" {
			if strings.Contains("+-*/=<>!", t[:1]) {
				return ""
			}
			t = "(" + t + "/100)"
			p.tokens = p.tokens[1:]
		}
		parts = append(parts, t)
	}
	return strings.Join(parts, " ")
}

func (p *sheetParser) call(name string, depth int) string {
	if depth > 24 {
		return ""
	}
	var args []string
	for {
		if len(p.tokens) >= 3 && p.tokens[1] == ":" {
			switch name {
			case "SUM", "PRODUCT", "AVERAGE", "MIN", "MAX":
			default:
				return ""
			}
			start, end := p.column(p.tokens[0]), p.column(p.tokens[2])
			if start < 1 || end < start || end-start >= 32 {
				return ""
			}
			for i := start; i <= end; i++ {
				field := p.field(i)
				if field == "" {
					return ""
				}
				args = append(args, field)
			}
			p.tokens = p.tokens[3:]
		} else {
			arg := p.expression(depth)
			if arg == "" {
				return ""
			}
			args = append(args, arg)
		}
		if len(args) > 32 || len(p.tokens) == 0 {
			return ""
		}
		delim := p.tokens[0]
		p.tokens = p.tokens[1:]
		if delim == ")" {
			break
		}
		if delim != "," {
			return ""
		}
	}
	switch name {
	case "IF":
		if len(args) == 3 {
			return "choose(" + strings.Join(args, ",") + ")"
		}
	case "ABS", "NOT":
		if len(args) == 1 {
			if name == "NOT" {
				return "!(" + args[0] + ")"
			}
			return "abs(" + args[0] + ")"
		}
	case "ROUND":
		if len(args) != 2 {
			return ""
		}
		digits, err := strconv.Atoi(strings.ReplaceAll(args[1], "- ", "-"))
		if err != nil || digits < -9 || digits > 9 {
			return ""
		}
		if digits == 0 {
			return "round(" + args[0] + ")"
		}
		scale := strconv.Itoa(int(math.Pow10(int(math.Abs(float64(digits))))))
		if digits < 0 {
			return "(round((" + args[0] + ")/" + scale + ")*" + scale + ")"
		}
		return "(round((" + args[0] + ")*" + scale + ")/" + scale + ")"
	case "MIN", "MAX":
		value := args[0]
		for _, arg := range args[1:] {
			value = strings.ToLower(name) + "(" + value + "," + arg + ")"
		}
		return "(" + value + ")"
	case "AVERAGE", "SUM", "PRODUCT", "AND", "OR":
		op := map[string]string{"AVERAGE": "+", "SUM": "+", "PRODUCT": "*", "AND": "&&", "OR": "||"}[name]
		value := "((" + strings.Join(args, ")"+op+"(") + "))"
		if name == "AVERAGE" {
			return "(" + value + "/" + strconv.Itoa(len(args)) + ")"
		}
		return value
	}
	return ""
}

// Translate only a consistent same-row expression. Evaluate the native form
// against every cached value before offering recalculation.
func translateSheetFormula(cell sheetFormula, fields map[string]KnowledgeField) (string, bool) {
	formula := strings.TrimSpace(strings.TrimPrefix(cell.source, "="))
	if len(formula) > 1024 || cell.ref == "" {
		return "", false
	}
	formula = strings.ToUpper(formula)
	p := sheetParser{row: strings.TrimLeft(cell.ref, "ABCDEFGHIJKLMNOPQRSTUVWXYZ"), fields: fields}
	for formula != "" {
		m := sheetToken.FindStringSubmatch(formula)
		if m == nil {
			return "", false
		}
		formula = formula[len(m[0]):]
		p.tokens = append(p.tokens, strings.TrimPrefix(m[1], "$"))
	}
	result := p.expression(0)
	return result, len(p.tokens) == 0 && p.refs > 0 && len(result) > 0 && len(result) <= 2048
}

func (s *ImportSummary) planCalculations(rows [][]string) {
	s.Formulas = nil
	s.CachedColumns = nil
	if len(s.formulaCells) == 0 {
		return
	}
	fields := map[string]KnowledgeField{}
	for i, c := range s.Columns {
		id := "col" + strconv.Itoa(i)
		fields[id] = KnowledgeField{ID: id, Type: c.Type}
	}
	candidates := map[int]importFormula{}
	dependencies := map[int][]int{}
	for col, cells := range s.formulaCells {
		if col >= len(s.Columns) || s.Columns[col].Type != "number" || len(cells) != len(rows)-1 {
			continue
		}
		var expr string
		valid := true
		var compiled *knowledgeFormula
		for i, cell := range cells {
			translated, ok := translateSheetFormula(cell, fields)
			if !ok || cell.row != i+1 || i > 0 && translated != expr {
				valid = false
				break
			}
			if i == 0 {
				expr = translated
				var err error
				compiled, err = compileKnowledgeFormula(expr, fields)
				if err != nil || compiled.kind != "number" {
					valid = false
					break
				}
				for _, key := range formulaReferences(compiled) {
					dep, _ := strconv.Atoi(strings.TrimPrefix(key, "col"))
					if len(s.formulaCells[dep]) > 0 {
						dependencies[col] = append(dependencies[col], dep)
					}
				}
			}
			read := func(id string) (any, error) {
				j, err := strconv.Atoi(strings.TrimPrefix(id, "col"))
				if err != nil || j < 0 || j >= len(s.Columns) {
					return nil, errors.New("invalid formula column")
				}
				return strconv.ParseFloat(rows[i+1][j], 64)
			}
			actual, e := compiled.evaluate(&KnowledgeObject{}, read)
			expected, err := strconv.ParseFloat(rows[i+1][col], 64)
			if e != nil || err != nil || actual != expected {
				valid = false
				break
			}
		}
		if valid && compiled != nil {
			candidates[col] = importFormula{col, expr}
		}
	}
	// A matching cache can mask a circular reference or a dependency on a
	// formula that cannot be recalculated. Keep the entire affected chain static.
	depths := map[int]int{}
	var depth func(int) int
	depth = func(col int) int {
		if d, ok := depths[col]; ok {
			return d
		}
		if _, ok := candidates[col]; !ok {
			return -1
		}
		depths[col] = -1
		d := 1
		for _, dep := range dependencies[col] {
			n := depth(dep)
			if n < 0 || n >= 64 {
				return -1
			}
			d = max(d, n+1)
		}
		depths[col] = d
		return d
	}
	for col := range s.Columns {
		if len(s.formulaCells[col]) == 0 {
			continue
		}
		if depth(col) > 0 {
			s.Formulas = append(s.Formulas, candidates[col])
		} else {
			s.CachedColumns = append(s.CachedColumns, col)
		}
	}
}

func importWorkbook(data, sheet string, listOnly bool, out *ImportSummary) ([][]string, error) {
	if len(data) > base64.StdEncoding.EncodedLen(transferSize) {
		return nil, errors.New("workbook exceeds 8 MiB")
	}
	raw, err := base64.StdEncoding.DecodeString(data)
	if err != nil || len(raw) > transferSize {
		return nil, errors.New("expected base64 XLSX up to 8 MiB")
	}
	book, err := zip.NewReader(bytes.NewReader(raw), int64(len(raw)))
	if err != nil {
		return nil, err
	}
	files := make(map[string]*zip.File, len(book.File))
	for _, f := range book.File {
		name := strings.TrimPrefix(strings.ReplaceAll(f.Name, `\`, "/"), "/")
		if files[name] != nil || strings.Contains("/"+name+"/", "/../") {
			return nil, errors.New("duplicate or invalid workbook part")
		}
		files[name] = f
		if f.UncompressedSize64 > officeXMLPartMaxBytes && strings.HasSuffix(f.Name, ".xml") {
			return nil, errors.New("workbook XML part exceeds 20 MiB")
		}
	}
	var meta struct {
		Sheets     []xlsxSheet `xml:"sheets>sheet"`
		Properties struct {
			Epoch bool `xml:"date1904,attr"`
		} `xml:"workbookPr"`
	}
	var rels xlsxRelationships
	if files["xl/workbook.xml"] == nil || files["xl/_rels/workbook.xml.rels"] == nil ||
		decodeZipXML(files["xl/workbook.xml"], &meta) != nil || decodeZipXML(files["xl/_rels/workbook.xml.rels"], &rels) != nil {
		return nil, errors.New("invalid Excel workbook")
	}
	var selected *zip.File
	for _, s := range meta.Sheets {
		out.Sheets = append(out.Sheets, s.Name)
		if sheet == "" {
			sheet = s.Name
		}
		if s.Name != sheet {
			continue
		}
		for _, rel := range rels.Relationships {
			if rel.ID != s.RID {
				continue
			}
			target := strings.TrimPrefix(rel.Target, "/")
			if !strings.HasPrefix(target, "xl/") {
				target = path.Join("xl", target)
			}
			if strings.HasPrefix(target, "xl/worksheets/") {
				selected = files[target]
			}
		}
	}
	if listOnly && len(out.Sheets) > 0 {
		return nil, nil
	}
	if selected == nil {
		return nil, errors.New("select an Excel worksheet")
	}
	shared, err := readXlsxSharedStrings(files["xl/sharedStrings.xml"])
	if err != nil {
		return nil, err
	}
	var styles struct {
		Custom []struct {
			ID   int    `xml:"numFmtId,attr"`
			Code string `xml:"formatCode,attr"`
		} `xml:"numFmts>numFmt"`
		Formats []struct {
			ID int `xml:"numFmtId,attr"`
		} `xml:"cellXfs>xf"`
	}
	if f := files["xl/styles.xml"]; f != nil {
		if err = decodeZipXML(f, &styles); err != nil {
			return nil, err
		}
	}
	codes := map[int]string{}
	for _, custom := range styles.Custom {
		codes[custom.ID] = custom.Code
	}
	formats := make([]workbookStyle, len(styles.Formats))
	for i, style := range styles.Formats {
		formats[i] = workbookFormat(style.ID, codes[style.ID])
	}
	observed := map[int]av.NumberFormat{}
	rc, err := selected.Open()
	if err != nil {
		return nil, err
	}
	defer rc.Close()
	dec := xml.NewDecoder(io.LimitReader(rc, officeXMLPartMaxBytes))
	out.formulaCells = map[int][]sheetFormula{}
	sharedFormulas := map[string]sheetFormula{}
	var rows [][]string
	size := 0
	for {
		t, err := dec.Token()
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, err
		}
		start, ok := t.(xml.StartElement)
		if !ok || start.Name.Local != "row" {
			continue
		}
		var record struct {
			Cells []workbookCell `xml:"c"`
		}
		if err = dec.DecodeElement(&record, &start); err != nil {
			return nil, err
		}
		var row []string
		for _, c := range record.Cells {
			col := 0
			for _, ch := range c.Ref {
				if ch < 'A' || ch > 'Z' {
					break
				}
				col = col*26 + int(ch-'A') + 1
				if col > 256 {
					return nil, errors.New("Excel column exceeds 256")
				}
			}
			if c.Ref == "" {
				col = len(row) + 1
			}
			if col <= len(row) || col > 256 {
				return nil, fmt.Errorf("invalid Excel cell %s", c.Ref)
			}
			for len(row) < col {
				row = append(row, "")
			}
			v := c.Value
			if c.Formula != nil && v == "" {
				return nil, fmt.Errorf("save calculated values before importing formula %s", c.Ref)
			}
			if c.Formula != nil {
				f := sheetFormula{len(rows), c.Ref, c.Formula.Body}
				switch c.Formula.Type {
				case "shared":
					key := strconv.Itoa(col) + ":" + c.Formula.Group
					if c.Formula.Group == "" {
						f.source = ""
					} else if f.source != "" {
						sharedFormulas[key] = f
					} else {
						// Relative row references are validated against the anchor.
						// Never reuse a shared expression across columns.
						anchor := sharedFormulas[key]
						f.source, f.ref = anchor.source, anchor.ref
					}
				case "", "normal":
				default:
					f.source = ""
				}
				out.formulaCells[col-1] = append(out.formulaCells[col-1], f)
			}
			switch c.Type {
			case "s":
				i, e := strconv.Atoi(v)
				if e != nil || i < 0 || i >= len(shared) {
					return nil, fmt.Errorf("invalid shared text at %s", c.Ref)
				}
				v = shared[i]
			case "inlineStr":
				v = c.Text + strings.Join(c.Runs, "")
			case "b":
				switch v {
				case "true", "1":
					v = "true"
				case "false", "0":
					v = "false"
				case "":
				default:
					return nil, fmt.Errorf("invalid Excel boolean at %s", c.Ref)
				}
			case "e":
				return nil, fmt.Errorf("Excel error at %s: %s", c.Ref, v)
			case "", "n":
				if v != "" {
					var style workbookStyle
					if c.Style >= 0 && c.Style < len(formats) {
						style = formats[c.Style]
					}
					if len(rows) > 0 {
						if prev, exists := observed[col-1]; exists && prev != style.number {
							observed[col-1] = ""
						} else {
							observed[col-1] = style.number
						}
					}
					if style.padding > len(v) && strings.Trim(v, "0123456789") == "" {
						v = strings.Repeat("0", style.padding-len(v)) + v
					}
					if style.date {
						n, e := strconv.ParseFloat(v, 64)
						if e == nil && n >= 0 && n < 2958466 {
							epoch := time.Date(1899, 12, 31, 0, 0, 0, 0, time.UTC)
							if meta.Properties.Epoch {
								epoch = time.Date(1904, 1, 1, 0, 0, 0, 0, time.UTC)
							} else if n >= 61 {
								n--
							} else if int(n) == 60 {
								return nil, fmt.Errorf("invalid Excel leap day at %s", c.Ref)
							}
							d := epoch.AddDate(0, 0, int(n))
							v = d.Format(time.DateOnly)
							if style.clock || n != math.Trunc(n) {
								v = d.Add(time.Duration(math.Round((n-math.Trunc(n))*86400000)) * time.Millisecond).Format("2006-01-02 15:04:05.999")
							}
						}
					}
				}
			}
			size += len(v) + 1
			if size > transferSize {
				return nil, errors.New("worksheet exceeds 8 MiB")
			}
			row[col-1] = v
		}
		if len(row) > 0 && strings.TrimSpace(strings.Join(row, "")) != "" {
			rows = append(rows, row)
		}
		if len(rows) > 10001 {
			return nil, errors.New("worksheet exceeds 10000 records")
		}
	}
	for col, format := range observed {
		if format != "" {
			if out.NumberFormats == nil {
				out.NumberFormats = map[int]av.NumberFormat{}
			}
			out.NumberFormats[col] = format
		}
	}
	return rows, nil
}
