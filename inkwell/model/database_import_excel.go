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
	"strconv"
	"strings"
	"time"
)

type workbookCell struct {
	Ref     string   `xml:"r,attr"`
	Type    string   `xml:"t,attr"`
	Style   int      `xml:"s,attr"`
	Value   string   `xml:"v"`
	Formula *string  `xml:"f"`
	Text    string   `xml:"is>t"`
	Runs    []string `xml:"is>r>t"`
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
	files := officeZipFiles(book.File)
	for _, f := range book.File {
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
		Formats []struct {
			ID int `xml:"numFmtId,attr"`
		} `xml:"cellXfs>xf"`
	}
	if f := files["xl/styles.xml"]; f != nil {
		if err = decodeZipXML(f, &styles); err != nil {
			return nil, err
		}
	}
	rc, err := selected.Open()
	if err != nil {
		return nil, err
	}
	defer rc.Close()
	dec := xml.NewDecoder(io.LimitReader(rc, officeXMLPartMaxBytes))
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
				v = strconv.FormatBool(v == "1" || v == "true")
			case "e":
				return nil, fmt.Errorf("Excel error at %s: %s", c.Ref, v)
			case "", "n":
				if c.Style >= 0 && c.Style < len(styles.Formats) {
					id := styles.Formats[c.Style].ID
					if id >= 14 && id <= 17 || id == 22 {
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
							if n != math.Trunc(n) {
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
		if len(row) > 0 {
			rows = append(rows, row)
		}
		if len(rows) > 10001 {
			return nil, errors.New("worksheet exceeds 10000 records")
		}
	}
	return rows, nil
}
