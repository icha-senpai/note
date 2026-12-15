// Scribli contributors. SPDX-License-Identifier: AGPL-3.0-or-later
package model

import (
	"archive/zip"
	"context"
	"crypto/md5"
	"encoding/base64"
	"encoding/csv"
	"encoding/xml"
	"errors"
	"fmt"
	"html"
	"io"
	"mime"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"unicode/utf8"

	"github.com/icha-senpai/note/inkwell/filesys"
	"github.com/icha-senpai/note/inkwell/treenode"
	"github.com/icha-senpai/note/inkwell/util"
	"github.com/icha-senpai/note/third_party/forks/gulu"
)

type notebookExport struct {
	tables []archiveTable
	root   string
	name   string
	cards  map[string]ankiEntry
}

type archiveTable struct {
	parent  string
	name    string
	digest  string
	headers []string
}

// Bind every native conversion to the reviewed archive bytes. Unmappable CSV
// files remain editable document tables with their source attachments.
func (v *obsidianVaultContext) planTables() error {
	keys := make([]string, 0, len(v.Assets))
	for key := range v.Assets {
		if strings.HasSuffix(key, ".csv") {
			keys = append(keys, key)
		}
	}
	sort.Strings(keys)
	for _, key := range keys {
		doc := v.DocsByRel[key]
		if doc == nil {
			continue
		}
		src := v.Assets[key].Source
		if src.Size > transferSize {
			v.Analysis.Warnings = append(v.Analysis.Warnings, src.RelPath)
			continue
		}
		raw, e := readStableObsidianFile(src)
		if e != nil {
			return e
		}
		q := TableImport{Format: "csv", Data: string(raw), Inspect: true}
		out := &ImportSummary{}
		if _, _, e = q.prepare("", out); e != nil || len(out.Columns) > 127 || out.Rows*(len(out.Columns)+1) > 10000 {
			v.Analysis.Warnings = append(v.Analysis.Warnings, src.RelPath)
			continue
		}
		valid := true
		for _, c := range out.Columns {
			if len(c.Name) > 160 || c.Type == "skip" {
				valid = false
			}
		}
		records, e := (&DatabaseTransfer{Data: out.CSV, Format: "csv"}).parse()
		if e != nil {
			valid = false
		}
		for _, r := range records {
			for _, s := range r {
				if len(s) > 65536 {
					valid = false
				}
			}
		}
		if !valid {
			v.Analysis.Warnings = append(v.Analysis.Warnings, src.RelPath)
			continue
		}
		name := strings.TrimSuffix(doc.Title, filepath.Ext(doc.Title))
		if len(name) > 140 || !validKitTitle(name) {
			name = fmt.Sprintf("Table %d", len(v.Export.tables)+1)
		}
		for _, prev := range v.Export.tables {
			if strings.EqualFold(prev.name, name) {
				name += fmt.Sprintf(" %d", len(v.Export.tables)+1)
			}
		}
		v.Export.tables = append(v.Export.tables, archiveTable{key, name, resourceHash(raw), out.Headers})
		v.Analysis.Tables = append(v.Analysis.Tables, fmt.Sprintf("%s (%d, %d)", name, out.Rows, out.Duplicates))
	}
	return nil
}

func (v *obsidianVaultContext) installTables(box string) error {
	engine := util.NewStdLute()
	for _, t := range v.Export.tables {
		// Mount queues indexing. Publish the actual parent tree before asking
		// the normal reviewed kit path to resolve it.
		parent := v.DocsByRel[t.parent]
		if treenode.GetBlockTreeInBox(parent.ID, box) == nil {
			tree, e := filesys.LoadTree(box, parent.TargetPath, engine)
			if e != nil {
				return e
			}
			if tree.ID != parent.ID {
				return errors.New("archive parent changed")
			}
			tree.HPath = parent.HPath
			treenode.UpsertBlockTree(tree)
		}
		raw, e := readStableObsidianFile(v.Assets[t.parent].Source)
		if e != nil || resourceHash(raw) != t.digest {
			return errors.New("archive table changed after review")
		}
		q := &TableImport{Format: "csv", Data: string(raw), AllowDuplicate: true, GenerateTitles: true}
		for _, name := range t.headers {
			q.Columns = append(q.Columns, ImportColumn{Name: name, Type: "text"})
		}
		req := KnowledgeRequest{Notebook: box, Action: "preview_kit", Kit: &KitRequest{NewDocument: t.name, ParentID: v.DocsByRel[t.parent].ID, Import: q}}
		result, e := Knowledge(req, "local-ui")
		if e != nil {
			return e
		}
		req.Action, req.Revision, req.Plan = "apply_kit", result.Revision, result.Kit.Plan
		if _, e = Knowledge(req, "local-ui"); e != nil {
			return e
		}
	}
	return nil
}

func prepareNotebookExport(ctx context.Context, source string) (ret *notebookExport, err error) {
	source, err = filepath.Abs(source)
	if err != nil {
		return nil, err
	}
	info, err := os.Lstat(source)
	if err != nil {
		return nil, err
	}
	if info.IsDir() {
		return nil, nil
	}
	if !info.Mode().IsRegular() || util.IsSymlinkPath(source) || util.IsSensitivePath(source) || gulu.File.IsSubPath(util.WorkspaceDir, source) || info.Size() > 2<<30 {
		return nil, errors.New("choose an external notebook export up to 2 GiB")
	}
	root, err := os.MkdirTemp("", "scribli-notebook-")
	if err != nil {
		return nil, err
	}
	defer func() {
		if err != nil {
			os.RemoveAll(root)
		}
	}()
	if err = os.Mkdir(filepath.Join(root, ".obsidian"), 0700); err != nil {
		return nil, err
	}
	ext := filepath.Ext(source)
	ret = &notebookExport{root: root, name: strings.TrimSuffix(filepath.Base(source), ext)}
	switch strings.ToLower(ext) {
	case ".enex":
		err = readEvernote(ctx, source, root)
	case ".zip":
		err = readNotebookZip(ctx, source, root)
	case ".html", ".htm":
		if info.Size() > 32<<20 {
			return nil, errors.New("HTML export exceeds 32 MiB")
		}
		err = convertExportHTML(source, filepath.Join(root, ret.name+".md"))
	case ".apkg":
		ret.cards, err = readAnki(ctx, source, root)
	default:
		return nil, errors.New("choose a ZIP, HTML, ENEX or APKG export")
	}
	if err != nil {
		return nil, err
	}
	return ret, nil
}

func writeExportFile(file string, r io.Reader, limit int64) error {
	if err := os.MkdirAll(filepath.Dir(file), 0700); err != nil {
		return err
	}
	f, err := os.OpenFile(file, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	n, err := io.Copy(f, io.LimitReader(r, limit+1))
	closeErr := f.Close()
	if err != nil {
		return err
	}
	if n > limit {
		return errors.New("export entry too large")
	}
	return closeErr
}

func convertExportHTML(input, output string) error {
	raw, err := os.ReadFile(input)
	if err != nil {
		return err
	}
	if !utf8.Valid(raw) {
		return errors.New("expected UTF-8 HTML")
	}
	md, err := util.NewStdLute().HTML2Markdown(string(raw))
	if err != nil {
		return err
	}
	return writeExportFile(output, strings.NewReader(md), 32<<20)
}

func readNotebookZip(ctx context.Context, source, root string) error {
	z, err := zip.OpenReader(source)
	if err != nil {
		return err
	}
	defer z.Close()
	if len(z.File) > 50000 {
		return errors.New("more than 50000 entries")
	}
	var total uint64
	for _, f := range z.File {
		if err = ctx.Err(); err != nil {
			return err
		}
		name := strings.ReplaceAll(f.Name, "\\", "/")
		if !filepath.IsLocal(name) || strings.Contains(name, ":") || strings.Contains("/"+name+"/", "/../") || !utf8.ValidString(name) {
			return errors.New("invalid archive path")
		}
		if f.FileInfo().IsDir() || strings.HasPrefix(name, "__MACOSX/") {
			continue
		}
		if !f.Mode().IsRegular() || f.UncompressedSize64 > 512<<20 {
			return errors.New("invalid archive member or entry over 512 MiB")
		}
		total += f.UncompressedSize64
		if total > 2<<30 {
			return errors.New("expanded archive exceeds 2 GiB")
		}
		dst := filepath.Join(root, filepath.FromSlash(name))
		ext := filepath.Ext(dst)
		if f.UncompressedSize64 > 32<<20 && (strings.EqualFold(ext, ".md") || strings.EqualFold(ext, ".html") || strings.EqualFold(ext, ".htm")) {
			return errors.New("document exceeds 32 MiB")
		}
		reader, e := f.Open()
		if e != nil {
			return e
		}
		e = writeExportFile(dst, reader, int64(f.UncompressedSize64))
		reader.Close()
		if e != nil {
			return e
		}
		switch strings.ToLower(ext) {
		case ".html", ".htm":
			if err = convertExportHTML(dst, strings.TrimSuffix(dst, ext)+".md"); err != nil {
				return err
			}
		case ".csv":
			if err = exportCSVPage(dst); err != nil {
				return err
			}
		}
	}
	return nil
}

// Notion's CSV export may have associated Markdown pages. Keep the exact CSV
// as an asset and give its rows an editable Markdown table alongside them.
func exportCSVPage(file string) error {
	f, err := os.Open(file)
	if err != nil {
		return err
	}
	defer f.Close()
	r := csv.NewReader(f)
	var text strings.Builder
	text.WriteString("[CSV](" + url.PathEscape(filepath.Base(file)) + ")\n\n")
	for i := 0; ; i++ {
		row, e := r.Read()
		if e == io.EOF {
			break
		}
		if e != nil {
			return e
		}
		for _, cell := range row {
			text.WriteString("| " + strings.NewReplacer("|", `\|`, "\n", "<br>").Replace(cell) + " ")
		}
		text.WriteString("|\n")
		if i == 0 {
			text.WriteString(strings.Repeat("| --- ", len(row)) + "|\n")
		}
		if text.Len() > 32<<20 {
			return errors.New("CSV page exceeds 32 MiB")
		}
	}
	return writeExportFile(file+".md", strings.NewReader(text.String()), 32<<20)
}

var enMedia = regexp.MustCompile(`(?i)<en-media\b[^>]*\bhash=["']([0-9a-f]{32})["'][^>]*>`)
var enTodo = regexp.MustCompile(`(?i)<en-todo\b[^>]*>`)

func readEvernote(ctx context.Context, source, root string) error {
	f, err := os.Open(source)
	if err != nil {
		return err
	}
	defer f.Close()
	dec := xml.NewDecoder(f)
	count := 0
	for {
		if err = ctx.Err(); err != nil {
			return err
		}
		tok, e := dec.Token()
		if e == io.EOF {
			break
		}
		if e != nil {
			return e
		}
		start, ok := tok.(xml.StartElement)
		if !ok || start.Name.Local != "note" {
			continue
		}
		var n struct {
			Title     string   `xml:"title"`
			Content   string   `xml:"content"`
			Tags      []string `xml:"tag"`
			Created   string   `xml:"created"`
			Updated   string   `xml:"updated"`
			URL       string   `xml:"note-attributes>source-url"`
			Resources []struct {
				Data string `xml:"data"`
				Mime string `xml:"mime"`
				Name string `xml:"resource-attributes>file-name"`
			} `xml:"resource"`
		}
		if err = dec.DecodeElement(&n, &start); err != nil {
			return err
		}
		count++
		if count > 50000 {
			return errors.New("too many notes")
		}
		files := map[string]string{}
		for j, a := range n.Resources {
			name := util.FilterUploadFileName(filepath.Base(a.Name))
			if name == "" || name == "." {
				name = "attachment"
				if exts, _ := mime.ExtensionsByType(a.Mime); len(exts) > 0 {
					name += exts[0]
				}
			}
			name = fmt.Sprintf("media/%d-%d-%s", count, j, name)
			h := md5.New() // ENEX uses the resource MD5 as its media identifier.
			r := base64.NewDecoder(base64.StdEncoding, strings.NewReader(strings.TrimSpace(a.Data)))
			if err = writeExportFile(filepath.Join(root, name), io.TeeReader(r, h), 512<<20); err != nil {
				return err
			}
			link := strings.ReplaceAll(url.PathEscape(name), "%2F", "/")
			files[fmt.Sprintf("%x", h.Sum(nil))] = link
		}
		missing := false
		content := enMedia.ReplaceAllStringFunc(n.Content, func(tag string) string {
			k := strings.ToLower(enMedia.FindStringSubmatch(tag)[1])
			src := files[k]
			if src == "" {
				missing = true
				return ""
			}
			if strings.Contains(tag, "image/") {
				return `<img src="` + src + `">`
			}
			return `<a href="` + src + `">` + html.EscapeString(filepath.Base(src)) + `</a>`
		})
		if missing {
			return fmt.Errorf("missing attachment in note %d", count)
		}
		content = enTodo.ReplaceAllStringFunc(content, func(s string) string {
			if strings.Contains(s, "true") {
				return "SCRIBLICHECKED "
			}
			return "SCRIBLIUNCHECKED "
		})
		content = strings.ReplaceAll(strings.ReplaceAll(content, "<en-note", "<div"), "</en-note>", "</div>")
		md, e := util.NewStdLute().HTML2Markdown(content)
		if e != nil {
			return e
		}
		md = strings.NewReplacer("SCRIBLICHECKED ", "- [x] ", "SCRIBLIUNCHECKED ", "- [ ] ").Replace(md)
		for _, tag := range n.Tags {
			md += "\n\n#" + tag + "#"
		}
		md += "\n\n" + n.Created + " / " + n.Updated + "\n\n" + n.URL
		for _, link := range files {
			if !strings.Contains(md, link) {
				md += "\n\n[Attachment](" + link + ")"
			}
		}
		name := util.FilterUploadFileName(n.Title)
		if name == "" {
			name = "Note"
		}
		file := filepath.Join(root, name+".md")
		if _, e := os.Stat(file); e == nil {
			file = filepath.Join(root, fmt.Sprintf("%s (%d).md", name, count))
		}
		if err = writeExportFile(file, strings.NewReader(md), 32<<20); err != nil {
			return err
		}
	}
	if count == 0 {
		return errors.New("no ENEX notes")
	}
	return nil
}
