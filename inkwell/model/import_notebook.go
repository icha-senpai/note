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
	"time"
	"unicode/utf8"

	"github.com/icha-senpai/note/inkwell/filesys"
	"github.com/icha-senpai/note/inkwell/treenode"
	"github.com/icha-senpai/note/inkwell/util"
	"github.com/icha-senpai/note/third_party/forks/gulu"
	"gopkg.in/yaml.v3"
)

type notebookExport struct {
	layouts             map[string]oneNoteLayout
	onePages            map[string]string
	oneWarnings         int
	evernote            map[string]string
	evernoteBooks       []string
	resourceNames       map[string]string
	recognitionWarnings int
	evernoteNotes       int
	protected           int
	boards              []KitRequest
	source              string
	digest              string
	linked              *TableImport
	tables              []archiveTable
	root                string
	name                string
	cards               map[string]ankiEntry
}

type archiveTable struct {
	view     *notionProjection
	viewData string
	parent   string
	name     string
	digest   string
	headers  []string
	columns  []ImportColumn
}

func (t archiveTable) sourceData(raw []byte) string {
	if t.viewData != "" {
		return t.viewData
	}
	return string(raw)
}

type notionProjection struct {
	field   string
	columns []string
}

// Bind every native conversion to the reviewed archive bytes. Unmappable CSV
// files remain editable document tables with their source attachments.
func (v *obsidianVaultContext) planTables() error {
	if err := v.planTrelloBoards(); err != nil {
		return err
	}
	keys := make([]string, 0, len(v.Assets))
	for key := range v.Assets {
		if strings.HasSuffix(key, ".csv") {
			keys = append(keys, key)
		}
	}
	sort.Strings(keys)
	for _, key := range keys {
		// The companion CSV is a filtered view of the full Notion export.
		// Preserve both source files but install the full record set only once.
		stem := strings.TrimSuffix(key, ".csv")
		if notionID(filepath.Base(stem)) != "" && v.Assets[stem+"_all.csv"] != nil {
			continue
		}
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
		if stem := strings.TrimSuffix(name, "_all"); notionID(stem) != "" {
			name = strings.TrimSpace(notionSuffix.ReplaceAllString(stem, ""))
		}
		if len(name) > 140 || !validKitTitle(name) {
			name = fmt.Sprintf("Table %d", len(v.Export.tables)+1)
		}
		base := name
		for suffix := 2; ; suffix++ {
			used := v.hasBoardName(name)
			for _, prev := range v.Export.tables {
				if strings.EqualFold(prev.name, name) {
					used = true
					break
				}
			}
			if !used {
				break
			}
			name = fmt.Sprintf("%s (%d)", base, suffix)
		}
		// Do not turn an arbitrary first numeric column into the title.
		for i, c := range out.Columns {
			if c.Type == "title" && !strings.EqualFold(c.Name, "name") && !strings.EqualFold(c.Name, "title") {
				out.Columns[i].Type = inferImportColumn(records[1:], i)
			}
		}
		table := archiveTable{parent: key, name: name, digest: resourceHash(raw), headers: out.Headers, columns: out.Columns}
		if err := v.planNotionView(&table, records, raw); err != nil {
			v.Analysis.Warnings = append(v.Analysis.Warnings, fmt.Sprintf("%s: kept exported view as CSV and Markdown only: %v", name, err))
		}
		v.Export.tables = append(v.Export.tables, table)
		v.Analysis.Tables = append(v.Analysis.Tables, fmt.Sprintf("%s (%d, %d)", name, out.Rows, out.Duplicates))
	}
	return v.planNotionTables()
}

func (v *obsidianVaultContext) installTables(box string) error {
	for i := range v.Export.boards {
		if err := installArchiveKit(box, &v.Export.boards[i]); err != nil {
			return err
		}
	}
	if v.Export.linked != nil {
		for _, t := range v.Export.tables {
			raw, e := readStableObsidianFile(v.Assets[t.parent].Source)
			if e != nil || resourceHash(raw) != t.digest {
				return errors.New("archive table changed after review")
			}
		}
		return installArchiveKit(box, &KitRequest{NewDocument: "Linked tables", Import: v.Export.linked})
	}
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
		q := &TableImport{Format: "csv", Data: t.sourceData(raw), AllowDuplicate: true, GenerateTitles: true, Columns: t.columns, notionView: t.view}
		for _, c := range t.columns {
			if c.Type == "title" {
				q.GenerateTitles = false
			}
		}
		if err := installArchiveKit(box, &KitRequest{NewDocument: t.name, ParentID: parent.ID, Import: q}); err != nil {
			return err
		}
	}
	return nil
}

func installArchiveKit(box string, kit *KitRequest) error {
	req := KnowledgeRequest{Notebook: box, Action: "preview_kit", Kit: kit}
	result, e := Knowledge(req, "local-ui")
	if e != nil {
		return e
	}
	req.Action, req.Revision, req.Plan = "apply_kit", result.Revision, result.Kit.Plan
	if _, e = Knowledge(req, "local-ui"); e != nil {
		return e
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
	// Keep reviewed sources under the active-import cleanup guard, separate
	// from the per-task directory rebuilt when document conversion starts.
	staging := filepath.Join(util.TempDir, "import", "obsidian")
	if err = os.MkdirAll(staging, 0700); err != nil {
		return nil, err
	}
	root, err := os.MkdirTemp(staging, "src-")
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
	digest, err := migrationDigest(ctx, source, info.Size())
	if err != nil {
		return nil, err
	}
	ret = &notebookExport{root: root, name: strings.TrimSuffix(filepath.Base(source), ext), source: source, digest: digest}
	switch strings.ToLower(ext) {
	case ".canvas":
		if info.Size() > 32<<20 {
			return nil, errors.New("Canvas board exceeds 32 MiB")
		}
		file, openErr := os.Open(source)
		if openErr != nil {
			return nil, openErr
		}
		defer file.Close()
		err = writeExportFile(filepath.Join(root, filepath.Base(source)), file, 32<<20)
	case ".one", ".onepkg":
		err = ret.readOneNote(ctx, source, root)
	case ".enex":
		err = ret.readEvernote(ctx, source, root)
	case ".zip":
		err = ret.readNotebookZip(ctx, source, root)
	case ".mht", ".mhtml":
		err = readWebArchive(ctx, source, root)
	case ".html", ".htm":
		if info.Size() > 32<<20 {
			return nil, errors.New("HTML export exceeds 32 MiB")
		}
		err = convertExportHTML(source, filepath.Join(root, ret.name+".md"))
	case ".apkg", ".colpkg":
		ret.cards, err = readAnki(ctx, source, root)
	default:
		return nil, errors.New("choose a ZIP, Canvas, OneNote, HTML, MHTML, ENEX, APKG or COLPKG export")
	}
	if err != nil {
		return nil, err
	}
	if err = ret.validate(ctx); err != nil {
		return nil, err
	}
	return ret, nil
}

func (e *notebookExport) validate(ctx context.Context) error {
	if e.source == "" {
		return nil
	}
	actual, err := migrationDigest(ctx, e.source, 2<<30)
	if err != nil {
		return err
	}
	if actual != e.digest {
		return errors.New("export changed after review")
	}
	return nil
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
	return (archivePage{name: filepath.Base(output), body: raw}).convert(filepath.Dir(output), nil)
}

func readNotebookZip(ctx context.Context, source, root string) error {
	return (&notebookExport{}).readNotebookZip(ctx, source, root)
}

func (export *notebookExport) readNotebookZip(ctx context.Context, source, root string) error {
	z, err := zip.OpenReader(source)
	if err != nil {
		return err
	}
	defer z.Close()
	if len(z.File) > 50000 {
		return errors.New("more than 50000 entries")
	}
	var total uint64
	var boards, books []string
	for _, f := range z.File {
		if err = ctx.Err(); err != nil {
			return err
		}
		name := strings.ReplaceAll(f.Name, "\\", "/")
		if !filepath.IsLocal(name) || strings.Contains(name, ":") || strings.Contains("/"+name+"/", "/../") || !utf8.ValidString(name) {
			return errors.New("invalid archive path")
		}
		// Windows Compress-Archive can mark a directory only by a trailing
		// backslash. Treating that entry as a file blocks its children.
		if strings.HasSuffix(name, "/") && f.UncompressedSize64 != 0 {
			return errors.New("unexpected data in archive directory")
		}
		if f.FileInfo().IsDir() || strings.HasSuffix(name, "/") || strings.HasPrefix(name, "__MACOSX/") {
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
		case ".enex":
			if !strings.HasPrefix(name, ".") && !strings.Contains(name, "/.") {
				books = append(books, dst)
			}
		case ".json":
			if f.UncompressedSize64 <= transferSize {
				boards = append(boards, dst)
			}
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
	// Convert after extraction so a generated notebook cannot overwrite or
	// silently absorb a same-named archive folder, regardless of ZIP order.
	sort.Strings(books)
	for _, file := range books {
		folder := strings.TrimSuffix(file, filepath.Ext(file))
		if strings.HasSuffix(folder, ".") || strings.HasSuffix(folder, " ") || !filepath.IsLocal(filepath.Base(folder)) {
			return errors.New("invalid ENEX notebook name")
		}
		if err = os.Mkdir(folder, 0700); err != nil {
			return fmt.Errorf("cannot create ENEX notebook %q: %w", filepath.Base(folder), err)
		}
		rel, e := filepath.Rel(root, folder)
		if e != nil {
			return e
		}
		if err = export.readEvernoteBook(ctx, file, folder, filepath.ToSlash(rel)); err != nil {
			return fmt.Errorf("ENEX notebook %q: %w", rel, err)
		}
	}
	for _, file := range boards {
		if err = ctx.Err(); err != nil {
			return err
		}
		if err = stageTrelloBoard(file); err != nil {
			return err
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
var enProtected = regexp.MustCompile(`(?i)<en-crypt\b`)
var enProtectedSection = regexp.MustCompile(`(?is)<en-crypt\b[^>]*>.*?</en-crypt\s*>`)
var enGUID = regexp.MustCompile(`(?i)^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)

func evernoteLinkID(destination string) string {
	u, err := url.Parse(destination)
	if err != nil || u.User != nil || u.Fragment != "" {
		return ""
	}
	parts := strings.Split(strings.Trim(u.Path, "/"), "/")
	var id string
	switch {
	case u.Scheme == "evernote" && u.Host == "" && len(parts) == 5 && parts[0] == "view" && strings.EqualFold(parts[3], parts[4]):
		id = parts[3]
	case u.Scheme == "https" && (u.Host == "www.evernote.com" || u.Host == "evernote.com") && len(parts) == 5 && parts[0] == "shard" && parts[2] == "nl":
		id = parts[4]
	}
	if !enGUID.MatchString(id) {
		return ""
	}
	return strings.ToLower(id)
}

// ENEX recognition is a base64-encoded recoIndex. Each item is a single
// region with competing candidates, not a sequence of separate words.
func evernoteRecognition(encoded string) (string, error) {
	var index struct {
		XMLName xml.Name `xml:"recoIndex"`
		Items   []struct {
			Candidates []struct {
				Weight int    `xml:"w,attr"`
				Text   string `xml:",chardata"`
			} `xml:"t"`
		} `xml:"item"`
	}
	if len(encoded) > 8<<20 {
		return "", errors.New("recognition index too large")
	}
	dec := xml.NewDecoder(base64.NewDecoder(base64.StdEncoding, strings.NewReader(strings.TrimSpace(encoded))))
	if err := dec.Decode(&index); err != nil {
		return "", err
	}
	var words []string
	for _, item := range index.Items {
		best, score := "", -1
		for _, c := range item.Candidates {
			if value := strings.Join(strings.Fields(c.Text), " "); value != "" && c.Weight > score {
				best, score = value, c.Weight
			}
		}
		if best != "" {
			words = append(words, best)
		}
	}
	return strings.Join(words, " "), nil
}

func (export *notebookExport) readEvernote(ctx context.Context, source, root string) error {
	return export.readEvernoteBook(ctx, source, root, "")
}

func (export *notebookExport) readEvernoteBook(ctx context.Context, source, root, book string) error {
	f, err := os.Open(source)
	if err != nil {
		return err
	}
	defer f.Close()
	dec := xml.NewDecoder(f)
	if export.evernote == nil {
		export.evernote = map[string]string{}
	}
	if book != "" {
		export.evernoteBooks = append(export.evernoteBooks, book)
	}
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
			GUID      string   `xml:"guid"`
			Title     string   `xml:"title"`
			Content   string   `xml:"content"`
			Tags      []string `xml:"tag"`
			Created   string   `xml:"created"`
			Updated   string   `xml:"updated"`
			URL       string   `xml:"note-attributes>source-url"`
			Author    string   `xml:"note-attributes>author"`
			Source    string   `xml:"note-attributes>source-application"`
			Latitude  string   `xml:"note-attributes>latitude"`
			Longitude string   `xml:"note-attributes>longitude"`
			Reminder  string   `xml:"note-attributes>reminder-time"`
			Completed string   `xml:"note-attributes>reminder-done-time"`
			Order     string   `xml:"note-attributes>reminder-order"`
			Resources []struct {
				Recognition string `xml:"recognition"`
				Data        string `xml:"data"`
				Mime        string `xml:"mime"`
				Name        string `xml:"resource-attributes>file-name"`
			} `xml:"resource"`
		}
		if err = dec.DecodeElement(&n, &start); err != nil {
			return err
		}
		count++
		export.evernoteNotes++
		if export.evernoteNotes > 50000 {
			return errors.New("too many notes")
		}
		files := map[string]string{}
		var attachments, recognized []string
		for j, a := range n.Resources {
			if a.Recognition != "" {
				if text, recognitionErr := evernoteRecognition(a.Recognition); recognitionErr != nil {
					export.recognitionWarnings++
				} else if text != "" {
					recognized = append(recognized, text)
				}
			}
			name := util.FilterUploadFileName(filepath.Base(a.Name))
			if name == "" || name == "." {
				name = "attachment"
				if exts, _ := mime.ExtensionsByType(a.Mime); len(exts) > 0 {
					name += exts[0]
				}
			}
			// Resource names must not cause embedded files to be treated as
			// documents, databases or boards during the subsequent vault scan.
			name = fmt.Sprintf("media/%d-%d-%s", count, j, name)
			switch strings.ToLower(filepath.Ext(name)) {
			case ".md", ".csv", ".json", ".canvas":
				if export.resourceNames == nil {
					export.resourceNames = map[string]string{}
				}
				export.resourceNames[obsidianPathKey(filepath.Join(book, name+".bin"))] = filepath.Base(name)
				name += ".bin"
			}
			h := md5.New() // ENEX uses the resource MD5 as its media identifier.
			r := base64.NewDecoder(base64.StdEncoding, strings.NewReader(strings.TrimSpace(a.Data)))
			if err = writeExportFile(filepath.Join(root, name), io.TeeReader(r, h), 512<<20); err != nil {
				return err
			}
			link := strings.ReplaceAll(url.PathEscape(name), "%2F", "/")
			if book != "" {
				link = "./" + link
			}
			files[fmt.Sprintf("%x", h.Sum(nil))] = link
			attachments = append(attachments, link)
		}
		missing := false
		content := n.Content
		if enProtected.MatchString(content) {
			name := fmt.Sprintf("media/%d-protected.enml.txt", count)
			if err = writeExportFile(filepath.Join(root, name), strings.NewReader(content), 32<<20); err != nil {
				return err
			}
			export.protected++
			if book != "" {
				name = "./" + name
			}
			attachments = append(attachments, name)
			content = enProtectedSection.ReplaceAllString(content, "[Encrypted section: see original ENML attachment]")
			if enProtected.MatchString(content) {
				return fmt.Errorf("invalid encrypted section in note %d", count)
			}
		}
		content = enMedia.ReplaceAllStringFunc(content, func(tag string) string {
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
		for _, text := range recognized {
			content += "<p><strong>Recognized text:</strong> " + html.EscapeString(text) + "</p>"
		}
		md, e := util.NewStdLute().HTML2Markdown(content)
		if e != nil {
			return e
		}
		md = strings.NewReplacer("SCRIBLICHECKED ", "- [x] ", "SCRIBLIUNCHECKED ", "- [ ] ").Replace(md)
		for _, tag := range n.Tags {
			md += "\n\n#" + tag + "#"
		}
		md += "\n\n" + n.Created + " / " + n.Updated + "\n\n" + n.URL
		meta := map[string]any{}
		if book != "" {
			meta["Evernote notebook"] = filepath.Base(book)
			if stack := filepath.Dir(book); stack != "." {
				meta["Evernote stack"] = filepath.ToSlash(stack)
			}
		}
		if n.GUID != "" {
			meta["Evernote ID"] = n.GUID
		}
		if n.Title != "" {
			meta["Original title"] = n.Title
		}
		for key, value := range map[string]string{"Author": n.Author, "Source": n.Source, "Source URL": n.URL, "Latitude": n.Latitude, "Longitude": n.Longitude, "Reminder order": n.Order} {
			if value != "" {
				meta[key] = value
			}
		}
		for key, value := range map[string]string{"Created": n.Created, "Updated": n.Updated, "Reminder": n.Reminder, "Completed": n.Completed} {
			if value == "" {
				continue
			}
			if d, e := time.Parse("20060102T150405Z", value); e == nil {
				meta[key] = d
				if key == "Reminder" {
					meta["Reminder date"] = d
				}
			} else {
				meta[key] = value
			}
		}
		if n.Reminder != "" || n.Order != "" {
			meta["Done"] = n.Completed != ""
			status := " "
			if n.Completed != "" {
				status = "x"
			}
			md += "\n\n- [" + status + "] Reminder: " + n.Reminder
		}
		if len(n.Tags) > 0 {
			meta["Tags"] = n.Tags
		}
		if len(meta) > 0 {
			header, e := yaml.Marshal(meta)
			if e != nil {
				return e
			}
			md = "---\n" + string(header) + "---\n\n" + md
		}
		for _, link := range attachments {
			if !strings.Contains(md, link) {
				md += "\n\n[Attachment](" + link + ")"
			}
		}
		name := strings.Trim(util.FilterUploadFileName(n.Title), ". ")
		if name == "" {
			name = "Note"
		}
		file := filepath.Join(root, name+".md")
		for suffix := count; ; suffix++ {
			if _, e := os.Stat(file); os.IsNotExist(e) {
				break
			} else if e != nil {
				return e
			}
			file = filepath.Join(root, fmt.Sprintf("%s (%d).md", name, suffix))
		}
		if id := strings.ToLower(strings.TrimSpace(n.GUID)); enGUID.MatchString(id) {
			if _, exists := export.evernote[id]; exists {
				export.evernote[id] = ""
			} else {
				export.evernote[id] = filepath.ToSlash(filepath.Join(book, strings.TrimSuffix(filepath.Base(file), ".md")))
			}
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
