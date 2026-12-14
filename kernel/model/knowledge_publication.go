package model

import (
	"fmt"
	"html"
	"slices"
	"strings"

	"github.com/microcosm-cc/bluemonday"
)

type PublicationLayout struct {
	Paper      string `json:"paper"`
	Font       string `json:"font"`
	Size       int    `json:"size"`
	Margin     int    `json:"margin"`
	Spacing    int    `json:"spacing"`
	Byline     string `json:"byline"`
	Contents   bool   `json:"contents"`
	Breaks     bool   `json:"breaks"`
	References bool   `json:"references"`
}

func (l PublicationLayout) valid() bool {
	return slices.Contains([]string{"", "A4", "A5", "Letter"}, l.Paper) && slices.Contains([]string{"", "serif", "sans-serif", "monospace"}, l.Font) &&
		(l.Size == 0 || l.Size >= 8 && l.Size <= 24) && (l.Margin == 0 || l.Margin >= 8 && l.Margin <= 45) &&
		(l.Spacing == 0 || l.Spacing >= 100 && l.Spacing <= 240) && len(l.Byline) <= 512 && !strings.ContainsAny(l.Byline, "\r\n")
}

type PublicationWarning struct {
	Section string `json:"section"`
	Reason  string `json:"reason"`
}

// Only generated raster images may be inserted after sanitization.
var publicationPolicy = bluemonday.NewPolicy().AllowElements("p", "blockquote", "ul", "ol", "li", "pre", "code", "em", "strong", "del", "s", "ins", "sup", "sub", "mark", "br", "hr", "table", "thead", "tbody", "tr", "td", "th", "h1", "h2", "h3", "h4", "h5", "h6", "b", "i", "u")

func (d *ManuscriptDraft) PublicationHTML() string {
	if !d.Complete || !d.Layout.valid() {
		return ""
	}
	l := d.Layout
	if d.images != nil {
		d.ImagesIncluded, d.ImagesOmitted, d.imageBytes = 0, 0, 0
		d.Warnings = slices.DeleteFunc(d.Warnings, func(w PublicationWarning) bool { return w.Reason == "media" })
	}
	if l.Paper == "" {
		l.Paper = "A4"
	}
	if l.Font == "" {
		l.Font = "serif"
	}
	if l.Size == 0 {
		l.Size = 12
	}
	if l.Spacing == 0 {
		l.Spacing = 150
	}
	if l.Margin == 0 {
		l.Margin = 20
	}
	var out, toc, sections strings.Builder
	escape := html.EscapeString
	fmt.Fprintf(&out, `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'"><title>%s</title>
<style>@page{size:%s;margin:%dmm}body{color:#181817;background:white;font:%dpt/%d%% %s;overflow-wrap:anywhere;margin:0}
@media screen{body{max-width:70ch;margin:auto;padding:6%%}} h1,h2,h3{line-height:1.24;break-after:avoid}
p{orphans:3;widows:3}img{max-width:100%%;max-height:80vh;height:auto;break-inside:avoid}pre{white-space:pre-wrap}blockquote{margin-inline:1em}table{border-collapse:collapse}td,th{padding:.3em;border:1px solid #aaa}
a{color:inherit}footer{border-top:1px solid #888;margin-top:2em;font-size:.9em}section{break-before:%s}</style></head><body><h1>%s</h1>`,
		escape(d.Title), l.Paper, l.Margin, l.Size, l.Spacing, l.Font, map[bool]string{true: "page", false: "auto"}[l.Breaks], escape(d.Title))
	if l.Byline != "" {
		out.WriteString("<p>" + escape(l.Byline) + "</p>")
	}
	bib := d.bibliography()
	for i, p := range d.Sections {
		if p.Exclude {
			continue
		}
		fmt.Fprintf(&sections, `<section id="part-%d">`, i)
		if p.Heading != "" {
			fmt.Fprintf(&toc, `<li><a href="#part-%d">%s</a></li>`, i, escape(p.Heading))
			sections.WriteString("<h2>" + escape(p.Heading) + "</h2>")
		}
		content := MarkdownToMarkdownStrHTML(p.Markdown)
		if d.images == nil {
			sections.WriteString(publicationPolicy.Sanitize(content))
		} else {
			sections.WriteString(d.illustrate(p.ID, content))
		}
		if p.Citation != "" {
			if l.References {
				key := "free:" + p.Citation
				bib.labels[key] = p.Citation
				n := bib.number(key)
				fmt.Fprintf(&sections, `<sup><a href="#ref-%d">[%d]</a></sup>`, n, n)
			} else {
				sections.WriteString("<blockquote>" + escape(p.Citation) + "</blockquote>")
			}
		}
		for _, cite := range p.Citations {
			if l.References {
				n := bib.number(cite.Source)
				fmt.Fprintf(&sections, `<sup><a href="#ref-%d">[%d]%s</a></sup> `, n, n, escape(cite.suffix()))
			} else {
				sections.WriteString("<blockquote>" + escape(bib.labels[cite.Source]+cite.suffix()) + "</blockquote>")
			}
		}
		sections.WriteString("</section>")
	}
	if l.Contents && toc.Len() > 0 {
		out.WriteString("<nav><ol>" + toc.String() + "</ol></nav>")
	}
	out.WriteString(sections.String())
	if len(bib.refs) > 0 {
		out.WriteString("<footer><ol>")
		for i, ref := range bib.refs {
			fmt.Fprintf(&out, `<li id="ref-%d">%s</li>`, i+1, escape(ref))
		}
		out.WriteString("</ol></footer>")
	}
	return out.String() + "</body></html>"
}
