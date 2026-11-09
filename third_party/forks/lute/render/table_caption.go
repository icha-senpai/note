// Lute - 一款结构化的 Markdown 引擎，支持 Go 和 JavaScript
// Copyright (c) 2019-present, b3log.org
//
// Lute is licensed under Mulan PSL v2.
// You can use this software according to the terms and conditions of the Mulan PSL v2.
// You may obtain a copy of Mulan PSL v2 at:
//         http://license.coscl.org.cn/MulanPSL2
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
// See the Mulan PSL v2 for more details.

package render

import (
	"regexp"
	"strings"

	"github.com/icha-senpai/note/third_party/forks/lute/html"
)

var (
	tableCaptionMarkupPattern      = regexp.MustCompile(`(?is)^\s*<caption\b([^>]*)>(.*)</caption>\s*$`)
	tableCaptionAttrPattern        = regexp.MustCompile(`(?is)([a-z][a-z0-9-]*)\s*=\s*"([^"]*)"`)
	tableCaptionBottomStylePattern = regexp.MustCompile(`(?is)^\s*caption-side\s*:\s*bottom\s*(?:!\s*important\s*)?;?\s*$`)
	tableCaptionTagPattern         = regexp.MustCompile(`(?is)<[^>]*>`)
)

func renderTableCaption(caption string, editable bool) string {
	caption = html.UnescapeHTMLStr(caption)
	inner, bottom, contentEditable := sanitizeTableCaption(caption)
	var attrs strings.Builder
	if editable && contentEditable {
		attrs.WriteString(` contenteditable="false"`)
	}
	if bottom {
		attrs.WriteString(` style="caption-side: bottom;"`)
	}
	return "<caption" + attrs.String() + ">" + inner + "</caption>"
}

func sanitizeTableCaption(caption string) (inner string, bottom, contentEditable bool) {
	if matches := tableCaptionMarkupPattern.FindStringSubmatch(caption); matches != nil {
		inner = matches[2]
		for _, attr := range tableCaptionAttrPattern.FindAllStringSubmatch(matches[1], -1) {
			switch strings.ToLower(attr[1]) {
			case "style":
				if tableCaptionBottomStylePattern.MatchString(attr[2]) {
					bottom = true
				}
			case "contenteditable":
				if "false" == strings.ToLower(strings.TrimSpace(attr[2])) {
					contentEditable = true
				}
			}
		}
	} else {
		inner = caption
	}
	inner = tableCaptionTagPattern.ReplaceAllString(inner, "")
	inner = strings.ReplaceAll(inner, "<", "&lt;")
	return
}
