// Scribli - Refactor your thinking
// SPDX-License-Identifier: AGPL-3.0-or-later

package model

import (
	"bytes"
	"encoding/json"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"testing"
	"time"

	"github.com/icha-senpai/note/inkwell/av"
	"github.com/icha-senpai/note/inkwell/conf"
	"github.com/icha-senpai/note/inkwell/sql"
	"github.com/icha-senpai/note/inkwell/util"
	"github.com/icha-senpai/note/third_party/forks/dejavu"
	"github.com/icha-senpai/note/third_party/forks/dejavu/cloud"
	"github.com/icha-senpai/note/third_party/forks/eventbus"
	"github.com/icha-senpai/note/third_party/forks/lute/ast"
	"github.com/studio-b12/gowebdav"
	"golang.org/x/net/webdav"
)

func syncFixture(t *testing.T, backend string) func() cloud.Cloud {
	t.Helper()
	if backend == "s3" {
		return newSyncBucket(t).client
	}
	root := t.TempDir()
	if backend == "webdav" {
		server := httptest.NewServer(&webdav.Handler{FileSystem: webdav.Dir(root), LockSystem: webdav.NewMemLS()})
		t.Cleanup(server.Close)
		return func() cloud.Cloud {
			return cloud.NewWebDAV(&cloud.BaseCloud{Conf: &cloud.Conf{Dir: "main", AvailableSize: 1 << 30, WebDAV: &cloud.ConfWebDAV{ConcurrentReqs: 2}}}, gowebdav.NewClient(server.URL, "", ""))
		}
	}
	return func() cloud.Cloud {
		return cloud.NewLocal(&cloud.BaseCloud{Conf: &cloud.Conf{Dir: "main", Local: &cloud.ConfLocal{Endpoint: root}}})
	}
}

func TestPrivateDatabaseCheckpointLocalSnapshot(t *testing.T) {
	for _, backend := range []string{"folder", "webdav", "s3"} {
		t.Run(backend, func(t *testing.T) { checkPrivateSnapshot(t, syncFixture(t, backend)) })
	}
}

func setupPrivateSnapshot(t *testing.T) *fileOperationTestFixture {
	t.Helper()
	f := setupFileOperationTest(t)
	ws, hist, repo, tmp, cfg := util.WorkspaceDir, util.HistoryDir, util.RepoDir, util.TempDir, util.ConfDir
	t.Cleanup(func() {
		util.WorkspaceDir, util.HistoryDir, util.RepoDir, util.TempDir, util.ConfDir = ws, hist, repo, tmp, cfg
	})
	root := filepath.Dir(util.DataDir)
	util.WorkspaceDir, util.HistoryDir, util.RepoDir, util.TempDir, util.ConfDir = root, filepath.Join(root, "history"), filepath.Join(root, "repo"), filepath.Join(root, "temp"), filepath.Join(root, "conf")
	Conf.Editor, Conf.Repo, Conf.Sync = conf.NewEditor(), conf.NewRepo(), conf.NewSync()
	Conf.Sync.Provider = conf.ProviderDisabled
	Conf.System = &conf.System{ID: "isolated", Name: "test", OS: "windows"}
	Conf.Repo.Key = bytes.Repeat([]byte{4}, 32)
	box := f.box.ID
	settings := f.box.GetConf()
	settings.Encrypted = true
	if err := f.box.SaveConf(settings); err != nil {
		t.Fatal(err)
	}
	setDEKForTest(box, bytes.Repeat([]byte{6}, 32))
	t.Cleanup(func() { ClearDEK(box) })
	return f
}

func TestHistoricalDatabaseSources(t *testing.T) {
	f := setupFileOperationTest(t)
	Conf.Editor = conf.NewEditor()
	old := util.AttrViewLangs
	util.AttrViewLangs = map[string]map[string]any{util.Lang: {"table": "Table", "key": "Title", "select": "Select", "gallery": "Gallery", "kanban": "Board"}}
	t.Cleanup(func() { util.AttrViewLangs = old })
	missing := ast.NewNodeID()
	for _, layout := range []av.LayoutType{av.LayoutTypeTable, av.LayoutTypeCalendar, av.LayoutTypeGallery, av.LayoutTypeKanban} {
		t.Run(string(layout), func(t *testing.T) {
			db := av.NewAttributeView(ast.NewNodeID())
			primary := db.GetBlockKeyValues()
			view := db.Views[0]
			field := &av.BaseField{ID: primary.Key.ID}
			switch layout {
			case av.LayoutTypeGallery:
				view = av.NewGalleryView()
				view.Gallery.CoverFrom = av.CoverFromContentBlock
				view.Gallery.CardFields = []*av.ViewGalleryCardField{{BaseField: field}}
			case av.LayoutTypeKanban:
				view = av.NewKanbanView()
				view.Kanban.CoverFrom = av.CoverFromContentBlock
				view.Kanban.Fields = []*av.ViewKanbanField{{BaseField: field}}
			case av.LayoutTypeCalendar:
				view.LayoutType = layout
				view.Calendar = &av.CalendarConfig{}
			}
			db.Views = []*av.View{view}
			db.ViewID = view.ID
			links := map[string]string{ast.NewNodeID(): f.sourceID, missing: missing, ast.NewNodeID(): ast.NewNodeID()}
			for item, source := range links {
				primary.Values = append(primary.Values, &av.Value{ID: ast.NewNodeID(), KeyID: primary.Key.ID, Type: av.KeyTypeBlock, BlockID: item, Block: &av.ValueBlock{ID: source, Content: "Saved title"}})
				view.ItemIDs = append(view.ItemIDs, item)
			}
			raw, err := json.Marshal(db)
			if err != nil {
				t.Fatal(err)
			}
			live := av.NewAttributeView(db.ID)
			if err = json.Unmarshal(raw, live); err != nil {
				t.Fatal(err)
			}
			live.MakeProjection()
			current := sql.RenderView(live, live.Views[0], "", false).(av.Collection).GetItems()
			if len(current) != 1 || current[0].GetBlockValue().Block.ID != f.sourceID {
				t.Fatal("live preview did not resolve source IDs independently of record IDs")
			}
			switch card := current[0].(type) {
			case *av.GalleryCard:
				if card.CoverContent == "" {
					t.Fatal("missing live gallery cover")
				}
			case *av.KanbanCard:
				if card.CoverContent == "" {
					t.Fatal("missing live board cover")
				}
			}
			db.MakeHistoricalProjection()
			items := sql.RenderView(db, view, "", false).(av.Collection).GetItems()
			if len(items) != len(links) {
				t.Fatalf("got %d captured rows", len(items))
			}
			for _, item := range items {
				v := item.GetBlockValue()
				if v.IsDetached || v.Block.ID != links[item.GetID()] || v.Block.Content != "Saved title" {
					t.Fatal("changed saved identity or title", v)
				}
				switch card := item.(type) {
				case *av.GalleryCard:
					if card.CoverContent != "" {
						t.Fatal("loaded live gallery cover")
					}
				case *av.KanbanCard:
					if card.CoverContent != "" {
						t.Fatal("loaded live board cover")
					}
				}
			}
		})
	}
}

func TestCapturedRelationshipVersions(t *testing.T) {
	f := setupPrivateSnapshot(t)
	box := f.box.ID
	old := util.AttrViewLangs
	util.AttrViewLangs = map[string]map[string]any{util.Lang: {"table": "Table", "key": "Title", "select": "Select"}}
	t.Cleanup(func() { util.AttrViewLangs = old })
	makeDB := func(title string) (*av.AttributeView, *av.Value) {
		db := av.NewAttributeView(ast.NewNodeID())
		col := db.GetBlockKeyValues()
		row := &av.Value{ID: ast.NewNodeID(), KeyID: col.Key.ID, Type: av.KeyTypeBlock, BlockID: ast.NewNodeID(), IsDetached: true, Block: &av.ValueBlock{Content: title}}
		col.Values = []*av.Value{row}
		db.Views[0].ItemIDs = []string{row.BlockID}
		return db, row
	}
	add := func(db *av.AttributeView, key *av.Key, row *av.Value, value *av.Value) {
		value.ID, value.KeyID, value.BlockID, value.Type = ast.NewNodeID(), key.ID, row.BlockID, key.Type
		db.KeyValues = append(db.KeyValues, &av.KeyValues{Key: key, Values: []*av.Value{value}})
		view := db.Views[0]
		view.Table.Columns = append(view.Table.Columns, &av.ViewTableColumn{BaseField: &av.BaseField{ID: key.ID}})
	}
	a, row := makeDB("Project")
	b, target := makeDB("Captured task")
	hours := av.NewKey(ast.NewNodeID(), "Hours", "", av.KeyTypeNumber)
	amount := &av.Value{Number: av.NewFormattedValueNumber(7, av.NumberFormatNone)}
	add(b, hours, target, amount)
	link := av.NewKey(ast.NewNodeID(), "Tasks", "", av.KeyTypeRelation)
	link.Relation = &av.Relation{AvID: b.ID}
	add(a, link, row, &av.Value{Relation: &av.ValueRelation{BlockIDs: []string{target.BlockID}}})
	total := av.NewKey(ast.NewNodeID(), "Total", "", av.KeyTypeRollup)
	total.Rollup = &av.Rollup{RelationKeyID: link.ID, KeyID: hours.ID, Calc: &av.RollupCalc{Operator: av.CalcOperatorSum}}
	add(a, total, row, &av.Value{Rollup: &av.ValueRollup{Contents: []*av.Value{{Type: av.KeyTypeNumber, Number: av.NewFormattedValueNumber(99, av.NumberFormatNone)}}}})
	write := func(root string, db *av.AttributeView) {
		t.Helper()
		dir := filepath.Join(root, box, "storage", "av")
		if err := os.MkdirAll(dir, 0700); err != nil {
			t.Fatal(err)
		}
		raw, err := json.Marshal(db)
		if err != nil {
			t.Fatal(err)
		}
		data, err := av.EncryptAVData(box, db.ID, raw)
		if err != nil {
			t.Fatal(err)
		}
		if err = os.WriteFile(filepath.Join(dir, db.ID+".json"), data, 0600); err != nil {
			t.Fatal(err)
		}
	}
	date := time.Date(2024, 1, 1, 12, 0, 0, 0, time.Local)
	history := filepath.Join(util.HistoryDir, date.Format("2006-01-02-150405")+"-update")
	write(history, a)
	write(util.DataDir, a)
	write(util.DataDir, b)
	index, err := IndexRepo("Linked task")
	if err != nil {
		t.Fatal(err)
	}
	target.Block.Content = "Live task"
	amount.Number = av.NewFormattedValueNumber(42, av.NumberFormatNone)
	write(util.DataDir, b)
	check := func(view av.Viewable, err error, label string, sum float64) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
		items := view.(av.Collection).GetItems()
		if len(items) != 1 {
			t.Fatal("lost source row")
		}
		relation := items[0].GetValue(link.ID)
		rollup := items[0].GetValue(total.ID).Rollup
		if len(relation.Relation.BlockIDs) != 1 || relation.Relation.BlockIDs[0] != target.BlockID || relation.String(false) != label {
			t.Fatal("wrong relationship", relation.String(false), label)
		}
		if label == "" {
			if !rollup.Unavailable || len(rollup.Contents) != 0 {
				t.Fatal("missing target produced a total")
			}
		} else if rollup.Unavailable || len(rollup.Contents) != 1 || rollup.Contents[0].Number.Content != sum {
			t.Fatal("wrong captured total", rollup)
		}
	}
	read := func(label string, sum float64) {
		t.Helper()
		v, _, err := RenderHistoryAttributeView("", a.ID, "", "", 1, 20, nil, strconv.FormatInt(date.Unix(), 10))
		check(v, err, label, sum)
	}
	read("", 0)
	v, _, err := RenderRepoSnapshotAttributeView(index, a.ID)
	check(v, err, "Captured task", 7)
	target.Block.Content = "History task"
	amount.Number = av.NewFormattedValueNumber(0, av.NumberFormatNone)
	write(history, b)
	read("History task", 0)

	// A partial capture must not present the surviving task's hours as a total.
	second := ast.NewNodeID()
	links, _ := a.GetKeyValues(link.ID)
	links.Values[0].Relation.BlockIDs = []string{target.BlockID, second}
	amount.Number = av.NewFormattedValueNumber(11, av.NumberFormatNone)
	write(history, a)
	write(history, b)
	load := func() av.Item {
		t.Helper()
		view, _, err := RenderHistoryAttributeView("", a.ID, "", "", 1, 20, nil, strconv.FormatInt(date.Unix(), 10))
		if err != nil {
			t.Fatal(err)
		}
		items := view.(av.Collection).GetItems()
		if len(items) != 1 {
			t.Fatal("missing project")
		}
		return items[0]
	}
	project := load()
	relation := project.GetValue(link.ID)
	if ids := relation.Relation.BlockIDs; len(ids) != 2 || ids[0] != target.BlockID || ids[1] != second || relation.String(false) != "History task" {
		t.Fatal("partial history lost a link or its surviving label")
	}
	partial := project.GetValue(total.ID)
	if !partial.Rollup.Unavailable || len(partial.Rollup.Contents) != 0 {
		t.Fatal("partial sum presented as complete", partial.Rollup)
	}
	for _, op := range []av.FilterOperator{av.FilterOperatorIsEmpty, av.FilterOperatorIsNotEmpty} {
		filter := &av.ViewFilter{Column: total.ID, Operator: op, Value: &av.Value{Type: av.KeyTypeRollup}}
		if partial.Filter(filter, a, row.BlockID, nil, nil) {
			t.Fatal("unknown total matched", op)
		}
	}

	// The second task exists but has no Hours cell. The first task now
	// legitimately contributes the entire sum.
	primary := b.GetBlockKeyValues()
	primary.Values = append(primary.Values, &av.Value{ID: ast.NewNodeID(), KeyID: primary.Key.ID, Type: av.KeyTypeBlock, BlockID: second, IsDetached: true, Block: &av.ValueBlock{Content: "Not estimated"}})
	b.Views[0].ItemIDs = append(b.Views[0].ItemIDs, second)
	write(history, b)
	complete := load().GetValue(total.ID).Rollup
	if complete.Unavailable || len(complete.Contents) != 1 || complete.Contents[0].Number.Content != 11 {
		t.Fatal("blank field treated as missing record", complete)
	}
}

func TestEncryptedCalendarRepositorySnapshot(t *testing.T) {
	f := setupPrivateSnapshot(t)
	box, id := f.box.ID, ast.NewNodeID()
	oldLangs := util.AttrViewLangs
	util.AttrViewLangs = map[string]map[string]any{util.Lang: {"table": "Table", "key": "Title", "select": "Select"}}
	t.Cleanup(func() { util.AttrViewLangs = oldLangs })
	db := av.NewAttributeView(id)
	db.Spec = av.PresentationSpec
	view := db.Views[0]
	view.LayoutType = av.LayoutTypeCalendar
	entered, edited := ast.NewNodeID(), ast.NewNodeID()
	view.Calendar = &av.CalendarConfig{DateKeyID: edited}
	for _, key := range []*av.Key{av.NewKey(entered, "Entered", "", av.KeyTypeCreated), av.NewKey(edited, "Edited", "", av.KeyTypeUpdated)} {
		db.KeyValues = append(db.KeyValues, &av.KeyValues{Key: key})
		view.Table.Columns = append(view.Table.Columns, &av.ViewTableColumn{BaseField: &av.BaseField{ID: key.ID}})
	}
	primary := db.GetBlockKeyValues()
	first, blank := ast.NewNodeID(), ast.NewNodeID()
	for _, item := range []string{first, blank} {
		primary.Values = append(primary.Values, &av.Value{ID: ast.NewNodeID(), BlockID: item, KeyID: primary.Key.ID, Type: av.KeyTypeBlock, IsDetached: true, Block: &av.ValueBlock{Content: "Private entry"}})
		view.ItemIDs = append(view.ItemIDs, item)
	}
	const created, updated = 1550000000123, 1560000000456
	primary.Values[0].Block.Created, primary.Values[0].Block.Updated = created, updated
	dir := filepath.Join(util.DataDir, box, "storage", "av")
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(dir, id+".json")
	write := func() []byte {
		t.Helper()
		raw, err := json.Marshal(db)
		if err != nil {
			t.Fatal(err)
		}
		sealed, err := av.EncryptAVData(box, id, raw)
		if err != nil {
			t.Fatal(err)
		}
		if err = os.WriteFile(file, sealed, 0600); err != nil {
			t.Fatal(err)
		}
		return sealed
	}
	write()
	index, err := IndexRepo("Calendar before edits")
	if err != nil {
		t.Fatal(err)
	}
	for _, row := range primary.Values {
		row.Block.Created, row.Block.Updated = 1700000000000, 1710000000000
	}
	live := write()
	check := func() {
		t.Helper()
		result, _, err := RenderRepoSnapshotAttributeView(index, id)
		if err != nil {
			t.Fatal(err)
		}
		table, ok := result.(*av.Table)
		if !ok || table.Calendar == nil || table.Calendar.DateKeyID != edited || len(table.Rows) != 2 {
			t.Fatal("missing saved calendar")
		}
		for _, row := range table.Rows {
			a, b := row.GetValue(entered), row.GetValue(edited)
			if row.ID == first {
				if a.IsBlank() || b.IsBlank() || a.Created.Content != created || b.Updated.Content != updated {
					t.Fatal("wrong captured dates", a, b)
				}
			} else if row.ID != blank || !a.IsBlank() || !b.IsBlank() {
				t.Fatal("invented snapshot dates", a, b)
			}
		}
	}
	check()
	ClearDEK(box)
	if result, db, err := RenderRepoSnapshotAttributeView(index, id); err == nil || result != nil || db != nil {
		t.Fatal("locked snapshot returned private data")
	}
	setDEKForTest(box, bytes.Repeat([]byte{6}, 32))
	check()
	if got, err := os.ReadFile(file); err != nil || !bytes.Equal(got, live) {
		t.Fatal("snapshot read changed live database", err)
	}
}

func checkPrivateSnapshot(t *testing.T, provider func() cloud.Cloud) {
	f := setupPrivateSnapshot(t)
	box, id := f.box.ID, ast.NewNodeID()
	db := av.AttributeView{ID: id, Spec: 5, KeyValues: []*av.KeyValues{{Key: &av.Key{ID: ast.NewNodeID(), Type: av.KeyTypeBlock}}}}
	raw, _ := json.Marshal(db)
	raw = append([]byte(`{"future":9007199254740993,`), raw[1:]...)
	cipher, err := av.EncryptAVData(box, id, raw)
	if err != nil {
		t.Fatal(err)
	}
	dir := filepath.Join(util.DataDir, box, "storage", "av")
	if err = os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(filepath.Join(dir, id+".json"), cipher, 0600); err != nil {
		t.Fatal(err)
	}
	cp, err := saveDatabaseCheckpoint(box, id, "Private baseline", resourceHash(raw))
	if err != nil {
		t.Fatal(err)
	}
	audit, err := auditCheckpoints(box, id)
	if err != nil || audit.Verified != 1 || audit.Recoverable != 0 || audit.Damaged != 0 || audit.Copies[0].Labels[0] != cp.ID {
		t.Fatal("encrypted checkpoint verification", audit, err)
	}
	state := &knowledgeState{revision: "baseline", workspace: NotebookWorkspace{Widgets: []DashboardWidget{{ID: ast.NewNodeID(), Object: f.sourceID, Name: "Status"}}}, captures: map[string]*NotebookCapture{f.sourceID: {Text: "Private project status"}}}
	request := KnowledgeRequest{Action: "preview_dashboard", Notebook: box, CheckpointName: "First review"}
	review, err := state.dashboardCopy(request, "http")
	if err != nil {
		t.Fatal(err)
	}
	request.Action, request.Plan = "save_dashboard", review.Plan
	saved, err := state.dashboardCopy(request, "http")
	if err != nil {
		t.Fatal(err)
	}
	// The second device must receive the recovery base as well as the
	// newer database revision produced by a zero-change schedule tick.
	ledger, row := ast.NewNodeID(), ast.NewNodeID()
	original, _ := json.Marshal(av.AttributeView{ID: ledger, Spec: 5, KeyValues: []*av.KeyValues{
		{Key: av.NewKey(ast.NewNodeID(), "Title", "", av.KeyTypeBlock), Values: []*av.Value{{BlockID: row, Type: av.KeyTypeBlock, Block: &av.ValueBlock{Content: "Private task"}}}},
		{Key: av.NewKey("status", "Status", "", av.KeyTypeText)},
	}})
	encrypted, err := av.EncryptAVData(box, ledger, original)
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(filepath.Join(dir, ledger+".json"), encrypted, 0600); err != nil {
		t.Fatal(err)
	}
	start := time.Date(2026, 2, 1, 10, 0, 0, 0, time.UTC)
	action := DatabaseAction{ID: ast.NewNodeID(), Name: "Review", Field: "status", Value: "Reviewed", Trigger: "schedule", Start: start.Format(time.RFC3339), EveryMinutes: 1, source: "local-ui"}
	for _, now := range []time.Time{start, start.Add(time.Minute)} {
		if err = action.runScheduled(box, ledger, "reviewed", now); err != nil {
			t.Fatal(err)
		}
	}
	snapshot, err := IndexRepo("Retained database")
	if err != nil {
		t.Fatal(err)
	}
	local, err := newLocalRepository()
	if err != nil {
		t.Fatal(err)
	}
	index, err := local.GetIndex(snapshot)
	if err != nil {
		t.Fatal(err)
	}
	files, err := local.GetFiles(index)
	if err != nil {
		t.Fatal(err)
	}
	prefix := "/" + box + "/storage/database-checkpoints/" + id + "/"
	var metadata, payload bool
	for _, file := range files {
		if file.Path != prefix+cp.ID+".json" && file.Path != prefix+cp.Revision+".data" {
			continue
		}
		encrypted, e := local.OpenFile(file)
		if e != nil || !util.IsCiphertext(encrypted) {
			t.Fatal("snapshot lost notebook encryption", e)
		}
		data, e := knowledgeCrypt(box, encrypted, false)
		if e != nil {
			t.Fatal(e)
		}
		if file.Path == prefix+cp.ID+".json" {
			var restored DatabaseCheckpoint
			metadata = json.Unmarshal(data, &restored) == nil && restored.ID == cp.ID && restored.Name == cp.Name && restored.Revision == cp.Revision
		} else {
			payload = bytes.Equal(data, raw)
		}
	}
	if !metadata || !payload {
		t.Fatalf("incomplete local snapshot: descriptor=%v native bytes=%v", metadata, payload)
	}
	// Independent provider clients share only the isolated test destination.
	sender, err := newRepositoryWithCloud(provider())
	if err != nil {
		t.Fatal(err)
	}
	ctx := map[string]any{eventbus.CtxPushMsg: eventbus.CtxPushMsgToNone}
	upload, err := sender.PreviewSync(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = sender.SyncUploadChecked(ctx, upload); err != nil {
		t.Fatal(err)
	}
	second := t.TempDir()
	destination := filepath.Join(second, "data")
	if err = os.MkdirAll(destination, 0700); err != nil {
		t.Fatal(err)
	}
	receiver, err := dejavu.NewRepo(destination, filepath.Join(second, "repo"), filepath.Join(second, "history"), filepath.Join(second, "temp"), "receiver", "test", "windows", Conf.Repo.Key, nil, provider())
	if err != nil {
		t.Fatal(err)
	}
	// The initial index needs a shared file; seed only the encrypted
	// database, not the checkpoint being tested.
	seed := filepath.Join(destination, box, "storage", "av", id+".json")
	if err = os.MkdirAll(filepath.Dir(seed), 0700); err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(seed, cipher, 0600); err != nil {
		t.Fatal(err)
	}
	if _, err = receiver.Index("Initial device", true, ctx); err != nil {
		t.Fatal(err)
	}
	download, err := receiver.PreviewSync(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if download.Remote < 2 {
		t.Fatalf("unexpected receiver preview: %+v", download)
	}
	if _, _, err = receiver.SyncDownloadChecked(ctx, download); err != nil {
		t.Fatal(err)
	}
	receivedDir := filepath.Join(destination, box, "storage", "database-checkpoints", id)
	received, err := readCheckpoint(box, id, receivedDir, cp.ID+".json")
	if err != nil || received.Name != cp.Name || received.Revision != cp.Revision {
		t.Fatal("synced metadata unavailable", err)
	}
	recovered, err := checkpointData(box, receivedDir, received.Revision)
	if err != nil || !bytes.Equal(raw, recovered) {
		t.Fatal("sync changed native database bytes", err)
	}
	dashDir := filepath.Join(destination, box, "storage", "dashboard-checkpoints")
	_, image, err := readDashboardCopy(box, dashDir, saved.DashboardCopy.ID, true)
	if err != nil || len(image.Widgets) != 1 || image.Widgets[0].Excerpt != "Private project status" {
		t.Fatal("incomplete synced dashboard", err)
	}
	secondStorage := filepath.Join(destination, box, "storage")
	sealed, err := os.ReadFile(filepath.Join(secondStorage, "av", ledger+".json"))
	if err != nil || !util.IsCiphertext(sealed) {
		t.Fatal("missing encrypted schedule", err)
	}
	live, err := av.DecryptAVData(box, ledger, sealed)
	if err != nil {
		t.Fatal(err)
	}
	log, err := databaseExecutions(live)
	if err != nil || len(log) != 2 || log[0].Count != 1 || log[1].Count != 0 {
		t.Fatal("incomplete synced receipts", log, err)
	}
	recoveryDir := filepath.Join(secondStorage, "database-recovery")
	base, err := recoveryRevision(recoveryDir, box, ledger, resourceHash(live))
	if err != nil || base == "" || base == resourceHash(live) {
		t.Fatal("missing synced recovery pointer", err)
	}
	payloadBytes, err := readKnowledgeData(filepath.Join(recoveryDir, base+".json"), box)
	var prior databaseRecovery
	if err != nil || json.Unmarshal(payloadBytes, &prior) != nil || prior.Revision != base || prior.Execution == nil || prior.Execution.ID != log[0].ID || !bytes.Equal(prior.Original, original) {
		t.Fatal("incomplete synced undo", err)
	}
	ClearDEK(box)
	if _, err = recoveryRevision(recoveryDir, box, ledger, resourceHash(live)); err == nil {
		t.Fatal("read synced receipt pointer while locked")
	}
}

func TestKeepEncryptedDatabaseHistory(t *testing.T) {
	f := setupFileOperationTest(t)
	Conf.Sync, Conf.Editor = conf.NewSync(), conf.NewEditor()
	Conf.Editor.HistoryRetentionDays = 30
	old := util.HistoryDir
	util.HistoryDir = t.TempDir()
	t.Cleanup(func() { util.HistoryDir = old })
	box, id := f.box.ID, ast.NewNodeID()
	cfg := f.box.GetConf()
	cfg.Encrypted = true
	if err := f.box.SaveConf(cfg); err != nil {
		t.Fatal(err)
	}
	setDEKForTest(box, bytes.Repeat([]byte{9}, 32))
	defer ClearDEK(box)
	db := av.AttributeView{ID: id, Spec: 5, Name: "Private old copy", KeyValues: []*av.KeyValues{{Key: &av.Key{ID: ast.NewNodeID(), Type: av.KeyTypeBlock}}}}
	raw, _ := json.Marshal(db)
	cipher, err := av.EncryptAVData(box, id, raw)
	if err != nil {
		t.Fatal(err)
	}
	capture := "2020-02-01-120000-update"
	group := filepath.Join(util.HistoryDir, capture)
	dir := filepath.Join(group, box, "storage", "av")
	if err = os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(dir, id+".json")
	if err = os.WriteFile(file, cipher, 0600); err != nil {
		t.Fatal(err)
	}
	r := &DatabaseReport{Capture: capture}
	data, err := reportData(box, id, r)
	if err != nil || !bytes.Equal(raw, data) || len(r.HistoryWindows) != 1 || !r.HistoryWindows[0].Eligible || !r.HistoryWindows[0].EligibleAt.Equal(time.Date(2020, 3, 2, 12, 0, 1, 0, time.UTC)) {
		t.Fatal(r, err)
	}
	cp, err := retainDatabaseVersion(box, id, "Before", resourceHash(data), capture)
	if err != nil || cp.SourceCapture != capture {
		t.Fatal(cp, err)
	}
	cpDir, _ := checkpointDirectory(box, id)
	preview, err := retireCheckpoint(box, id, cp.ID, "mcp", "", false)
	if err != nil || preview.Remaining != 0 || preview.Bytes <= cp.Bytes {
		t.Fatal(preview, err)
	}
	alias, err := retainDatabaseVersion(box, id, "Alias", cp.Revision, capture)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = retireCheckpoint(box, id, cp.ID, "mcp", preview.Plan, true); err == nil {
		t.Fatal("stale alias plan accepted")
	}
	review, err := retireCheckpoint(box, id, alias.ID, "mcp", "", false)
	if err != nil || review.Remaining != 1 {
		t.Fatal(review, err)
	}
	if _, err = retireCheckpoint(box, id, alias.ID, "http", review.Plan, true); err == nil {
		t.Fatal("cross-channel plan accepted")
	}
	if _, err = retireCheckpoint(box, id, alias.ID, "mcp", review.Plan, true); err != nil {
		t.Fatal(err)
	}
	if _, err = retireCheckpoint(box, id, alias.ID, "mcp", review.Plan, true); err == nil {
		t.Fatal("replayed removal")
	}
	for _, name := range []string{cp.ID + ".json", cp.Revision + ".data"} {
		b, e := os.ReadFile(filepath.Join(cpDir, name))
		if e != nil || !util.IsCiphertext(b) || bytes.Contains(b, []byte(capture)) {
			t.Fatal("unencrypted checkpoint", e)
		}
	}
	if err = os.Rename(group, filepath.Join(util.HistoryDir, "outside-coverage")); err != nil {
		t.Fatal(err)
	}
	if _, err = retainDatabaseVersion(box, id, "Missing", resourceHash(data), capture); err == nil {
		t.Fatal("retained missing history")
	}
	data, err = reportData(box, id, &DatabaseReport{Capture: cp.ID})
	if err != nil || !bytes.Equal(data, raw) {
		t.Fatal("retained version depended on history", err)
	}
	ClearDEK(box)
	if _, err = reportData(box, id, &DatabaseReport{Capture: cp.ID}); err == nil {
		t.Fatal("read locked copy")
	}
	if _, err = retireCheckpoint(box, id, cp.ID, "mcp", preview.Plan, true); err == nil {
		t.Fatal("retired locked copy")
	}
	setDEKForTest(box, bytes.Repeat([]byte{9}, 32))
	if _, err = retireCheckpoint(box, id, cp.ID, "mcp", preview.Plan, true); err != nil {
		t.Fatal(err)
	}
	paths, _ := filepath.Glob(filepath.Join(util.HistoryDir, "*-clean", "checkpoint-*", "*.data"))
	if len(paths) != 1 {
		t.Fatal(paths)
	}
	if stored, e := os.ReadFile(paths[0]); e != nil || !util.IsCiphertext(stored) || bytes.Contains(stored, raw) {
		t.Fatal("retired private data not encrypted", e)
	}
}

func TestRebuildEncryptedCheckpointFromHistory(t *testing.T) {
	f := setupPrivateSnapshot(t)
	box, id := f.box.ID, ast.NewNodeID()
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	db := av.AttributeView{ID: id, Spec: 5, Name: "Private draft", KeyValues: []*av.KeyValues{{Key: &av.Key{ID: ast.NewNodeID(), Type: av.KeyTypeBlock}}}}
	raw, err := json.Marshal(db)
	must(err)
	raw = append(raw[:len(raw)-1], []byte(`,"extension":9007199254740993}`)...)
	cipher, err := av.EncryptAVData(box, id, raw)
	must(err)
	capture := "2025-05-08-112233-update"
	dir := filepath.Join(util.HistoryDir, capture, box, "storage", "av")
	must(os.MkdirAll(dir, 0700))
	source := filepath.Join(dir, id+".json")
	must(os.WriteFile(source, cipher, 0600))
	cp, err := retainDatabaseVersion(box, id, "Earlier", resourceHash(raw), capture)
	must(err)
	root, err := checkpointDirectory(box, id)
	must(err)
	payload := filepath.Join(root, cp.Revision+".data")
	must(os.Rename(payload, payload+".aside"))
	a, err := auditCheckpoints(box, id)
	must(err)
	if len(a.Missing) != 1 || a.Missing[0].Capture != capture || a.Missing[0].Plan == "" {
		t.Fatal(a)
	}
	req := KnowledgeRequest{Notebook: box, DatabaseRevision: cp.Revision, Plan: a.Missing[0].Plan}
	ClearDEK(box)
	if _, err = rebuildCheckpoint(req, id, a); err == nil {
		t.Fatal("repaired while locked")
	}
	setDEKForTest(box, bytes.Repeat([]byte{6}, 32))
	must(os.WriteFile(source, raw, 0600))
	changed, err := auditCheckpoints(box, id)
	must(err)
	if len(changed.Missing) != 1 || changed.Missing[0].Plan != "" {
		t.Fatal("plaintext substituted for private history")
	}
	if _, err = rebuildCheckpoint(req, id, a); err == nil {
		t.Fatal("used stale source")
	}
	must(os.WriteFile(source, cipher, 0600))
	must(os.WriteFile(payload, []byte("competing writer"), 0600))
	if _, err = rebuildCheckpoint(req, id, a); err == nil {
		t.Fatal("replaced competing payload")
	}
	got, err := os.ReadFile(payload)
	must(err)
	if string(got) != "competing writer" {
		t.Fatal("damaged file overwritten")
	}
	must(os.Rename(payload, payload+".competing"))
	restored, err := rebuildCheckpoint(req, id, a)
	must(err)
	if restored.ID != cp.ID || restored.SourceCapture != capture {
		t.Fatal(restored)
	}
	got, err = os.ReadFile(payload)
	must(err)
	if !util.IsCiphertext(got) || bytes.Contains(got, []byte(db.Name)) {
		t.Fatal("unsealed repair")
	}
	got, err = checkpointData(box, root, cp.Revision)
	must(err)
	if !bytes.Equal(got, raw) {
		t.Fatal("repair changed native bytes")
	}
}

func TestCheckpointRecoveryRequiresValidUnnamedPayload(t *testing.T) {
	f := setupFileOperationTest(t)
	Conf.Sync = conf.NewSync()
	box, id := f.box.ID, ast.NewNodeID()
	dir, err := checkpointDirectory(box, id)
	if err != nil {
		t.Fatal(err)
	}
	if err = os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	db := av.AttributeView{ID: id, Spec: 5, KeyValues: []*av.KeyValues{{Key: &av.Key{ID: ast.NewNodeID(), Type: av.KeyTypeBlock}}}}
	raw, _ := json.Marshal(db)
	rev := resourceHash(raw)
	file := filepath.Join(dir, rev+".data")
	if err = os.WriteFile(file, raw, 0600); err != nil {
		t.Fatal(err)
	}
	a, err := auditCheckpoints(box, id)
	if err != nil || a.Recoverable != 1 || a.Verified != 1 {
		t.Fatal(a, err)
	}
	req := KnowledgeRequest{Notebook: box, CheckpointName: "Recovered", DatabaseRevision: rev, Plan: a.Copies[0].Plan}
	damaged := bytes.Clone(raw)
	damaged[0] ^= 1
	if err = os.WriteFile(file, damaged, 0600); err != nil {
		t.Fatal(err)
	}
	a, err = auditCheckpoints(box, id)
	if err != nil || a.Damaged != 1 || a.Recoverable != 0 {
		t.Fatal("same-size corruption not detected", a, err)
	}
	if _, err = recoverCheckpoint(req, id, a); err == nil {
		t.Fatal("accepted stale recovery")
	}
	if err = os.WriteFile(file, raw, 0600); err != nil {
		t.Fatal(err)
	}
	a, err = auditCheckpoints(box, id)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = recoverCheckpoint(req, id, a); err != nil {
		t.Fatal(err)
	}
	a, err = auditCheckpoints(box, id)
	if err != nil || a.Recoverable != 0 || a.Verified != 1 {
		t.Fatal(a, err)
	}
	if _, err = recoverCheckpoint(req, id, a); err == nil {
		t.Fatal("accepted duplicate recovery")
	}
}
