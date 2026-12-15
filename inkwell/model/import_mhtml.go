// Scribli contributors. SPDX-License-Identifier: AGPL-3.0-or-later
package model

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"mime"
	"mime/multipart"
	"mime/quotedprintable"
	"net/mail"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"strings"
	"unicode/utf8"

	"github.com/icha-senpai/note/inkwell/util"
	"golang.org/x/net/html"
	"golang.org/x/net/html/charset"
)

type archivePage struct {
	name    string
	base    *url.URL
	body    []byte
	charset string
}

// Content-Location is an identifier inside this export, never a path to open.
func readWebArchive(ctx context.Context, source, root string) error {
	f, err := os.Open(source)
	if err != nil {
		return err
	}
	defer f.Close()
	msg, err := mail.ReadMessage(f)
	if err != nil {
		return err
	}
	kind, params, err := mime.ParseMediaType(msg.Header.Get("Content-Type"))
	if err != nil || kind != "multipart/related" || params["boundary"] == "" {
		return errors.New("expected a multipart/related web archive")
	}
	base, err := url.Parse(msg.Header.Get("Content-Location"))
	if err != nil {
		return err
	}
	reader := multipart.NewReader(msg.Body, params["boundary"])
	startID := strings.Trim(params["start"], "<>")
	rootFound := false
	var pages []archivePage
	links := map[string]string{}
	earlyLocations := map[string]string{}
	var pageBytes int
	for i := 1; ; i++ {
		if err = ctx.Err(); err != nil {
			return err
		}
		part, e := reader.NextRawPart()
		if e == io.EOF {
			break
		}
		if e != nil {
			return e
		}
		if i > 50000 {
			return errors.New("web archive exceeds 50000 parts")
		}
		typ, attrs, e := mime.ParseMediaType(part.Header.Get("Content-Type"))
		if e != nil {
			return e
		}
		var body io.Reader = part
		switch strings.ToLower(part.Header.Get("Content-Transfer-Encoding")) {
		case "quoted-printable":
			body = quotedprintable.NewReader(part)
		case "base64":
			body = base64.NewDecoder(base64.StdEncoding, part)
		case "", "binary", "7bit", "8bit":
		default:
			return errors.New("unsupported web archive encoding")
		}
		location := strings.ReplaceAll(part.Header.Get("Content-Location"), `\`, "/")
		u, e := base.Parse(location)
		if e != nil {
			return e
		}
		contentID := strings.Trim(part.Header.Get("Content-ID"), "<>")
		main := typ == "text/html" && !rootFound && (startID == "" || contentID == startID)
		if main {
			rootFound = true
		}
		if main && location != "" {
			base = u
		}
		name := part.FileName()
		if name == "" {
			name = attrs["name"]
		}
		if name == "" && location != "" {
			name = path.Base(u.Path)
		}
		name = util.FilterUploadFileName(filepath.Base(name))
		if name == "" || name == "." {
			name = "resource"
		}
		if typ == "text/html" {
			raw, e := io.ReadAll(io.LimitReader(body, (32<<20)+1))
			if e != nil {
				return e
			}
			pageBytes += len(raw)
			if len(raw) > 32<<20 || pageBytes > 128<<20 {
				return errors.New("web archive HTML exceeds page or total limit")
			}
			title := strings.TrimSuffix(name, filepath.Ext(name))
			if main {
				title = strings.TrimSuffix(filepath.Base(source), filepath.Ext(source))
			} else {
				title = fmt.Sprintf("%d-%s", i, title)
			}
			name = title + ".md"
			pages = append(pages, archivePage{name, u, raw, attrs["charset"]})
		} else {
			if filepath.Ext(name) == "" {
				if exts, _ := mime.ExtensionsByType(typ); len(exts) > 0 {
					name += exts[0]
				}
			}
			// An attachment is never an independently imported note.
			if strings.EqualFold(filepath.Ext(name), ".md") {
				name += ".txt"
			}
			name = fmt.Sprintf("media/%d-%s", i, name)
			if e = writeExportFile(filepath.Join(root, name), body, 512<<20); e != nil {
				return e
			}
		}
		var keys []string
		if location != "" {
			keys = append(keys, u.String())
			if !rootFound {
				earlyLocations[location] = name
			}
		}
		if contentID != "" {
			keys = append(keys, "cid:"+contentID)
		}
		for _, key := range keys {
			if links[key] != "" && links[key] != name {
				return errors.New("ambiguous web archive resource")
			}
			links[key] = name
		}
	}
	if !rootFound {
		return errors.New("missing root HTML page in web archive")
	}
	// A MIME start parameter can place the base document after its media.
	for location, name := range earlyLocations {
		u, e := base.Parse(location)
		if e != nil {
			return e
		}
		if existing := links[u.String()]; existing != "" && existing != name {
			return errors.New("ambiguous web archive resource")
		}
		links[u.String()] = name
	}
	for _, page := range pages {
		if err = ctx.Err(); err != nil {
			return err
		}
		if err = page.convert(root, links); err != nil {
			return err
		}
	}
	return nil
}

func (p archivePage) decodeHTML() ([]byte, error) {
	raw := p.body
	label := p.charset
	switch {
	case bytes.HasPrefix(raw, []byte{0xef, 0xbb, 0xbf}):
		label = "utf-8"
		raw = raw[3:]
	case bytes.HasPrefix(raw, []byte{0xff, 0xfe}):
		label = "utf-16le"
		raw = raw[2:]
	case bytes.HasPrefix(raw, []byte{0xfe, 0xff}):
		label = "utf-16be"
		raw = raw[2:]
	case label == "" && !utf8.Valid(raw):
		_, label, _ = charset.DetermineEncoding(raw, "")
	}
	if strings.HasPrefix(strings.ToLower(label), "utf-16") && len(raw)%2 != 0 {
		return nil, errors.New("truncated UTF-16 HTML")
	}
	if label == "" || strings.EqualFold(label, "utf-8") {
		if !utf8.Valid(raw) {
			return nil, errors.New("invalid UTF-8 HTML")
		}
		return raw, nil
	}
	reader, err := charset.NewReaderLabel(label, bytes.NewReader(raw))
	if err != nil {
		return nil, err
	}
	decoded, err := io.ReadAll(io.LimitReader(reader, (32<<20)+1))
	if err != nil {
		return nil, err
	}
	if len(decoded) > 32<<20 {
		return nil, errors.New("decoded HTML exceeds 32 MiB")
	}
	return decoded, nil
}

// Materialize inline payloads inside the private staging directory. Neither
// filenames from HTML nor external URLs are used as filesystem paths.
func inlineExportAsset(root, source string, assets map[string]string) (string, error) {
	header, payload, ok := strings.Cut(source[5:], ",")
	if !ok {
		return "", errors.New("invalid inline attachment")
	}
	encoded := strings.HasSuffix(strings.ToLower(header), ";base64")
	if encoded {
		header = header[:len(header)-7]
	}
	if header == "" || header[0] == ';' {
		header = "text/plain" + header
	}
	typ, _, err := mime.ParseMediaType(header)
	if err != nil {
		return "", err
	}
	payload, err = url.PathUnescape(payload)
	if err != nil {
		return "", err
	}
	var raw []byte
	if encoded {
		raw, err = base64.StdEncoding.DecodeString(strings.TrimSpace(payload))
		if err != nil {
			return "", errors.New("invalid base64 inline attachment")
		}
	} else {
		raw = []byte(payload)
	}
	ext := map[string]string{"image/png": ".png", "image/jpeg": ".jpg", "image/gif": ".gif", "image/webp": ".webp", "image/bmp": ".bmp", "application/pdf": ".pdf", "audio/mpeg": ".mp3", "audio/wav": ".wav", "video/mp4": ".mp4", "text/plain": ".txt"}[typ]
	if ext == "" {
		ext = ".bin"
	}
	key := resourceHash(raw) + ext
	if name := assets[key]; name != "" {
		return name, nil
	}
	if len(assets) >= 50000 {
		return "", errors.New("too many inline attachments")
	}
	name := "media/inline-" + key
	if err = writeExportFile(filepath.Join(root, name), bytes.NewReader(raw), 32<<20); err != nil {
		if !os.IsExist(err) {
			return "", err
		}
		existing, e := os.Open(filepath.Join(root, name))
		if e != nil {
			return "", e
		}
		defer existing.Close()
		data, e := io.ReadAll(io.LimitReader(existing, int64(len(raw)+1)))
		if e != nil || !bytes.Equal(data, raw) {
			return "", errors.New("conflicting inline attachment")
		}
	}
	assets[key] = name
	return name, nil
}

func (p archivePage) convert(root string, links map[string]string) error {
	md, err := p.markdown(root, links)
	if err != nil {
		return err
	}
	return writeExportFile(filepath.Join(root, p.name), strings.NewReader(md), 32<<20)
}

func (p archivePage) markdown(root string, links map[string]string) (string, error) {
	raw, err := p.decodeHTML()
	if err != nil {
		return "", err
	}
	doc, err := html.Parse(bytes.NewReader(raw))
	if err != nil {
		return "", err
	}
	assets := map[string]string{}
	marker := "SCRIBLI" + resourceHash(raw)[:16]
	for n := range doc.Descendants() {
		if n.Type != html.ElementNode {
			continue
		}
		if n.Data == "input" {
			checkbox, checked := false, false
			for _, a := range n.Attr {
				if a.Key == "type" && strings.EqualFold(a.Val, "checkbox") {
					checkbox = true
				}
				if a.Key == "checked" {
					checked = true
				}
			}
			if checkbox {
				n.Type = html.TextNode
				n.Data = marker + "OPEN"
				if checked {
					n.Data = marker + "DONE"
				}
				n.Attr = nil
			}
			continue
		}
		for i, a := range n.Attr {
			if a.Key != "src" && a.Key != "href" && a.Key != "data" {
				continue
			}
			target := strings.TrimSpace(a.Val)
			if len(target) >= 5 && strings.EqualFold(target[:5], "data:") && (n.Data == "img" || n.Data == "object" || n.Data == "a" || n.Data == "audio" || n.Data == "video") {
				target, err = inlineExportAsset(root, target, assets)
				if err != nil {
					return "", err
				}
			} else if p.base != nil {
				u, e := p.base.Parse(strings.ReplaceAll(target, `\`, "/"))
				if e != nil {
					continue
				}
				fragment := u.Fragment
				u.Fragment = ""
				if local := links[u.String()]; local != "" {
					target = (&url.URL{Path: local, Fragment: fragment}).String()
				} else if a.Key != "href" {
					target = ""
				}
			}
			n.Attr[i].Val = target
			if target != "" && (n.Data == "object" && a.Key == "data" || (n.Data == "audio" || n.Data == "video") && a.Key == "src") {
				n.Data = "a"
				n.Attr = []html.Attribute{{Key: "href", Val: target}}
				if n.FirstChild == nil {
					n.AppendChild(&html.Node{Type: html.TextNode, Data: path.Base(target)})
				}
				break
			}
			if n.Data == "a" && a.Key == "href" && n.FirstChild == nil && strings.HasPrefix(target, "media/inline-") {
				n.AppendChild(&html.Node{Type: html.TextNode, Data: path.Base(target)})
			}
		}
	}
	var buf bytes.Buffer
	if err = html.Render(&buf, doc); err != nil {
		return "", err
	}
	md, err := util.NewStdLute().HTML2Markdown(buf.String())
	if err != nil {
		return "", err
	}
	md = strings.NewReplacer("- "+marker+"OPEN", "- [ ] ", "- "+marker+"DONE", "- [x] ", marker+"OPEN", "- [ ] ", marker+"DONE", "- [x] ").Replace(md)
	return md, nil
}
