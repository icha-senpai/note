// Scribli - Refactor your thinking
// SPDX-License-Identifier: AGPL-3.0-or-later

package model

import (
	"bytes"
	"image"
	"image/jpeg"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/icha-senpai/note/inkwell/conf"
	"github.com/icha-senpai/note/inkwell/util"
)

func TestPublicationPrivateImages(t *testing.T) {
	f := setupFileOperationTest(t)
	Conf.Sync, Conf.Editor = conf.NewSync(), conf.NewEditor()
	box := f.box.ID
	cfg := f.box.GetConf()
	cfg.Encrypted = true
	if err := f.box.SaveConf(cfg); err != nil {
		t.Fatal(err)
	}
	dek := bytes.Repeat([]byte{8}, 32)
	setDEKForTest(box, dek)
	defer ClearDEK(box)
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, image.NewRGBA(image.Rect(0, 0, 5, 3)), nil); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"figure.jpg", "other.jpg", "public.jpg"} {
		dir := filepath.Join(util.DataDir, box, "assets")
		body, err := EncryptAsset(box, name, dek, buf.Bytes())
		if err != nil {
			t.Fatal(err)
		}
		if name == "public.jpg" {
			dir = filepath.Join(util.DataDir, "assets")
			body = buf.Bytes()
		}
		if err = os.MkdirAll(dir, 0700); err != nil {
			t.Fatal(err)
		}
		if err = os.WriteFile(filepath.Join(dir, name), body, 0600); err != nil {
			t.Fatal(err)
		}
	}
	const markdown = `![Allowed](assets/figure.jpg)

![Different section](assets/other.jpg)

![No public fallback](assets/public.jpg)

![Remote](https://example.invalid/figure.jpg)

![Another notebook](assets/figure.jpg?box=other)

<script>unpublished()</script>`
	m := publicationImages{box: box, cache: map[string]string{}}
	sources := map[string]bool{"assets/figure.jpg": true, "assets/public.jpg": true}
	d := ManuscriptDraft{Complete: true, Manuscript: Manuscript{Title: "Images", Sections: []ManuscriptSection{{ID: "chapter", Markdown: markdown}}}, images: map[string]map[string]string{"chapter": m.resolve(markdown, sources)}}
	out := d.PublicationHTML()
	if d.ImagesIncluded != 1 || d.ImagesOmitted != 4 || strings.Count(out, "data:image/jpeg;base64,") != 1 || strings.Contains(out, "<script") || strings.Contains(out, "example.invalid") {
		t.Fatalf("unexpected publication %d / %d", d.ImagesIncluded, d.ImagesOmitted)
	}
	if out != d.PublicationHTML() || len(d.Warnings) != 1 {
		t.Fatal("repeated rendering changed proof")
	}
	ClearDEK(box)
	if m.raster("assets/figure.jpg") != "" {
		t.Fatal("locked image readable")
	}
}
