// Scribli - Refactor your thinking
// SPDX-License-Identifier: AGPL-3.0-or-later

package model

import (
	"bytes"
	"encoding/base64"
	"fmt"
	"html"
	"image"
	"image/jpeg"
	"image/png"
	"io"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"strings"

	"github.com/icha-senpai/note/inkwell/util"
	"github.com/icha-senpai/note/third_party/forks/lute/ast"
	xhtml "golang.org/x/net/html"
)

type publicationImages struct {
	box           string
	cache         map[string]string
	bytes, pixels int
}

func publicationAsset(box, source string) string {
	u, err := url.Parse(source)
	if err != nil || u.Scheme != "" || u.Host != "" || !strings.HasPrefix(u.Path, "assets/") || path.Clean(u.Path) != u.Path || strings.ContainsAny(u.Path, ":\\\x00") {
		return ""
	}
	q, err := url.ParseQuery(u.RawQuery)
	if err != nil {
		return ""
	}
	for _, owner := range q["box"] {
		if owner != box {
			return ""
		}
	}
	return u.Path
}

// The caller holds the notebook lifecycle lock. Never search another
// notebook for a same-named attachment, or fetch anything over the network.
func (m *publicationImages) raster(key string) string {
	roots := []string{filepath.Join(util.DataDir, m.box)}
	private := IsEncryptedBox(m.box)
	if !private {
		roots = append(roots, util.DataDir)
	}
	for _, root := range roots {
		file := root
		for _, part := range strings.Split(key, "/") {
			file = filepath.Join(file, part)
			if util.IsSymlinkPath(file) {
				return ""
			}
		}
		info, err := os.Lstat(file)
		if os.IsNotExist(err) {
			continue
		}
		if err != nil || !info.Mode().IsRegular() || info.Size() > 12<<20 {
			return ""
		}
		f, err := os.Open(file)
		if err != nil {
			return ""
		}
		data, err := io.ReadAll(io.LimitReader(f, (12<<20)+1))
		f.Close()
		if err != nil || len(data) > 12<<20 {
			return ""
		}
		if private {
			dek, e := GetDEKIfUnlocked(m.box)
			if e != nil {
				return ""
			}
			data, err = DecryptAsset(m.box, filepath.Base(file), dek, data)
			clear(dek)
			if err != nil {
				return ""
			}
		}
		cfg, kind, err := image.DecodeConfig(bytes.NewReader(data))
		if err != nil || (kind != "png" && kind != "jpeg") || cfg.Width <= 0 || cfg.Height <= 0 || int64(cfg.Width)*int64(cfg.Height) > 16000000 {
			return ""
		}
		m.pixels += cfg.Width * cfg.Height
		if m.pixels > 32000000 {
			return ""
		}
		img, _, err := image.Decode(bytes.NewReader(data))
		if err != nil {
			return ""
		}
		// Re-encode pixels so camera metadata and trailing bytes stay private.
		var buf bytes.Buffer
		if kind == "jpeg" {
			err = jpeg.Encode(&buf, img, &jpeg.Options{Quality: 92})
		} else {
			err = png.Encode(&buf, img)
		}
		if err != nil || buf.Len() > 12<<20 {
			return ""
		}
		return "data:image/" + kind + ";base64," + base64.StdEncoding.EncodeToString(buf.Bytes())
	}
	return ""
}

func imageTags(content string, visit func(source, alt string) string) string {
	z := xhtml.NewTokenizer(strings.NewReader(content))
	var out strings.Builder
	for {
		typ := z.Next()
		if typ == xhtml.ErrorToken {
			return out.String()
		}
		raw := string(z.Raw())
		if typ == xhtml.StartTagToken || typ == xhtml.SelfClosingTagToken {
			t := z.Token()
			if t.Data == "img" {
				var source, alt string
				for _, a := range t.Attr {
					switch a.Key {
					case "src":
						source = a.Val
					case "alt":
						alt = a.Val
					}
				}
				raw = visit(source, alt)
			}
		}
		out.WriteString(raw)
	}
}

func (m *publicationImages) resolve(markdown string, sources map[string]bool) map[string]string {
	approved := map[string]string{}
	if len(sources) == 0 {
		return approved
	}
	imageTags(MarkdownToMarkdownStrHTML(markdown), func(src, alt string) string {
		key := publicationAsset(m.box, src)
		if !sources[key] {
			return ""
		}
		data, known := m.cache[key]
		if !known && len(m.cache) < 128 && m.bytes < 24<<20 {
			data = m.raster(key)
			if m.bytes+len(data) > 24<<20 {
				data = ""
			}
			m.bytes += len(data)
			m.cache[key] = data
		}
		approved[src] = data
		return ""
	})
	return approved
}

func (d *ManuscriptDraft) illustrate(section, content string) string {
	before := d.ImagesOmitted
	var replacements []string
	prefix := "scribli-image-" + ast.NewNodeID() + "-"
	marked := imageTags(content, func(src, alt string) string {
		data := d.images[section][src]
		if data == "" || d.imageBytes+len(data) > 24<<20 {
			d.ImagesOmitted++
			return html.EscapeString(alt)
		}
		d.ImagesIncluded++
		d.imageBytes += len(data)
		token := fmt.Sprintf("%s%d;", prefix, len(replacements))
		replacements = append(replacements, token, `<img src="`+data+`" alt="`+html.EscapeString(alt)+`">`)
		return token
	})
	if before != d.ImagesOmitted {
		d.Warnings = append(d.Warnings, PublicationWarning{Section: section, Reason: "media"})
	}
	return strings.NewReplacer(replacements...).Replace(publicationPolicy.Sanitize(marked))
}
