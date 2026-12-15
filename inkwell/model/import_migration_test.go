// Scribli contributors. SPDX-License-Identifier: AGPL-3.0-or-later
package model

import (
	"archive/zip"
	"context"
	"database/sql"
	"encoding/base64"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/klauspost/compress/zstd"
	"google.golang.org/protobuf/encoding/protowire"
)

func migrationDB(t *testing.T, statement string) []byte {
	t.Helper()
	file := filepath.Join(t.TempDir(), "source.sqlite")
	db, e := sql.Open("sqlite3", file)
	if e != nil {
		t.Fatal(e)
	}
	if _, e = db.Exec(statement); e != nil {
		t.Fatal(e)
	}
	if e = db.Close(); e != nil {
		t.Fatal(e)
	}
	raw, e := os.ReadFile(file)
	if e != nil {
		t.Fatal(e)
	}
	return raw
}

func migrationArchive(t *testing.T, name string, entries map[string]string) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), name)
	f, e := os.Create(path)
	if e != nil {
		t.Fatal(e)
	}
	z := zip.NewWriter(f)
	for name, content := range entries {
		w, err := z.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err = w.Write([]byte(content)); err != nil {
			t.Fatal(err)
		}
	}
	if e = z.Close(); e != nil {
		t.Fatal(e)
	}
	if e = f.Close(); e != nil {
		t.Fatal(e)
	}
	return path
}

func TestMigrationSQLite(t *testing.T) {
	raw := migrationDB(t, `CREATE TABLE teams(name TEXT PRIMARY KEY);
	CREATE TABLE "project data"(title TEXT, team TEXT REFERENCES teams(name), code TEXT);
	INSERT INTO teams VALUES('Alpha'); INSERT INTO "project data" VALUES('One','Alpha','001')`)
	out := &ImportSummary{}
	q := TableImport{Format: "sqlite", Sheet: "project data", Inspect: true, Data: base64.StdEncoding.EncodeToString(raw)}
	if _, _, err := q.prepare("", out); err != nil {
		t.Fatal(err)
	}
	if len(out.Sheets) != 2 || len(out.Links) != 1 || out.Links[0] != "team -> teams.name" || out.Sample[0][2] != "001" {
		t.Fatalf("%+v", out)
	}
}

func TestMigrationNotebook(t *testing.T) {
	ctx := context.Background()
	root := t.TempDir()
	zipPath := migrationArchive(t, "export.zip", map[string]string{"Project/Page.md": "[Next](Next.md)", "Project/Next.md": "**Hello**", "Project/People.csv": "Title,Role\nJane,QA", "Project/Page.html.html": "<html><body><h1>Export</h1><p>OneNote</p></body></html>"})
	if err := readNotebookZip(ctx, zipPath, root); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(filepath.Join(root, ".obsidian"), 0700); err != nil {
		t.Fatal(err)
	}
	vault, e := analyzeObsidianVault(ctx, root, func(int, string) {})
	if e != nil {
		t.Fatal(e)
	}
	if vault.Analysis.MarkdownCount != 4 || vault.Analysis.MissingCount != 0 {
		t.Fatalf("%+v", vault.Analysis)
	}
	bad := migrationArchive(t, "bad.zip", map[string]string{"../outside.md": "bad"})
	if readNotebookZip(ctx, bad, root) == nil {
		t.Fatal("accepted parent path")
	}
	source := filepath.Join(t.TempDir(), "test.enex")
	if e = os.WriteFile(source, []byte(`<en-export><note><title>Example</title><content><![CDATA[<en-note><div>Test note</div><en-media type="image/png" hash="900150983cd24fb0d6963f7d28e17f72"/></en-note>]]></content><tag>Sample</tag><resource><data encoding="base64">YWJj</data><mime>image/png</mime><resource-attributes><file-name>demo.png</file-name></resource-attributes></resource></note></en-export>`), 0600); e != nil {
		t.Fatal(e)
	}
	if e = readEvernote(ctx, source, root); e != nil {
		t.Fatal(e)
	}
	page, e := os.ReadFile(filepath.Join(root, "Example.md"))
	if e != nil || !strings.Contains(string(page), "#Sample#") || !strings.Contains(string(page), "demo.png") || !strings.Contains(string(page), "Test note") {
		t.Fatalf("%s %v", page, e)
	}
}

func TestMigrationAnki(t *testing.T) {
	raw := migrationDB(t, `CREATE TABLE col(crt INTEGER,decks TEXT);INSERT INTO col VALUES(1704067200,'{"1":{"name":"Biology"}}');
	CREATE TABLE cards(id,did,ord,queue,due,ivl,reps,lapses,nid); INSERT INTO cards VALUES(1,1,0,2,30,10,4,1,2);
	CREATE TABLE notes(id,flds,tags);INSERT INTO notes VALUES(2,'Question'||char(31)||'Answer [sound:test.mp3]','quiz')`)
	file := migrationArchive(t, "study.apkg", map[string]string{"collection.anki2": string(raw), "media": `{"0":"test.mp3"}`, "0": "audio"})
	root := t.TempDir()
	cards, err := readAnki(context.Background(), file, root)
	if err != nil {
		t.Fatal(err)
	}
	card := cards["Card 1.md"]
	if card.deck != "Biology" || card.schedule.Reps != 4 || card.schedule.ScheduledDays != 10 || card.schedule.Due.Unix() != 1706659200 {
		t.Fatalf("%+v", card)
	}
	data, err := os.ReadFile(filepath.Join(root, "Card 1.md"))
	if err != nil || !strings.Contains(string(data), "test.mp3") {
		t.Fatalf("%s %v", data, err)
	}
}

func TestMigrationModernAnki(t *testing.T) {
	raw := migrationDB(t, `CREATE TABLE col(crt,decks);INSERT INTO col VALUES(1704067200,'');
	CREATE TABLE decks(id,name);INSERT INTO decks VALUES(2,'Course'||char(31)||'Quiz');
	CREATE TABLE cards(id,did,ord,queue,due,ivl,reps,lapses,nid);INSERT INTO cards VALUES(1,2,1,0,1,0,0,0,3);
	CREATE TABLE notes(id,flds,tags);INSERT INTO notes VALUES(3,'{{c1::One}} and {{c2::Two::hint}}'||char(31)||'Extra','quiz')`)
	encoder, e := zstd.NewWriter(nil)
	if e != nil {
		t.Fatal(e)
	}
	defer encoder.Close()
	pack := func(b []byte) string { return string(encoder.EncodeAll(b, nil)) }
	name := protowire.AppendString(protowire.AppendTag(nil, 1, protowire.BytesType), "image.png")
	media := protowire.AppendBytes(protowire.AppendTag(nil, 1, protowire.BytesType), name)
	file := migrationArchive(t, "current.apkg", map[string]string{"collection.anki21b": pack(raw), "media": pack(media), "0": pack([]byte("image"))})
	root := t.TempDir()
	cards, e := readAnki(context.Background(), file, root)
	if e != nil {
		t.Fatal(e)
	}
	if cards["Card 1.md"].deck != "Course::Quiz" {
		t.Fatal(cards)
	}
	data, e := os.ReadFile(filepath.Join(root, "Card 1.md"))
	if e != nil || !strings.Contains(string(data), "hint") || !strings.Contains(string(data), "Two") {
		t.Fatalf("%q %v", data, e)
	}
	img, e := os.ReadFile(filepath.Join(root, "image.png"))
	if e != nil || string(img) != "image" {
		t.Fatal(e)
	}
}
