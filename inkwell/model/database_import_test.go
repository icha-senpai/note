// Scribli contributors. SPDX-License-Identifier: AGPL-3.0-or-later

package model

import (
	"archive/zip"
	"bytes"
	"encoding/base64"
	"reflect"
	"testing"
	"time"

	"github.com/icha-senpai/note/inkwell/av"
)

func TestImportWorkbookFunctions(t *testing.T) {
	for _, tc := range []struct{ source, want string }{
		{"SUM($B2:C2)", "7"}, {"AVERAGE(B2:C2)", "3.5"}, {"MIN(B2:C2)", "2"}, {"MAX(B2:C2)", "5"},
		{"IF(C2>=B2,ROUND(B2/C2,2),0)", "0.4"}, {"round(C2/B2,0)", "3"}, {"ROUND(C2*B2,-1)", "10"},
		{"ROUND(SUM(B2:C2,3)*12.5%,2)", "1.25"}, {"PRODUCT(B2:C2,2)", "20"},
		{"IF(AND(B2>1,OR(C2=5,C2=6),NOT(B2=0)),MAX(B2,C2,8),0)", "8"},
		{"AVERAGE(B2:C2,MIN(C2,2))", "3"}, {"SUM(2*B2,3+C2)", "12"},
		{"SUM(B2:C2,)", ""}, {"ROUND(SUM(B2:C2))", ""}, {"SUM(B2:C2+5)", ""}, {"SUM(B2:C2, A3)", ""},
		{"SUM(B2:C3)", ""}, {"SUM(B2:D2)", ""}, {"SUM(A2:B2)", ""}, {"SUM(B2:C2)+1", "wrong"},
	} {
		s := ImportSummary{Columns: []ImportColumn{{"Name", "title"}, {"A", "number"}, {"B", "number"}, {"Value", "number"}}, formulaCells: map[int][]sheetFormula{3: {{1, "D2", tc.source}}}}
		expected := tc.want
		if expected == "" || expected == "wrong" {
			expected = "7"
		}
		s.planCalculations([][]string{{"Name", "A", "B", "Value"}, {"One", "2", "5", expected}})
		if (len(s.Formulas) > 0) != (tc.want != "" && tc.want != "wrong") {
			t.Errorf("%s: %+v", tc.source, s.Formulas)
		}
	}
}

func TestImportWorkbookCircularCache(t *testing.T) {
	s := ImportSummary{Columns: []ImportColumn{{"Input", "number"}, {"B", "number"}, {"C", "number"}, {"D", "number"}, {"E", "number"}}, formulaCells: map[int][]sheetFormula{
		1: {{1, "B2", "C2-1"}}, 2: {{1, "C2", "B2+1"}}, 3: {{1, "D2", "SUM(B2:C2)"}}, 4: {{1, "E2", "PRODUCT(A2,2)"}},
	}}
	rows := [][]string{{"Input", "B", "C", "D", "E"}, {"3", "2", "3", "5", "6"}}
	for _, formula := range []string{"C2-1", "UNSUPPORTED(A2)", "A2+100", "B2"} {
		s.formulaCells[1][0].source = formula
		s.planCalculations(rows)
		if len(s.Formulas) != 1 || s.Formulas[0].Column != 4 || !reflect.DeepEqual(s.CachedColumns, []int{1, 2, 3}) {
			t.Fatal(formula, s.Formulas)
		}
	}
	s.formulaCells[1][0].source = "A2-1"
	s.planCalculations(rows)
	if len(s.Formulas) != 4 || len(s.CachedColumns) != 0 {
		t.Fatal("valid chain dropped", s.Formulas)
	}
}

func TestImportWorkbookDateTime(t *testing.T) {
	key := &av.Key{Type: av.KeyTypeDate}
	value, err := transferValue(key, "2025-04-02 12:34:56.789", false)
	if err != nil {
		t.Fatal(err)
	}
	want := time.Date(2025, 4, 2, 12, 34, 56, 789000000, time.Local)
	if !reflect.DeepEqual(value, map[string]any{"start": float64(want.UnixMilli()), "dateOnly": false}) {
		t.Fatal(value)
	}
	if _, err = transferValue(key, "2025-04-02 12:34:56.123456", false); err == nil {
		t.Fatal("truncated submillisecond precision")
	}
}

func TestImportWorkbookCalculation(t *testing.T) {
	rows := [][]string{{"Name", "Units", "Price", "Total"}, {"A", "2", "10", "20"}, {"B", "3", "4", "12"}}
	s := ImportSummary{Columns: []ImportColumn{{"Name", "title"}, {"Units", "number"}, {"Price", "number"}, {"Total", "number"}}, formulaCells: map[int][]sheetFormula{3: {{1, "D2", "B2*C2"}, {2, "D3", "B3*C3"}}}}
	s.planCalculations(rows)
	if len(s.Formulas) != 1 || s.Formulas[0].Expression != `field("col1") * field("col2")` {
		t.Fatal(s.Formulas)
	}
	s.Formulas = nil
	rows[2][3] = "13"
	s.planCalculations(rows)
	if len(s.Formulas) > 0 {
		t.Fatal("translated stale cached value")
	}
	rows[2][3] = "12"
	s.formulaCells[3][1].source = "B3*C2"
	s.planCalculations(rows)
	if len(s.Formulas) > 0 {
		t.Fatal("translated cross-row reference")
	}
}

func TestImportWorkbook(t *testing.T) {
	var buf bytes.Buffer
	z := zip.NewWriter(&buf)
	for name, body := range map[string]string{
		"workbook.xml":            `<workbook><sheets><sheet name="Notes" id="a"/><sheet name="Orders" id="b"/></sheets></workbook>`,
		"_rels/workbook.xml.rels": `<Relationships><Relationship Id="a" Target="worksheets/first.xml"/><Relationship Id="b" Target="/xl/worksheets/orders.xml"/></Relationships>`,
		"styles.xml":              `<styleSheet><numFmts><numFmt numFmtId="164" formatCode="yyyy-mm-dd hh:mm:ss"/><numFmt numFmtId="165" formatCode="000000"/><numFmt numFmtId="166" formatCode="[$$-409]#,##0.00"/></numFmts><cellXfs><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="164"/><xf numFmtId="165"/><xf numFmtId="166"/><xf numFmtId="10"/></cellXfs></styleSheet>`,
		"sharedStrings.xml":       `<sst><si><r><t>Order</t></r><r><t> 001</t></r></si></sst>`,
		"worksheets/first.xml":    `<worksheet><sheetData><row><c r="A1"><f>2+2</f></c></row></sheetData></worksheet>`,
		"worksheets/orders.xml": `<worksheet><sheetData><row><c r="A1" t="inlineStr"><is><t>Title</t></is></c><c r="C1" t="inlineStr"><is><t>Due</t></is></c></row>
		<row><c r="A2" t="s"><v>0</v></c><c r="C2" s="1"><v>45292</v></c><c r="D2" t="b"><v>0</v></c><c r="E2"><f>2+2</f><v>4</v></c><c r="F2" s="2"><v>45292.5</v></c><c r="G2" s="3"><v>42</v></c><c r="H2" s="4"><v>2</v></c><c r="I2" s="5"><v>0.5</v></c></row></sheetData></worksheet>`,
	} {
		f, err := z.Create("xl/" + name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err = f.Write([]byte(body)); err != nil {
			t.Fatal(err)
		}
	}
	if err := z.Close(); err != nil {
		t.Fatal(err)
	}
	q := TableImport{Format: "xlsx", Data: base64.StdEncoding.EncodeToString(buf.Bytes()), Inspect: true, Sheet: "Orders"}
	out := &ImportSummary{}
	if _, _, err := q.prepare("", out); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(out.Sample[0], []string{"Order 001", "", "2024-01-01", "false", "4", "2024-01-01 12:00:00", "000042", "2", "0.5"}) || len(out.Sheets) != 2 || out.Columns[2].Type != "date" || out.Columns[5].Type != "date" || out.Columns[6].Type != "text" || out.NumberFormats[7] != "USD" || out.NumberFormats[8] != "percent" {
		t.Fatalf("%+v", out)
	}
	q.Sheet = "Notes"
	q.ListSheets = true
	sheets := &ImportSummary{}
	if _, _, err := q.prepare("", sheets); err != nil || len(sheets.Sheets) != 2 {
		t.Fatalf("sheet picker: %v %v", sheets, err)
	}
	q.ListSheets = false
	if _, _, err := q.prepare("", &ImportSummary{}); err == nil {
		t.Fatal("uncached formula imported")
	}
}

func TestImportTableInference(t *testing.T) {
	for _, input := range []TableImport{
		{Format: "tsv", Data: "A\t001\t9007199254740993\tfalse\nB\t002\t10\ttrue", NoHeader: true},
		{Format: "json", Data: `[{"name":"A","ref":"001","count":9007199254740993,"done":false},{"name":"B","done":true}]`},
		{Format: "pipe", Data: "Name|Code|Code|Done\nA|001|9007199254740993|false\nB|002|10|true"},
	} {
		input.Inspect = true
		out := &ImportSummary{}
		if _, _, err := input.prepare("", out); err != nil {
			t.Fatal(err)
		}
		if out.Rows != 2 || out.Sample[0][2] != "9007199254740993" || out.Columns[1].Name == out.Columns[2].Name {
			t.Fatalf("%+v", out)
		}
		for i, want := range []string{"title", "text", "text", "checkbox"} {
			if out.Columns[i].Type != want {
				t.Fatalf("%+v", out)
			}
		}
	}
	for _, input := range []TableImport{{Format: "json", Data: `[{"x":1,"x":2}]`}, {Format: "csv", Data: "one,two\nonly"}, {Format: "json", Data: `[{"x":1}] trailing`}} {
		if _, _, err := input.prepare("", &ImportSummary{}); err == nil {
			t.Fatal("accepted invalid table")
		}
	}
}
