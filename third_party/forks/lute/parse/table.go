// Copyright (c) 2019-present, Scribli

package parse

import (
	"bytes"

	"github.com/icha-senpai/note/third_party/forks/lute/ast"
	"github.com/icha-senpai/note/third_party/forks/lute/lex"
)

func (context *Context) parseTable(paragraph *ast.Node) (retParagraph, retTable *ast.Node) {
	var tokens []byte
	length := len(paragraph.Tokens)
	lineCnt := 0
	for i := 0; i < length; i++ {
		if context.ParseOption.ProtyleWYSIWYG {
			lines := lex.Split(paragraph.Tokens, lex.ItemNewline)

			var beforeTableLines [][]byte
			for j := 0; j < len(lines); j++ {
				if !bytes.Contains(lines[j], []byte("|")) {
					beforeTableLines = append(beforeTableLines, lines[j])
				}
			}
			lines = lines[len(beforeTableLines):]

			delimRowIndex := context.findTableDelimRow(lines)
			if 1 > delimRowIndex {
				return
			}

			aligns := context.parseTableDelimRow(lex.TrimWhitespace(lines[delimRowIndex]))
			if nil == aligns {
				return
			}

			var headRows []*ast.Node
			for j := 0; j < delimRowIndex; j++ {
				headRow := context.parseTableRow(lex.TrimWhitespace(lines[j]), aligns, true)
				if nil == headRow {
					return
				}
				headRows = append(headRows, headRow)
				for th := headRow.FirstChild; nil != th; th = th.Next {
					ialStart := bytes.Index(th.Tokens, []byte("{:"))
					if 0 != ialStart {
						continue
					}

					subTokens := th.Tokens[ialStart:]
					if pos, ial := context.parseKramdownSpanIAL(subTokens); 0 < len(ial) {
						ialTokens := subTokens[:pos+1]
						if bytes.Contains(ialTokens, []byte("span")) || bytes.Contains(ialTokens, []byte("fn__none")) ||
							bytes.Contains(ialTokens, []byte("width:")) {
							th.KramdownIAL = ial
							th.Tokens = th.Tokens[len(ialTokens):]
							spanIAL := &ast.Node{Type: ast.NodeKramdownSpanIAL, Tokens: ialTokens}
							th.PrependChild(spanIAL)
						}
					}
				}
			}

			retTable = &ast.Node{Type: ast.NodeTable, TableAligns: aligns}
			retTable.TableAligns = aligns
			retTable.AppendChild(context.newTableHead(headRows))

			for j := delimRowIndex + 1; j < len(lines); j++ {
				line := lex.TrimWhitespace(lines[j])
				tableRow := context.parseTableRow(line, aligns, false)
				if nil == tableRow {
					return
				}
				for td := tableRow.FirstChild; nil != td; td = td.Next {
					ialStart := bytes.Index(td.Tokens, []byte("{:"))
					if 0 != ialStart {
						continue
					}

					subTokens := td.Tokens[ialStart:]
					if pos, ial := context.parseKramdownSpanIAL(subTokens); 0 < len(ial) {
						ialTokens := subTokens[:pos+1]
						if bytes.Contains(ialTokens, []byte("span")) || bytes.Contains(ialTokens, []byte("fn__none")) ||
							bytes.Contains(ialTokens, []byte("width:")) {
							td.KramdownIAL = ial
							td.Tokens = td.Tokens[len(ialTokens):]
							spanIAL := &ast.Node{Type: ast.NodeKramdownSpanIAL, Tokens: ialTokens}
							td.PrependChild(spanIAL)
						}
					}
				}
				retTable.AppendChild(tableRow)
			}

			if 0 < len(beforeTableLines) {
				retParagraph = &ast.Node{Type: ast.NodeParagraph, Tokens: bytes.Join(beforeTableLines, []byte("\n"))}
			}
			return
		} else {
			if lex.ItemNewline == paragraph.Tokens[i] || 0 == i {
				if 0 == i {
					tokens = paragraph.Tokens[i:]
				} else {
					tokens = paragraph.Tokens[i+1:]
				}
				if table := context.parseTable0(tokens); nil != table {
					if 0 < lineCnt {
						retParagraph = &ast.Node{Type: ast.NodeParagraph, Tokens: paragraph.Tokens[0:i]}
					}
					retTable = table
					retTable.Tokens = tokens
					break
				}
			}
		}
		lineCnt++
	}
	return
}

func (context *Context) parseTable0(tokens []byte) (ret *ast.Node) {
	lines := lex.Split(tokens, lex.ItemNewline)
	length := len(lines)
	if 2 > length {
		return
	}

	delimRow := lex.TrimWhitespace(lines[1])
	if 2 > len(delimRow) {
		return
	}

	aligns := context.parseTableDelimRow(delimRow)
	if nil == aligns {
		return
	}

	if 2 == length && 1 == len(aligns) && 0 == aligns[0] && !bytes.Contains(tokens, []byte("|")) {
		return
	}

	headRow := context.parseTableRow(lex.TrimWhitespace(lines[0]), aligns, true)
	if nil == headRow {
		return
	}

	for th := headRow.FirstChild; nil != th; th = th.Next {
		ialStart := bytes.LastIndex(th.Tokens, []byte("{:"))
		if 0 > ialStart {
			continue
		}
		subTokens := th.Tokens[ialStart:]
		if pos, ial := context.parseKramdownSpanIAL(subTokens); 0 < len(ial) {
			ialTokens := subTokens[:pos+1]
			if bytes.Contains(ialTokens, []byte("span")) || bytes.Contains(ialTokens, []byte("fn__none")) ||
				bytes.Contains(ialTokens, []byte("width:")) {
				th.KramdownIAL = ial
				th.Tokens = th.Tokens[:len(th.Tokens)-len(ialTokens)]
				spanIAL := &ast.Node{Type: ast.NodeKramdownSpanIAL, Tokens: ialTokens}
				th.InsertAfter(spanIAL)
				th = th.Next
			}
		}
	}

	ret = &ast.Node{Type: ast.NodeTable, TableAligns: aligns}
	ret.TableAligns = aligns
	ret.AppendChild(context.newTableHead([]*ast.Node{headRow}))
	for i := 2; i < length; i++ {
		line := lex.TrimWhitespace(lines[i])
		tableRow := context.parseTableRow(line, aligns, false)
		if nil == tableRow {
			return
		}
		for th := tableRow.FirstChild; nil != th; th = th.Next {
			ialStart := bytes.LastIndex(th.Tokens, []byte("{:"))
			if 0 > ialStart {
				continue
			}
			subTokens := th.Tokens[ialStart:]
			if pos, ial := context.parseKramdownSpanIAL(subTokens); 0 < len(ial) {
				ialTokens := subTokens[:pos+1]
				if bytes.Contains(ialTokens, []byte("span")) || bytes.Contains(ialTokens, []byte("fn__none")) ||
					bytes.Contains(ialTokens, []byte("width:")) {
					th.KramdownIAL = ial
					th.Tokens = th.Tokens[:len(th.Tokens)-len(ialTokens)]
					spanIAL := &ast.Node{Type: ast.NodeKramdownSpanIAL, Tokens: ialTokens}
					th.InsertAfter(spanIAL)
					th = th.Next
				}
			}
		}
		ret.AppendChild(tableRow)
	}
	return
}

func (context *Context) newTableHead(headRows []*ast.Node) *ast.Node {
	ret := &ast.Node{Type: ast.NodeTableHead}
	for _, headRow := range headRows {
		tr := &ast.Node{Type: ast.NodeTableRow, KramdownIAL: headRow.KramdownIAL}
		ret.AppendChild(tr)
		for c := headRow.FirstChild; nil != c; {
			next := c.Next
			tr.AppendChild(c)
			c = next
		}
	}
	return ret
}

func inInline(tokens []byte, i int, mathOrCodeMarker byte) bool {
	if i+1 >= len(tokens) || i < 1 {
		return false
	}

	start := bytes.IndexByte(tokens[:i], mathOrCodeMarker)
	startClosed := 0 == bytes.Count(tokens[:i], []byte{mathOrCodeMarker})%2
	if startClosed {
		return false
	}
	end := bytes.IndexByte(tokens[i+1:], mathOrCodeMarker)
	return -1 < start && -1 < end
}

func (context *Context) parseTableRow(line []byte, aligns []int, isHead bool) (ret *ast.Node) {
	ret = &ast.Node{Type: ast.NodeTableRow, TableAligns: aligns}
	if context.ParseOption.ProtyleWYSIWYG || context.ParseOption.KramdownSpanIAL {
		if start := bytes.LastIndex(line, []byte("{: row-style=")); start > 0 {
			prefix := lex.TrimWhitespace(line[:start])
			if bytes.HasSuffix(prefix, []byte("|")) {
				if pos, ial := context.parseKramdownSpanIAL(line[start:]); len(ial) == 1 &&
					len(ial[0]) >= 2 && ial[0][0] == "row-style" && start+pos+1 <= len(line) && lex.IsBlank(line[start+pos+1:]) {
					ret.SetIALAttr("style", ial[0][1])
					line = prefix
				}
			}
		}
	}

	if idx := bytes.Index(line, []byte("\\|")); 0 < idx {
		if inInline(line, idx, lex.ItemDollar) || inInline(line, idx, lex.ItemBacktick) {
			line = bytes.ReplaceAll(line, []byte("\\|"), []byte("\\&#124;"))
		}
	}

	cols := lex.SplitWithoutBackslashEscape(line, lex.ItemPipe)
	if 1 > len(cols) {
		return nil
	}
	if lex.IsBlank(cols[0]) {
		cols = cols[1:]
	}
	if len(cols) > 0 && lex.IsBlank(cols[len(cols)-1]) {
		cols = cols[:len(cols)-1]
	}

	colsLen := len(cols)
	alignsLen := len(aligns)
	if isHead && colsLen > alignsLen {
		return nil
	}

	var i int
	var col []byte
	for ; i < colsLen && i < alignsLen; i++ {
		col = lex.TrimWhitespace(cols[i])
		col = bytes.ReplaceAll(col, []byte("&#124;"), []byte("|"))
		cell := &ast.Node{Type: ast.NodeTableCell, TableCellAlign: aligns[i]}
		cell.Tokens = col
		ret.AppendChild(cell)
	}

	for ; i < alignsLen; i++ {
		cell := &ast.Node{Type: ast.NodeTableCell, TableCellAlign: aligns[i]}
		ret.AppendChild(cell)
	}
	return
}

func (context *Context) findTableDelimRow(lines [][]byte) (index int) {
	length := len(lines)
	if 2 > length {
		return -1
	}

	for i, line := range lines {
		if nil != context.parseTableDelimRow(line) {
			index = i
			return
		}
	}
	return -1
}

func (context *Context) parseTableDelimRow(line []byte) (aligns []int) {
	length := len(line)
	if 1 > length {
		return nil
	}

	var token byte
	var i int
	for ; i < length; i++ {
		token = line[i]
		if lex.ItemPipe != token && lex.ItemHyphen != token && lex.ItemColon != token && lex.ItemSpace != token {
			return nil
		}
	}

	if idx := bytes.Index(line, []byte("\\|")); 0 < idx {
		if inInline(line, idx, lex.ItemDollar) || inInline(line, idx, lex.ItemBacktick) {
			line = bytes.ReplaceAll(line, []byte("\\|"), []byte("\\&#124;"))
		}
	}

	cols := lex.SplitWithoutBackslashEscape(line, lex.ItemPipe)
	if lex.IsBlank(cols[0]) {
		cols = cols[1:]
	}
	if len(cols) > 0 && lex.IsBlank(cols[len(cols)-1]) {
		cols = cols[:len(cols)-1]
	}

	var alignments []int
	for _, col := range cols {
		col = lex.TrimWhitespace(col)
		col = bytes.ReplaceAll(col, []byte("&#124;"), []byte("|"))
		if nil == col {
			return nil
		}

		align := context.tableDelimAlign(col)
		if -1 == align {
			return nil
		}
		alignments = append(alignments, align)
	}
	return alignments
}

func (context *Context) tableDelimAlign(col []byte) int {
	length := len(col)
	if 1 > length {
		return -1
	}

	var left, right bool
	first := col[0]
	left = lex.ItemColon == first
	last := col[length-1]
	right = lex.ItemColon == last

	i := 1
	var token byte
	for ; i < length-1; i++ {
		token = col[i]
		if lex.ItemHyphen != token {
			return -1
		}
	}

	if left && right {
		return 2
	}
	if left {
		return 1
	}
	if right {
		return 3
	}
	return 0
}
