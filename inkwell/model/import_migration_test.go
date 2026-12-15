// Scribli contributors. SPDX-License-Identifier: AGPL-3.0-or-later
package model

import (
	"archive/zip"
	"context"
	"database/sql"
	"encoding/base64"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/icha-senpai/note/inkwell/util"
	"github.com/klauspost/compress/zstd"
	"github.com/open-spaced-repetition/go-fsrs/v3"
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

func TestMigrationTrello(t *testing.T) {
	q := TableImport{Format: "trello", Inspect: true, Data: `{
	"lists":[{"id":"l","name":"Queue","pos":2},{"id":"x","name":"Queue","pos":1}],
	"cards":[{"id":"b","idList":"l","name":"Second","pos":2},{"id":"a","idList":"l","name":"First","pos":1,
	"customFieldItems":[{"idCustomField":"yes","value":{"checked":"false"}},{"idCustomField":"day","value":{"date":"2024-01-01T00:00:00Z"}}]}],
	"customFields":[{"id":"yes","name":"Ready","type":"checkbox"},{"id":"day","name":"Start","type":"date"}],
	"actions":[{"type":"updateCard","data":{"card":{"id":"a"},"listBefore":{"name":"Inbox"},"listAfter":{"name":"Queue"}}}]}`}
	out := &ImportSummary{}
	if _, _, e := q.prepare("", out); e != nil {
		t.Fatal(e)
	}
	row := out.Sample[0]
	if row[0] != "First" || row[1] != "Queue (2)" || !strings.Contains(row[15], "Inbox -> Queue") || row[16] != "false" || row[17] != `{"start":1704067200000}` || out.Columns[17].Name != "Start 2" {
		t.Fatal(row, out.Columns)
	}
	q.Data = strings.Replace(q.Data, `"idCustomField":"yes"`, `"idCustomField":"unknown"`, 1)
	if _, _, e := q.prepare("", &ImportSummary{}); e == nil {
		t.Fatal("silently dropped unknown field")
	}
}

func TestMigrationTrelloAssignments(t *testing.T) {
	data := `{"lists":[{"id":"a","name":"Checklist"}],"members":[{"id":"1","fullName":"Sam"},{"id":"2","fullName":"Sam","username":"sam2"}],
	"labels":[{"id":"r","name":"Flag","color":"red"},{"id":"g","name":"Flag","color":"green"}],
	"cards":[{"id":"c","name":"Parent","idList":"a","idLabels":["g","r"],"idMembers":["2","1","2"],"closed":true}],
	"checklists":[{"idCard":"c","name":"Empty","pos":99},{"idCard":"c","name":"Later","pos":2,"checkItems":[{"name":"C"}]},
	{"idCard":"c","name":"Earlier","pos":1,"checkItems":[{"id":"b","name":"B","pos":2},{"id":"step","name":"A","pos":1,"idMember":"2","due":"2024-01-01T00:00:00Z"}]}]}`
	s := &ImportSummary{}
	rows, err := readTrello(data, s)
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) != 5 || rows[1][5] != `["Flag (green)","Flag"]` || rows[1][6] != `["Sam (sam2)","Sam"]` || rows[1][11] != "Empty" {
		t.Fatal(rows)
	}
	if rows[2][0] != "A" || rows[3][0] != "B" || rows[4][0] != "C" || rows[2][1] != "Checklist (2)" || rows[2][6] != `["Sam (sam2)"]` || rows[2][7] != "step" || rows[2][9] != "true" || rows[2][3] != `{"start":1704067200000}` {
		t.Fatal(rows)
	}
	for _, bad := range []string{strings.Replace(data, `"step"`, `"c"`, 1), strings.Replace(data, `"idCard":"c"`, `"idCard":"missing"`, 1)} {
		if _, err = readTrello(bad, &ImportSummary{}); err == nil {
			t.Fatal("accepted inconsistent checklist IDs")
		}
	}
}

func TestMigrationGroup(t *testing.T) {
	old := util.AttrViewLangs
	util.AttrViewLangs = map[string]map[string]any{util.Lang: {"table": "Table"}}
	t.Cleanup(func() { util.AttrViewLangs = old })
	raw := migrationDB(t, `CREATE TABLE teams(a TEXT,b TEXT,PRIMARY KEY(a,b));CREATE TABLE tasks(name TEXT,a TEXT,b TEXT,FOREIGN KEY(a,b) REFERENCES teams);
	INSERT INTO teams VALUES('001','x'),('001','y');INSERT INTO tasks VALUES('One','001','y'),('Two',NULL,'x')`)
	q := TableImport{Format: "sqlite", AllTables: true, Data: base64.StdEncoding.EncodeToString(raw)}
	_, g, err := q.prepareGroup("Project", &ImportSummary{})
	if err != nil {
		t.Fatal(err)
	}
	if len(g.edges) != 1 || len(g.edges[0].pairs) != 1 || g.edges[0].pairs[0] != [2]int{0, 1} {
		t.Fatal(g.edges)
	}
	q = TableImport{Format: "csv", AllTables: true, Tables: []importSource{{Name: "Teams", Data: "Name\nA\nB"}, {Name: "Tasks", Data: "Name,Teams\nOne,\"A, B\""}}, Relations: []importJoin{{From: "Tasks", To: "Teams", Columns: []string{"Teams"}, Keys: []string{"Name"}, Multiple: true}}}
	digest := importDigest(&q)
	q.Tables[1].Columns = []ImportColumn{{"Task", "title"}, {"Owners", "mSelect"}}
	kit, _, err := q.prepareGroup("Project", &ImportSummary{})
	if err != nil {
		t.Fatal(err)
	}
	if importDigest(&q) != digest || len(kit.Databases[1].Fields[0].Options) != 2 {
		t.Fatal("mapping changed source identity or lost options")
	}
	_, g, err = q.prepareGroup("Project", &ImportSummary{})
	if err != nil || len(g.edges[0].pairs) != 2 {
		t.Fatal(g, err)
	}
	q.Tables[0].Data = "Name\nA\nA"
	if _, _, err = q.prepareGroup("Project", &ImportSummary{}); err == nil {
		t.Fatal("accepted ambiguous join")
	}
}

func TestMigrationSQLiteKeySemantics(t *testing.T) {
	old := util.AttrViewLangs
	util.AttrViewLangs = map[string]map[string]any{util.Lang: {"table": "Table"}}
	t.Cleanup(func() { util.AttrViewLangs = old })
	check := func(schema string) (*importGroup, error) {
		raw := migrationDB(t, `PRAGMA foreign_keys=OFF; `+schema)
		q := TableImport{Format: "sqlite", AllTables: true, Data: base64.StdEncoding.EncodeToString(raw)}
		_, g, err := q.prepareGroup("Links", &ImportSummary{})
		return g, err
	}
	g, err := check(`CREATE TABLE parent(code INTEGER, label TEXT COLLATE NOCASE,PRIMARY KEY(code,label)) WITHOUT ROWID;
		CREATE TABLE child(rowid TEXT, number TEXT, word TEXT, FOREIGN KEY(number,word) REFERENCES parent);
		CREATE INDEX ix ON child(word,number);
		INSERT INTO parent VALUES(2,'Zulu'),(1,'Alpha'),(3,'');
		INSERT INTO child VALUES('x','002','ZULU'),('y',NULL,'unused'),('z','1.0','alpha'),('empty','3','');`)
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(g.edges[0].pairs, [][2]int{{0, 1}, {2, 0}, {3, 2}}) || g.tables[0].rows[0][1] != "002" {
		t.Fatal(g.edges, g.tables[0].rows)
	}
	g, err = check(`CREATE TABLE parent(k BLOB PRIMARY KEY);CREATE TABLE child(k BLOB REFERENCES parent);
		INSERT INTO parent VALUES(x'01'),('base64:AQ=='); INSERT INTO child VALUES('base64:AQ=='),(x'01');`)
	if err != nil || !slices.Equal(g.edges[0].pairs, [][2]int{{0, 1}, {1, 0}}) {
		t.Fatal("binary keys were conflated with text", err)
	}
	for _, schema := range []string{
		`CREATE TABLE parent(k TEXT PRIMARY KEY);CREATE TABLE child(k INTEGER REFERENCES parent);INSERT INTO parent VALUES('001');INSERT INTO child VALUES(1);`,
		`CREATE TABLE parent(k TEXT COLLATE NOCASE);CREATE TABLE child(k TEXT REFERENCES parent(k));INSERT INTO parent VALUES('Jane'),('JANE');INSERT INTO child VALUES('Jane');`,
		`CREATE TABLE parent(k TEXT PRIMARY KEY);CREATE TABLE child(k TEXT COLLATE NOCASE REFERENCES parent);INSERT INTO parent VALUES('Ab');INSERT INTO child VALUES('ab');`,
	} {
		if _, err = check(schema); err == nil || !strings.Contains(err.Error(), "key at row") {
			t.Fatal("invalid join", schema, err)
		}
	}
}

func TestMigrationSQLiteCompositeCardinality(t *testing.T) {
	old := util.AttrViewLangs
	util.AttrViewLangs = map[string]map[string]any{util.Lang: {"table": "Table"}}
	t.Cleanup(func() { util.AttrViewLangs = old })
	for _, test := range []struct {
		index, extra string
		single       bool
	}{
		{`(b,a)`, "", true},
		{`(b,a) WHERE a IS NOT NULL`, "", false},
		{`(b,a,lower(a))`, "", false},
		{`(b,a)`, `INSERT INTO child VALUES('01','X');`, false},
	} {
		raw := migrationDB(t, `CREATE TABLE parent(n INTEGER,label TEXT COLLATE NOCASE, PRIMARY KEY(n,label));
		CREATE TABLE child(a TEXT,b TEXT,FOREIGN KEY(a,b) REFERENCES parent(n,label));
		INSERT INTO parent VALUES(1,'x'); INSERT INTO child VALUES('1','x');
		CREATE UNIQUE INDEX ix ON child`+test.index+`;`+test.extra)
		q := TableImport{Format: "sqlite", AllTables: true, Data: base64.StdEncoding.EncodeToString(raw)}
		kit, _, err := q.prepareGroup("Composite", &ImportSummary{})
		if err != nil {
			t.Fatal(test, err)
		}
		fields := kit.Databases[1].Fields
		rule := fields[len(fields)-1].Validation
		if (rule != nil && rule.MaxLinks == 1) != test.single {
			t.Fatal(test, rule)
		}
	}
}

func TestMigrationSQLiteRules(t *testing.T) {
	old := util.AttrViewLangs
	util.AttrViewLangs = map[string]map[string]any{util.Lang: {"table": "Table"}}
	t.Cleanup(func() { util.AttrViewLangs = old })
	raw := migrationDB(t, `CREATE TABLE orders(id INTEGER PRIMARY KEY, code TEXT UNIQUE, qty INTEGER, issued DATE, enabled BOOLEAN, original DATETIME, legacy BOOLEAN);
	INSERT INTO orders VALUES(1,'001',4,'2026-02-02',1,'not a date',2)`)
	q := TableImport{Format: "sqlite", AllTables: true, Data: base64.StdEncoding.EncodeToString(raw)}
	kit, g, err := q.prepareGroup("Orders", &ImportSummary{})
	if err != nil {
		t.Fatal(err)
	}
	fields := kit.Databases[0].Fields
	if len(fields) != 6 || !fields[0].Validation.Unique || !fields[0].Validation.Integer || !fields[1].Validation.Unique || fields[2].Type != "number" || fields[3].Type != "date" || fields[4].Type != "checkbox" || fields[5].Type != "text" {
		t.Fatal(fields)
	}
	row := g.tables[0].rows[0]
	if row[1] != "001" || row[5] != "not a date" || row[6] != "2" {
		t.Fatal(row)
	}
}

func TestMigrationSQLiteOneToOne(t *testing.T) {
	old := util.AttrViewLangs
	util.AttrViewLangs = map[string]map[string]any{util.Lang: {"table": "Table"}}
	t.Cleanup(func() { util.AttrViewLangs = old })
	raw := migrationDB(t, `CREATE TABLE accounts(id INTEGER PRIMARY KEY);
	CREATE TABLE profiles(owner INTEGER UNIQUE REFERENCES accounts,avatar BLOB,created TIMESTAMP,rate DECIMAL(8,2));
	INSERT INTO accounts VALUES(1);
	INSERT INTO profiles VALUES(1,x'000102','2024-04-02 13:45:00',1.25)`)
	q := TableImport{Format: "sqlite", AllTables: true, Data: base64.StdEncoding.EncodeToString(raw)}
	kit, g, err := q.prepareGroup("Accounts", &ImportSummary{})
	if err != nil {
		t.Fatal(err)
	}
	for _, db := range kit.Databases {
		relation := db.Fields[len(db.Fields)-1]
		if relation.Validation == nil || relation.Validation.MaxLinks != 1 {
			t.Fatal("missing one-to-one constraint", relation)
		}
	}
	fields := kit.Databases[1].Fields
	if len(fields) != 5 || fields[1].Type != "text" || fields[2].Type != "date" || fields[3].Type != "number" || g.tables[1].rows[0][1] != "base64:AAEC" {
		t.Fatal(fields, g.tables[1].rows)
	}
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

func TestMigrationNotionMembership(t *testing.T) {
	full := [][]string{{"Name", "ID", "Amount"}, {"A", "01", "4"}, {"A", "02", "5"}, {"Other", "03", "6"}}
	flags, err := notionMembership(full, [][]string{{"Amount", "Name"}, {"5", "A"}})
	if err != nil || flags[0] || !flags[1] || flags[2] {
		t.Fatal(flags, err)
	}
	for _, visible := range [][][]string{
		{{"Name"}, {"A"}}, {{"ID"}, {"3"}}, {{"Name", "Name"}, {"A", "A"}}, {{"ID"}, {"02"}, {"02"}},
	} {
		if _, err = notionMembership(full, visible); err == nil {
			t.Fatal("unsafe membership", visible)
		}
	}
	flags, err = notionMembership(full, [][]string{{"Name"}, {"A"}, {"A"}})
	if err != nil || !flags[0] || !flags[1] || flags[2] {
		t.Fatal(flags, err)
	}
	flags, err = notionMembership(full, [][]string{{"Name"}})
	if err != nil || flags[0] || flags[1] || flags[2] {
		t.Fatal("empty view", flags, err)
	}
}

func TestMigrationNotion(t *testing.T) {
	old := util.AttrViewLangs
	util.AttrViewLangs = map[string]map[string]any{util.Lang: {"table": "Table"}}
	t.Cleanup(func() { util.AttrViewLangs = old })
	root := t.TempDir()
	id := "11111111111111111111111111111111"
	link := "https://www.notion.so/Alpha-" + id
	file := migrationArchive(t, "pages.zip", map[string]string{
		"Team 33333333333333333333333333333333.csv":     "Code,Name\n000,Filtered",
		"Team 33333333333333333333333333333333_all.csv": "Code,Name\n001,Alpha",
		"Team/Alpha " + id + ".md":                      "Team details",
		"Task.csv":                                      "Name,Team\nPlan,Alpha (" + link + ")",
		"Task/Plan 22222222222222222222222222222222.md": "[Team](" + link + ")",
	})
	if err := readNotebookZip(context.Background(), file, root); err != nil {
		t.Fatal(err)
	}
	v, e := analyzeNotebookRoot(context.Background(), root, func(int, string) {})
	if e != nil {
		t.Fatal(e)
	}
	v.Export = &notebookExport{}
	if e = v.planTables(); e != nil {
		t.Fatal(e)
	}
	q := v.Export.linked
	if q == nil || len(q.Relations) != 1 || q.Relations[0].To != "Team" || !strings.Contains(q.Tables[1].Data, "scribli://blocks/"+v.notionPages[id].ID) {
		t.Fatal(q, v.Analysis)
	}
	if resolveObsidianMarkdownDestination(v, v.Docs[0], link).ID != v.notionPages[id].ID || notionLinkID("https://elsewhere.example/"+id) != "" {
		t.Fatal("wrong page identity")
	}
}

func TestMigrationHTMLResources(t *testing.T) {
	raw := `<meta charset="windows-1252"><p>Caf` + "\xe9" + `</p><p><input type="checkbox" checked>Read</p><p><input type="checkbox">Write</p>
	<img src="data:image/png;base64,YWJj"><img src="data:image/png;base64,YWJj"><object data="data:application/pdf;base64,ZGVm"></object>`
	file := migrationArchive(t, "html.zip", map[string]string{"Folder/Page.htm": raw, "Folder/Other.htm": `<img src="data:image/png;base64,YWJj">`})
	root := t.TempDir()
	if err := readNotebookZip(context.Background(), file, root); err != nil {
		t.Fatal(err)
	}
	body, err := os.ReadFile(filepath.Join(root, "Folder", "Page.md"))
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"Caf\u00e9", "- [x] Read", "- [ ] Write", ".png", ".pdf"} {
		if !strings.Contains(string(body), want) {
			t.Fatalf("missing %s in %s", want, body)
		}
	}
	assets, err := os.ReadDir(filepath.Join(root, "Folder", "media"))
	if err != nil || len(assets) != 2 {
		t.Fatal(assets, err)
	}
	bad := archivePage{name: "bad.md", body: []byte(`<img src="data:image/png;base64,???">`)}
	if bad.convert(root, nil) == nil {
		t.Fatal("accepted damaged embedded image")
	}
}

func TestMigrationOneNoteLinks(t *testing.T) {
	const id = "12345678-1234-1234-1234-123456789abc"
	const link = "onenote:#Label&page-id=%7B12345678-1234-1234-1234-123456789ABC%7D&end"
	if oneNoteLinkID(link) != id {
		t.Fatal("lost escaped GUID")
	}
	for _, s := range []string{link + "&page-id=" + id, "https://example.org/#Label&page-id=" + id, "onenote:#Label&section-id=" + id, "https://onedrive.live.com/edit.aspx?wd=target(A|B/C|" + id + "/)&wd=target(A|B/C|" + id + "/)"} {
		if oneNoteLinkID(s) != "" {
			t.Fatal("ambiguous or unrelated link matched", s)
		}
	}
	root := t.TempDir()
	e := &notebookExport{}
	data := `{"section":"Group/A.one","title":"Start","pageID":"` + id + `","level":1}
{"section":"Group/A.one","title":"Subpage","level":2}
{"section":"Group/B.one","title":"Duplicate","pageID":"` + id + `","level":1}`
	if err := e.stageOneNote(context.Background(), strings.NewReader(data), t.TempDir(), root, true); err != nil {
		t.Fatal(err)
	}
	for _, file := range []string{"Group/A/Start.md", "Group/A/Start/Subpage.md", "Group/B/Duplicate.md"} {
		if _, err := os.Stat(filepath.Join(root, file)); err != nil {
			t.Fatal(err)
		}
	}
	v := &obsidianVaultContext{Export: e}
	if target := resolveObsidianMarkdownDestination(v, nil, link); target.Status != "ambiguous" || target.Doc != nil {
		t.Fatal(target)
	}
}

func TestMigrationWebArchiveRoot(t *testing.T) {
	source := filepath.Join(t.TempDir(), "Class.mhtml")
	raw := `Content-Type: multipart/related; boundary="web"; start="<root>"

--web
Content-Type: image/png
Content-ID: <image>
Content-Location: diagram.png

png
--web
Content-Type: text/html
Content-ID: <root>
Content-Location: file:///Notes/Class.html

<img src="diagram.png"><a href="data:text/plain,Hello%20%2B%20world">Download</a>
--web--`
	root := t.TempDir()
	if err := os.WriteFile(source, []byte(strings.ReplaceAll(raw, "\n", "\r\n")), 0600); err != nil {
		t.Fatal(err)
	}
	if err := readWebArchive(context.Background(), source, root); err != nil {
		t.Fatal(err)
	}
	md, err := os.ReadFile(filepath.Join(root, "Class.md"))
	if err != nil || !strings.Contains(string(md), "1-diagram.png") || !strings.Contains(string(md), ".txt") {
		t.Fatal(string(md), err)
	}
	text, err := os.ReadFile(filepath.Join(root, "media", "inline-"+resourceHash([]byte("Hello + world"))+".txt"))
	if err != nil || string(text) != "Hello + world" {
		t.Fatal(string(text), err)
	}
}

func TestMigrationWebArchive(t *testing.T) {
	source := filepath.Join(t.TempDir(), "Course.mht")
	raw := `Content-Type: multipart/related; boundary="web"

--web
Content-Type: text/html; charset=windows-1252
Content-Location: file:///D:/Course/index.htm
Content-Transfer-Encoding: quoted-printable

<p>Caf=E9</p><img src=3D"cid:logo"><a href=3D"Next.htm">Next</a>
--web
Content-Type: image/png
Content-Location: images/example.png
Content-ID: <logo>
Content-Transfer-Encoding: base64

YWJj
--web
Content-Type: text/html; charset=utf-8
Content-Location: Next.htm

<p>Second note</p><img src="images/example.png">
--web--`
	root := t.TempDir()
	if err := os.WriteFile(source, []byte(strings.ReplaceAll(raw, "\n", "\r\n")), 0600); err != nil {
		t.Fatal(err)
	}
	if err := readWebArchive(context.Background(), source, root); err != nil {
		t.Fatal(err)
	}
	for _, page := range []string{"Course.md", "3-Next.md"} {
		body, err := os.ReadFile(filepath.Join(root, page))
		if err != nil || !strings.Contains(string(body), "media/2-example.png") || page == "Course.md" && (!strings.Contains(string(body), "Caf\u00e9") || !strings.Contains(string(body), "3-Next.md")) {
			t.Fatalf("%s: %q %v", page, body, err)
		}
	}
	if data, err := os.ReadFile(filepath.Join(root, "media", "2-example.png")); err != nil || string(data) != "abc" {
		t.Fatal(err, string(data))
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
	if e = (&notebookExport{}).readEvernote(ctx, source, root); e != nil {
		t.Fatal(e)
	}
	page, e := os.ReadFile(filepath.Join(root, "Example.md"))
	if e != nil || !strings.Contains(string(page), "#Sample#") || !strings.Contains(string(page), "demo.png") || !strings.Contains(string(page), "Test note") {
		t.Fatalf("%s %v", page, e)
	}
}

func TestMigrationEvernoteEmbeddedSources(t *testing.T) {
	const recog = `<recoIndex><item><t w="30">Maybe</t><t w="92">Clear</t></item><item><t w="60">writing</t></item></recoIndex>`
	book := `<en-export><note><title>Receipt</title><content><![CDATA[<en-note>Scan</en-note>]]></content>`
	for _, name := range []string{"not-a-page.md", "not-a-table.csv", "not-a-board.canvas"} {
		book += `<resource><data>YWJj</data><resource-attributes><file-name>` + name + `</file-name></resource-attributes></resource>`
	}
	book += `<resource><data>YWJj</data><recognition>` + base64.StdEncoding.EncodeToString([]byte(recog)) + `</recognition><mime>image/png</mime></resource></note></en-export>`
	ctx, root := context.Background(), t.TempDir()
	e := &notebookExport{}
	if err := e.readNotebookZip(ctx, migrationArchive(t, "book.zip", map[string]string{"Stack/Sales.enex": book}), root); err != nil {
		t.Fatal(err)
	}
	v, err := e.analyzeRoot(ctx, root, func(int, string) {})
	if err != nil {
		t.Fatal(err)
	}
	if v.Analysis.MarkdownCount != 1 || len(v.ReferencedAssets) != 4 || v.Analysis.CanvasBoards != 0 || len(e.resourceNames) != 3 {
		t.Fatal(v.Analysis, len(v.ReferencedAssets))
	}
	for key, name := range e.resourceNames {
		if filepath.Ext(v.ImportAssets[key].FinalName) != filepath.Ext(name) {
			t.Fatal("lost extension", name)
		}
	}
	raw, err := os.ReadFile(filepath.Join(root, "Stack", "Sales", "Receipt.md"))
	if err != nil || !strings.Contains(string(raw), "Clear writing") || strings.Contains(string(raw), "Maybe") {
		t.Fatal(string(raw), err)
	}
}

func TestMigrationEvernoteStack(t *testing.T) {
	const id = "12345678-1234-4321-a321-123456789abc"
	const link = "evernote:///view/37/s1/" + id + "/" + id + "/"
	const target = `<en-export><note><guid>` + id + `</guid><title>Same</title><content><![CDATA[<en-note>Target</en-note>]]></content></note></en-export>`
	const origin = `<en-export><note><title>Same</title><content><![CDATA[<en-note><a href="` + link + `">Other</a></en-note>]]></content></note></en-export>`
	ctx := context.Background()
	books := map[string]string{"Team/A.enex": origin, `Team\B.ENEX`: target}
	for _, duplicate := range []bool{false, true} {
		if duplicate {
			books["Personal/B.enex"] = target
		}
		e := &notebookExport{}
		root := t.TempDir()
		if err := e.readNotebookZip(ctx, migrationArchive(t, "books.zip", books), root); err != nil {
			t.Fatal(err)
		}
		v, err := e.analyzeRoot(ctx, root, func(int, string) {})
		if err != nil {
			t.Fatal(err)
		}
		ref := resolveObsidianMarkdownDestination(v, v.DocsByRel["team/a/same"], link)
		if duplicate {
			if ref.Doc != nil || !strings.Contains(strings.Join(v.Analysis.Warnings, " "), "duplicate Evernote") {
				t.Fatal("ambiguous GUID linked", ref)
			}
		} else if ref.Doc == nil || ref.Doc != v.DocsByRel["team/b/same"] || len(v.Analysis.EvernoteBooks) != 2 {
			t.Fatal("wrong book", ref)
		}
	}
	for _, entries := range []map[string]string{
		{"A.enex": origin, "A/Note.md": "existing"},
		{"A.enex": origin, "B.enex": "<en-export><note>"},
	} {
		if err := readNotebookZip(ctx, migrationArchive(t, "invalid.zip", entries), t.TempDir()); err == nil {
			t.Fatal("accepted mixed or malformed notebook")
		}
	}
}

func TestMigrationEvernoteLinksAndProperties(t *testing.T) {
	const id = "12345678-1234-4321-a321-123456789abc"
	const link = "evernote:///view/37/s1/" + id + "/" + id + "/"
	const section = `<en-crypt cipher="AES" hint="test">YWJj</en-crypt>`
	raw := `<en-export><note><title>First</title><content><![CDATA[<en-note><a href="` + link + `">Other</a>` + section + `</en-note>]]></content>
	<tag>Case</tag><tag>Research, design</tag><note-attributes><reminder-time>20280101T234500Z</reminder-time></note-attributes></note>
	<note><guid>` + id + `</guid><title>Other</title><content><![CDATA[<en-note>Target</en-note>]]></content></note></en-export>`
	ctx := context.Background()
	source := filepath.Join(t.TempDir(), "links.enex")
	if err := os.WriteFile(source, []byte(raw), 0600); err != nil {
		t.Fatal(err)
	}
	root := t.TempDir()
	export := &notebookExport{}
	if err := export.readEvernote(ctx, source, root); err != nil {
		t.Fatal(err)
	}
	v, err := export.analyzeRoot(ctx, root, func(int, string) {})
	if err != nil {
		t.Fatal(err)
	}
	doc := v.DocsByRel["other"]
	if doc == nil || resolveObsidianMarkdownDestination(v, v.Docs[0], link).ID != doc.ID || evernoteLinkID("https://example.com/shard/s1/nl/37/"+id) != "" || evernoteLinkID("https://www.evernote.com/shard/s1/nl/37/"+id) != id {
		t.Fatal("wrong Evernote note identity")
	}
	data, err := os.ReadFile(filepath.Join(root, "media", "1-protected.enml.txt"))
	if err != nil || !strings.Contains(string(data), section) || export.protected != 1 {
		t.Fatal("missing protected section", err)
	}
	if v.properties == nil || !strings.Contains(v.properties.Data, "2028-01-01T23:45:00Z") {
		t.Fatal("lost reminder time")
	}
	types := map[string]string{}
	for _, c := range v.properties.Columns {
		types[c.Name] = c.Type
	}
	if types["Tags"] != "mSelect" || types["Reminder date"] != "date" {
		t.Fatal(types)
	}
}

func TestMigrationPropertyFallback(t *testing.T) {
	var p propertyIndex
	p.add(&obsidianDocPlan{Title: "One"}, []byte("---\ntags: [a, b]\nvalues: [a, a]\nmixed: [x]\n---\n"))
	p.add(&obsidianDocPlan{Title: "Two"}, []byte("---\ntags: [b, c]\nmixed: x\n---\n"))
	if !p.selectable("tags") || p.selectable("values") || p.selectable("mixed") {
		t.Fatal("unsafe list inference")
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

func TestMigrationAnkiFilteredDeck(t *testing.T) {
	raw := migrationDB(t, `CREATE TABLE col(crt,decks);INSERT INTO col VALUES(1704067200,'{"1":{"name":"Original"},"2":{"name":"Filtered"}}');
	CREATE TABLE cards(id,did,ord,queue,due,ivl,reps,lapses,nid,type,odid,odue,data);
	INSERT INTO cards VALUES(11,2,0,2,-42,10,9,2,1,2,1,30,'{"s":8.75,"d":4.125}'),(12,1,0,3,5,1,6,1,1,3,0,0,''),(13,1,0,1,1704100000,0,3,0,1,1,0,0,'{}'),
	(14,1,0,-2,5,1,6,1,1,2,0,0,''),(15,1,0,-1,1,0,0,0,1,0,0,0,'');
	CREATE TABLE notes(id,flds,tags);INSERT INTO notes VALUES(1,'Q'||char(31)||'A','')`)
	file := migrationArchive(t, "schedule.apkg", map[string]string{"collection.anki2": string(raw)})
	cards, err := readAnki(context.Background(), file, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	c := cards["Card 11.md"]
	if cards["Card 14.md"].pausedUntil <= 0 || cards["Card 15.md"].pausedUntil != -1 {
		t.Fatal("paused cards would be immediately due")
	}
	if c.deck != "Original" || c.schedule.Stability != 8.75 || c.schedule.Difficulty != 4.125 || c.schedule.Due.Unix() != 1706659200 {
		t.Fatal(c)
	}
	if d := cards["Card 12.md"].schedule; d.State != fsrs.Relearning || d.Reps != 6 || d.Lapses != 1 || d.Due.Unix() != 1704499200 {
		t.Fatal(d)
	}
	if d := cards["Card 13.md"].schedule; d.State != fsrs.Learning || d.Reps != 3 || d.Due.Unix() != 1704100000 {
		t.Fatal(d)
	}
}

func TestMigrationAnkiPrompts(t *testing.T) {
	m := ankiModel{Flds: []ankiField{{Name: "Text"}, {Name: "Hint", Ord: 1}}, Tmpls: []ankiTemplate{{
		QFmt: `{{Subdeck}}: {{cloze:Text}} {{hint:Hint}} {{type:cloze:Text}}`, AFmt: `{{FrontSide}}<br>{{cloze:Text}}`}}}
	var p ankiPrompt
	sides, err := m.render([]string{`{{c1::A}} {{c2::<b>B</b>::letter}} and {{c2::C}}`, `<i>Second</i> &amp; third`}, 1, "Course::Letters", "", &p)
	if err != nil || p.Answer != "B, C" || len(p.Hints) != 1 || p.Hints[0] != "Second & third" || !strings.Contains(sides[0], "Letters: A [letter]") || strings.Contains(sides[0], "Second") {
		t.Fatal(p, sides, err)
	}
	m.Tmpls[0].QFmt = `{{type:Text}} {{type:Hint}}`
	if _, err = m.render([]string{"A", "B"}, 0, "Course", "", &ankiPrompt{}); err == nil {
		t.Fatal("conflicting typing targets accepted")
	}
}

func TestMigrationTemplateAnki(t *testing.T) {
	raw := migrationDB(t, `CREATE TABLE col(crt,decks,models);INSERT INTO col VALUES(1704067200,'{"1":{"name":"Geography"}}','{"9":{"name":"Places","flds":[{"name":"City","ord":0},{"name":"Country","ord":1}],"tmpls":[{"ord":2,"name":"Reverse","qfmt":"Capital of {{text:Country}}?","afmt":"{{FrontSide}}<br>{{#City}}{{City}}{{/City}}{{^City}}Unknown{{/City}}"}]}}');
	CREATE TABLE cards(id,did,ord,queue,due,ivl,reps,lapses,nid); INSERT INTO cards VALUES(1,1,2,0,1,0,0,0,2);
	CREATE TABLE notes(id,mid,flds,tags);INSERT INTO notes VALUES(2,9,'Dublin'||char(31)||'<b>Ireland</b>','quiz')`)
	root := t.TempDir()
	file := migrationArchive(t, "custom.apkg", map[string]string{"collection.anki2": string(raw)})
	if _, err := readAnki(context.Background(), file, root); err != nil {
		t.Fatal(err)
	}
	page, err := os.ReadFile(filepath.Join(root, "Card 1.md"))
	if err != nil || !strings.HasPrefix(string(page), "# Capital of Ireland?") || !strings.Contains(string(page), "Dublin") || strings.Contains(string(page), "Unknown") {
		t.Fatal(err, string(page))
	}
	parts, err := ankiClozeFields([]string{"{{c1::The river {{c2::Nile::name}}::region}}"}, 1)
	if err != nil || parts[0] != "The river [name]" || parts[1] != "The river <b>Nile</b>" {
		t.Fatal(err, parts)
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
