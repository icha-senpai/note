// Scribli contributors. SPDX-License-Identifier: AGPL-3.0-or-later
package model

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/icha-senpai/note/inkwell/util"
	"github.com/icha-senpai/note/third_party/forks/lute/ast"
)

type oneNoteRecord struct {
	Regions                             []oneNoteRegion
	PageID                              string
	Warnings                            int
	Asset, Title, Section, HTML, Author string
	Size, Created, Updated              int64
	Level                               int
}

type oneNoteLayout struct {
	title   string
	regions []oneNoteRegion
}

type oneNoteRegion struct {
	Ink                 bool
	drawing             *CanvasInk
	Start, End          int
	X, Y, Width, Height float64
	markdown            string
}

func (e *notebookExport) layout(r oneNoteRecord, root string) (string, error) {
	if len(r.Regions) == 0 || len(r.Regions) == 1 && !r.Regions[0].Ink {
		return "", nil
	}
	if len(r.Regions) > 1000 {
		e.oneWarnings++
		return "", nil
	}
	var regions []oneNoteRegion
	last := 0
	for _, region := range r.Regions {
		if region.Start < last || region.Start >= region.End || region.End > len(r.HTML) {
			return "", errors.New("invalid OneNote layout range")
		}
		last = region.End
		p := archivePage{body: []byte(r.HTML[region.Start:region.End])}
		md, err := p.markdown(root, nil)
		if err != nil {
			return "", err
		}
		region.markdown = strings.TrimSpace(md)
		if region.Ink {
			match := oneNoteMedia.FindStringSubmatch(md)
			if len(match) != 2 || filepath.Ext(match[1]) != ".svg" {
				return "", errors.New("missing OneNote ink image")
			}
			region.drawing, err = readOneNoteInk(filepath.Join(root, match[1]))
			if err != nil {
				return "", err
			}
			if region.drawing == nil {
				e.oneWarnings++
			}
		}
		if region.markdown != "" {
			regions = append(regions, region)
		}
	}
	if len(regions) == 0 || len(regions) == 1 && regions[0].drawing == nil {
		return "", nil
	}
	if e.layouts == nil {
		e.layouts = map[string]oneNoteLayout{}
	}
	id := ast.NewNodeID()
	e.layouts[id] = oneNoteLayout{oneNoteName(r.Title), regions}
	return "\n\n```scribli-canvas\n" + id + "\n```\n", nil
}

var oneNoteMedia = regexp.MustCompile(`\]\((media/one-[0-9]+\.[a-z0-9]+)\)`)

func (v *obsidianVaultContext) installImportedLayouts(receipt *NotebookImportReceipt) error {
	for id, data := range v.canvasData {
		if err := receipt.installCanvas(id, data); err != nil {
			return err
		}
	}
	if v.Export == nil {
		return nil
	}
	for id, layout := range v.Export.layouts {
		title := layout.title
		var nodes []map[string]any
		for _, region := range layout.regions {
			text := oneNoteMedia.ReplaceAllStringFunc(region.markdown, func(match string) string {
				if a := v.ImportAssets[obsidianPathKey(match[2:len(match)-1])]; a != nil {
					return "](assets/" + a.FinalName + ")"
				}
				return match
			})
			width, height := region.Width, region.Height
			if width <= 0 || width > 8000 {
				width = 420
			}
			if height > 8000 {
				height = 0
			}
			node := map[string]any{"id": ast.NewNodeID(), "type": "text", "text": text, "x": region.X, "y": region.Y, "width": max(100, width), "height": max(60, height)}
			if strings.HasPrefix(text, "![") && strings.Count(text, "](") == 1 && strings.HasSuffix(text, ")") {
				if _, file, ok := strings.Cut(text, "](assets/"); ok {
					node["type"] = "file"
					node["file"] = "assets/" + strings.TrimSuffix(file, ")")
					if region.drawing != nil {
						node["scribli"] = map[string]any{"kind": "ink", "ink": region.drawing}
						node["height"] = max(150, height+42)
						node["width"] = max(240, width)
					} else {
						node["scribli"] = map[string]string{"kind": "asset", "assetPath": node["file"].(string)}
					}
					delete(node, "text")
				}
			}
			if node["type"] == "text" {
				node["height"] = max(height, float64(min(2400, 100+22*(strings.Count(text, "\n")+len(text)/50))))
			}
			nodes = append(nodes, node)
		}
		now := time.Now().UTC().Format(time.RFC3339)
		data, err := json.Marshal(map[string]any{"nodes": nodes, "edges": []any{}, "scribli": map[string]string{"id": id, "title": title, "format": "json-canvas", "created": now, "updated": now}})
		if err != nil {
			return err
		}
		if err = receipt.installCanvas(id, data); err != nil {
			return err
		}
	}
	return nil
}

var oneNoteGUID = regexp.MustCompile(`(?i)^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)

func oneNoteID(s string) string {
	if strings.HasPrefix(s, "{") && strings.HasSuffix(s, "}") {
		s = s[1 : len(s)-1]
	}
	if !oneNoteGUID.MatchString(s) || s == "00000000-0000-0000-0000-000000000000" {
		return ""
	}
	return strings.ToLower(s)
}

func oneNoteLinkID(dest string) string {
	u, err := url.Parse(dest)
	if err != nil || u.User != nil {
		return ""
	}
	switch u.Scheme {
	case "onenote":
		var id string
		for _, part := range strings.Split(u.Fragment, "&") {
			key, val, ok := strings.Cut(part, "=")
			if !ok || !strings.EqualFold(key, "page-id") {
				continue
			}
			if id != "" || oneNoteID(val) == "" {
				return ""
			}
			id = oneNoteID(val)
		}
		return id
	case "https":
		if !strings.EqualFold(u.Host, "onedrive.live.com") || !strings.EqualFold(u.Path, "/edit.aspx") {
			return ""
		}
		qs, e := url.ParseQuery(u.RawQuery)
		if e != nil || len(qs["wd"]) != 1 {
			return ""
		}
		wd := qs.Get("wd")
		if !strings.HasPrefix(wd, "target(") || !strings.HasSuffix(wd, ")") {
			return ""
		}
		parts := strings.Split(strings.TrimSuffix(strings.TrimSuffix(wd, ")"), "/"), "|")
		if len(parts) == 3 && strings.Contains(parts[1], "/") {
			return oneNoteID(parts[2])
		}
	}
	return ""
}

func (e *notebookExport) readOneNote(ctx context.Context, source, root string) error {
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	helper := filepath.Join(filepath.Dir(exe), "scribli-onenote.exe")
	if st, e := os.Lstat(helper); e != nil || !st.Mode().IsRegular() || util.IsSymlinkPath(helper) {
		return errors.New("this build does not include the Scribli OneNote reader")
	}
	work, err := os.MkdirTemp(filepath.Dir(root), "one-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(work)
	ctx, cancel := context.WithTimeout(ctx, 3*time.Minute)
	defer cancel()
	cmd := exec.CommandContext(ctx, helper, source)
	cmd.Dir = work
	out, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	if err = cmd.Start(); err != nil {
		return err
	}
	err = e.stageOneNote(ctx, out, work, root, strings.EqualFold(filepath.Ext(source), ".onepkg"))
	if err != nil {
		cancel()
	}
	waitErr := cmd.Wait()
	if err != nil {
		return err
	}
	if ctx.Err() != nil {
		return ctx.Err()
	}
	if waitErr != nil {
		return errors.New("unable to read OneNote export; check for encrypted, damaged or unsupported sections")
	}
	return nil
}

func oneNoteName(value string) string {
	name := strings.Trim(util.FilterUploadFileName(strings.Join(strings.Fields(value), " ")), ". ")
	runes := []rune(name)
	name = string(runes[:min(64, len(runes))])
	if !filepath.IsLocal(name) || name == "." || strings.ContainsAny(name, `:/\`) {
		return "Untitled"
	}
	return name
}

func (e *notebookExport) stageOneNote(ctx context.Context, out io.Reader, work, root string, pkg bool) error {
	scan := bufio.NewScanner(out)
	scan.Buffer(make([]byte, 64<<10), 80<<20)
	pages, assets := 0, 0
	section, folder := "", ""
	var parents []string
	used := map[string]bool{"media": true}
	groups := map[string]string{}
	e.onePages = map[string]string{}
	unique := func(base string) string {
		name := base
		for i := 2; used[strings.ToLower(name)]; i++ {
			name = fmt.Sprintf("%s (%d)", base, i)
		}
		used[strings.ToLower(name)] = true
		return name
	}
	for scan.Scan() {
		if err := ctx.Err(); err != nil {
			return err
		}
		var r oneNoteRecord
		if err := json.Unmarshal(scan.Bytes(), &r); err != nil {
			return err
		}
		if r.Warnings > 0 {
			e.oneWarnings += r.Warnings
			continue
		}
		if r.Asset != "" {
			assets++
			ext := filepath.Ext(r.Asset)
			if assets > 50000 || len(ext) < 2 || len(ext) > 8 || strings.ContainsAny(ext, `:/\`) || r.Asset != fmt.Sprintf("media/one-%d%s", assets, ext) {
				return errors.New("invalid OneNote asset")
			}
			from := filepath.Join(work, strconv.Itoa(assets))
			info, err := os.Lstat(from)
			if err != nil || !info.Mode().IsRegular() || info.Size() != r.Size || r.Size > 256<<20 {
				return errors.New("missing OneNote attachment")
			}
			if err = os.MkdirAll(filepath.Join(root, "media"), 0700); err != nil {
				return err
			}
			if err = os.Rename(from, filepath.Join(root, r.Asset)); err != nil {
				return err
			}
			continue
		}
		pages++
		e.oneWarnings += strings.Count(r.HTML, "[Unsupported ") + strings.Count(r.HTML, "[Image not embedded in source]")
		if pages > 10000 || r.Section == "" || len(r.HTML) > 32<<20 {
			return errors.New("invalid OneNote page or limit exceeded")
		}
		if section != r.Section {
			section = r.Section
			folder = ""
			if pkg {
				parts := strings.Split(strings.ReplaceAll(section, `\`, "/"), "/")
				if len(parts) > 10 {
					return errors.New("OneNote section group depth exceeds limit")
				}
				for i, part := range parts {
					if part == "" || part == "." || part == ".." {
						return errors.New("invalid OneNote section path")
					}
					key := strings.Join(parts[:i+1], "/")
					if i == len(parts)-1 {
						part = strings.TrimSuffix(part, filepath.Ext(part))
					}
					if groups[key] == "" {
						groups[key] = unique(filepath.Join(folder, oneNoteName(part)))
					}
					folder = groups[key]
				}
			}
			parents = nil
		}
		parents = parents[:min(max(r.Level-1, 0), len(parents), 8)]
		parent := folder
		if len(parents) > 0 {
			parent = parents[len(parents)-1]
		}
		stem := unique(filepath.Join(parent, oneNoteName(r.Title)))
		id := oneNoteID(r.PageID)
		if id != "" {
			if _, duplicate := e.onePages[id]; duplicate {
				e.onePages[id] = ""
				e.oneWarnings++
			} else {
				e.onePages[id] = filepath.ToSlash(stem)
			}
		}
		parents = append(parents, stem)
		prefix := ""
		if parent != "" {
			prefix = strings.Repeat("../", strings.Count(filepath.ToSlash(parent), "/")+1)
		}
		body := strings.ReplaceAll(r.HTML, `="media/one-`, `="`+prefix+`media/one-`)
		page := archivePage{name: stem + ".md", body: []byte(body)}
		md, err := page.markdown(root, nil)
		if err != nil {
			return err
		}
		layout, err := e.layout(r, root)
		if err != nil {
			return err
		}
		md += layout
		meta := map[string]string{"OneNote section": section}
		if id != "" {
			meta["OneNote page ID"] = id
		}
		if r.Author != "" {
			meta["Author"] = r.Author
		}
		for k, v := range map[string]int64{"Created": r.Created, "Updated": r.Updated} {
			if v > 0 {
				meta[k] = time.Unix(v, 0).UTC().Format(time.RFC3339)
			}
		}
		header, _ := json.Marshal(meta)
		if err = writeExportFile(filepath.Join(root, page.name), strings.NewReader("---\n"+string(header)+"\n---\n\n"+md), 32<<20); err != nil {
			return err
		}
	}
	if err := scan.Err(); err != nil {
		return err
	}
	if pages == 0 {
		return errors.New("no readable OneNote pages; check for encrypted or unsupported sections")
	}
	return nil
}
