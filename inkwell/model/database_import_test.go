// Scribli contributors. SPDX-License-Identifier: AGPL-3.0-or-later

package model

import (
	"archive/zip"
	"bytes"
	"encoding/base64"
	"reflect"
	"testing"
)

func TestImportWorkbook(t *testing.T) {
	var buf bytes.Buffer
	z := zip.NewWriter(&buf)
	for name, body := range map[string]string{
		"workbook.xml":            `<workbook><sheets><sheet name="Notes" id="a"/><sheet name="Orders" id="b"/></sheets></workbook>`,
		"_rels/workbook.xml.rels": `<Relationships><Relationship Id="a" Target="worksheets/first.xml"/><Relationship Id="b" Target="/xl/worksheets/orders.xml"/></Relationships>`,
		"styles.xml":              `<styleSheet><cellXfs><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs></styleSheet>`,
		"sharedStrings.xml":       `<sst><si><r><t>Order</t></r><r><t> 001</t></r></si></sst>`,
		"worksheets/first.xml":    `<worksheet><sheetData><row><c r="A1"><f>2+2</f></c></row></sheetData></worksheet>`,
		"worksheets/orders.xml": `<worksheet><sheetData><row><c r="A1" t="inlineStr"><is><t>Title</t></is></c><c r="C1" t="inlineStr"><is><t>Due</t></is></c></row>
		<row><c r="A2" t="s"><v>0</v></c><c r="C2" s="1"><v>45292</v></c><c r="D2" t="b"><v>0</v></c><c r="E2"><f>2+2</f><v>4</v></c></row></sheetData></worksheet>`,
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
	if !reflect.DeepEqual(out.Sample[0], []string{"Order 001", "", "2024-01-01", "false", "4"}) || len(out.Sheets) != 2 || out.Columns[2].Type != "date" {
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
