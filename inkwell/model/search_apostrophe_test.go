package model

import (
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/icha-senpai/note/inkwell/conf"
	"github.com/icha-senpai/note/inkwell/sql"
	"github.com/icha-senpai/note/inkwell/util"
)

func TestApostropheSearchIntegration(t *testing.T) {
	root := os.Getenv("SCRIBLI_APOSTROPHE_FIXTURE")
	if root == "" {
		root = filepath.Join(t.TempDir(), "fixture")
		cmd := exec.Command(os.Args[0], "-test.run=^TestApostropheSearchIntegration$", "-test.v")
		cmd.Env = append(os.Environ(), "SCRIBLI_APOSTROPHE_FIXTURE="+root)
		out, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatalf("isolated search fixture: %v\n%s", err, out)
		}
		t.Log(string(out))
		return
	}
	if err := os.Mkdir(root, 0700); err != nil {
		t.Fatalf("create fresh isolated fixture: %v", err)
	}
	util.TempDir, util.DataDir, util.HistoryDir = root, filepath.Join(root, "data"), filepath.Join(root, "history")
	util.AssetContentDBPath, util.HistoryDBPath = filepath.Join(root, "assets.db"), filepath.Join(root, "history.db")
	util.DBPath, util.BlockTreeDBPath, util.QueueDir = filepath.Join(root, "main.db"), filepath.Join(root, "blocktree.db"), filepath.Join(root, "queue")
	for _, dir := range []string{util.DataDir, util.HistoryDir} {
		if err := os.MkdirAll(dir, 0700); err != nil {
			t.Fatal(err)
		}
	}
	Conf = NewAppConf()
	Conf.Search = conf.NewSearch()
	Conf.Editor = conf.NewEditor()
	Conf.Editor.HistoryRetentionDays = 365
	sql.InitDatabase(true)
	sql.InitAssetContentDatabase(false)
	sql.InitHistoryDatabase(false)
	const boxID = "20260101000000-abcdefg"
	const id = "20260101000001-abcdefg"
	const content = `It's O'Reilly "quote" alpha beta`
	sql.IndexAssetContentsQueue([]*sql.AssetContent{{ID: id, Name: "example", Ext: ".txt", Path: "assets/test.txt", Size: 10, Updated: 1, Content: content}})
	sql.FlushAssetContentQueue()
	created := strconv.FormatInt(time.Now().Unix(), 10)
	sql.IndexHistoriesQueue([]*sql.History{{ID: id, Type: HistoryTypeDoc, Op: "update", Title: content, Content: content, Path: "2026-update/" + boxID + "/" + id + ".sy", Created: created}})
	sql.FlushHistoryQueue()
	dek, err := util.GenerateDEK()
	if err != nil {
		t.Fatal(err)
	}
	if err := sql.OpenEncryptedDB(boxID, dek); err != nil {
		t.Fatal(err)
	}
	defer sql.CloseEncryptedDB(boxID)
	db := sql.GetEncryptedDB(boxID)
	values := []any{id, "", id, "", boxID, "/" + id + ".sy", "", content, "", "", "", content, "", content, len(content), "d", "", "", 0, created, created}
	if _, err := db.Exec("INSERT INTO blocks VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)", values...); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec("INSERT INTO blocks_fts(blocks_fts) VALUES('rebuild')"); err != nil {
		t.Fatal(err)
	}
	if err := sql.Exec("INSERT INTO blocks VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)", values...); err != nil {
		t.Fatal(err)
	}
	if err := sql.Exec("INSERT INTO blocks_fts(blocks_fts) VALUES('rebuild')"); err != nil {
		t.Fatal(err)
	}
	for _, query := range []string{"it's", "O'Reilly", `O'Reilly "quote"`, "it's alpha", "  O'Reilly  ", "  O'Reilly  alpha  "} {
		t.Run(query, func(t *testing.T) {
			asset, count := fullTextSearchAssetContentByKeyword(strings.TrimSpace(query), "", nil, "", 1, 20)
			if count != 1 || len(asset) != 1 || asset[0].ID != id {
				t.Errorf("bound asset search: count=%d results=%v", count, asset)
			}
			if got := GetAssetContent(id, strings.TrimSpace(query), 0); got == nil || got.ID != id {
				t.Errorf("bound asset content: %#v", got)
			}
			ftsQuery := stringQuery(query)
			for _, scope := range []string{"", boxID} {
				blocks, count, roots := fullTextSearchByFTSInBox(ftsQuery, "", "", nil, nil, "1=1", "", "", 0, 1, 20, scope)
				if len(blocks) != 1 || count != 1 || roots != 1 || blocks[0].ID != id {
					t.Errorf("FTS list/count in %q: %d/%d/%d", scope, len(blocks), count, roots)
				}
				refs := fullTextSearchRefBlockInBox(query, 0, true, scope)
				if len(refs) != 1 || refs[0].ID != id {
					t.Errorf("reference search in %q: %#v", scope, refs)
				}
				if highlights := highlightByFTSInBox(ftsQuery, "1=1", id, scope); len(highlights) == 0 {
					t.Errorf("document highlight in %q produced no matches", scope)
				}
			}
			history, pages, total := FullTextSearchHistory(query, "%", "all", HistoryTypeDoc, 1)
			items := FullTextSearchHistoryItems(created, query, "%", "all", HistoryTypeDoc)
			if len(history) != 1 || pages != 1 || total != 1 || len(items) != 1 ||
				(len(history) == 1 && history[0] != created) || (len(items) == 1 && items[0].Title != content) {
				t.Errorf("history list/items: %v pages=%d count=%d items=%d", history, pages, total, len(items))
			}
		})
	}
	empty := stringQuery("  ")
	if strings.Contains(empty, "''") {
		t.Fatalf("whitespace query was SQL escaped: %q", empty)
	}
}
