// Scribli - Refactor your thinking
// Copyright (c) 2020-present, Scribli
//
// This program is free software: you can redistribute it and/or modify
// it under the terms of the GNU Affero General Public License as published by
// the Free Software Foundation, either version 3 of the License, or
// (at your option) any later version.
//
// This program is distributed in the hope that it will be useful,
// but WITHOUT ANY WARRANTY; without even the implied warranty of
// MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
// GNU Affero General Public License for more details.
//
// You should have received a copy of the GNU Affero General Public License
// along with this program.  If not, see <https://www.gnu.org/licenses/>.

package treenode

import (
	"database/sql"
	"path/filepath"
	"sync"
	"testing"
	"time"

	_ "github.com/icha-senpai/note/third_party/forks/go-sqlite3"
	"github.com/icha-senpai/note/third_party/forks/lute/ast"
	"github.com/icha-senpai/note/third_party/forks/lute/parse"
)

func lifecycleDB(t *testing.T) {
	t.Helper()
	testDB, err := sql.Open("sqlite3", filepath.Join(t.TempDir(), "blocktree.db"))
	if err != nil {
		t.Fatal(err)
	}
	for _, stmt := range []string{
		"CREATE TABLE blocktrees (id, root_id, parent_id, box_id, path, hpath, updated, type)",
		"INSERT INTO blocktrees VALUES ('test','test','','box','/test.sy','/test','20261108000000','d')",
	} {
		if _, err = testDB.Exec(stmt); err != nil {
			testDB.Close()
			t.Fatal(err)
		}
	}
	initDatabaseLock.Lock()
	previousDB, previousEncrypted := db, IsEncryptedBoxFn
	db = testDB
	IsEncryptedBoxFn = nil
	initDatabaseLock.Unlock()
	t.Cleanup(func() {
		CloseDatabase()
		initDatabaseLock.Lock()
		db, IsEncryptedBoxFn = previousDB, previousEncrypted
		initDatabaseLock.Unlock()
	})
}

func lifecycleTree() *parse.Tree {
	root := &ast.Node{Type: ast.NodeDocument, ID: "20261108000000-aaaaaaa"}
	paragraph := &ast.Node{Type: ast.NodeParagraph, ID: "20261108000000-bbbbbbb"}
	root.AppendChild(paragraph)
	return &parse.Tree{
		ID:    root.ID,
		Root:  root,
		Box:   "box",
		Path:  "/" + root.ID + ".sy",
		HPath: "/concurrent",
	}
}

func TestBlockTreeIndexAndUpsert(t *testing.T) {
	lifecycleDB(t)
	tree := lifecycleTree()
	IndexBlockTree(tree)
	for _, id := range []string{tree.ID, "20261108000000-bbbbbbb"} {
		if block := GetBlockTree(id); block == nil || block.Path != tree.Path {
			t.Fatalf("indexed block %s = %#v", id, block)
		}
	}
	if _, err := exec("UPDATE blocktrees SET path = ? WHERE root_id = ?", "/old.sy", tree.ID); err != nil {
		t.Fatal(err)
	}
	UpsertBlockTree(lifecycleTree())
	for _, id := range []string{tree.ID, "20261108000000-bbbbbbb"} {
		if block := GetBlockTree(id); block == nil || block.Path != tree.Path {
			t.Fatalf("upserted block %s = %#v", id, block)
		}
	}
}

func TestBlockTreeDatabaseLifecycle(t *testing.T) {
	lifecycleDB(t)
	if CountTrees() != 1 || CountBlocks() != 1 || !ExistBlockTree("test") {
		t.Fatal("healthy counts or existence lookup failed")
	}
	tree := GetBlockTree("test")
	if tree == nil || tree.BoxID != "box" || tree.Path != "/test.sy" {
		t.Fatalf("healthy lookup returned %#v", tree)
	}
	if GetBlockTreeInBox("test", "box") == nil ||
		GetBlockTreeRootByPath("box", "/test.sy") == nil ||
		GetBlockTreeRootByHPath("box", "/test") == nil {
		t.Fatal("healthy box or path lookup failed")
	}
	healthyRow := queryRow("SELECT id FROM blocktrees WHERE id = ?", "test")
	if _, ok := healthyRow.(*sql.Row); !ok {
		t.Fatal("healthy query did not return *sql.Row")
	}
	var healthyID string
	if err := healthyRow.Scan(&healthyID); err != nil || healthyID != "test" {
		t.Fatalf("healthy row lookup = %q, %v", healthyID, err)
	}
	initDatabaseLock.RLock()
	encryptedBlockTreeDBs.Store("open", db)
	initDatabaseLock.RUnlock()
	t.Cleanup(func() { encryptedBlockTreeDBs.Delete("open") })
	boxed := queryRowForBox("open", "SELECT id FROM blocktrees WHERE id = ?", "test")
	if _, ok := boxed.(*sql.Row); !ok {
		t.Fatal("open encrypted box did not return *sql.Row")
	}
	var boxedID string
	if err := boxed.Scan(&boxedID); err != nil || boxedID != "test" {
		t.Fatalf("open encrypted box lookup = %q, %v", boxedID, err)
	}
	encryptedBlockTreeDBs.Delete("open")
	if got := GetRootUpdated()["test"]; got != "20261108000000" {
		t.Fatalf("healthy root update = %q", got)
	}
	CloseDatabase()
	CloseDatabase()
	var value string
	if err := queryRow("SELECT id FROM blocktrees").Scan(&value); err == nil || err.Error() != "database is nil" {
		t.Fatalf("closed queryRow error = %v", err)
	}
	if err := queryRow(" \t\n ").Scan(&value); err == nil || err.Error() != "statement is empty" {
		t.Fatalf("empty queryRow error = %v", err)
	}
	if CountTrees() != 0 || CountBlocks() != 0 || ExistBlockTree("test") {
		t.Fatal("closed counts or existence lookup incorrect")
	}
	if GetBlockTree("test") != nil || GetBlockTreeInBox("test", "") != nil ||
		GetBlockTreeInBox("test", "box") != nil ||
		GetBlockTreeRootByPath("box", "/test.sy") != nil ||
		GetBlockTreeRootByHPath("box", "/test") != nil {
		t.Fatal("closed lookup returned a tree")
	}
	if rows, err := query("SELECT id FROM blocktrees"); err == nil || rows != nil {
		t.Fatalf("closed query = %v, %v", rows, err)
	}
	if result, err := exec("SELECT 1"); err == nil || result != nil {
		t.Fatalf("closed exec = %v, %v", result, err)
	}
	if tx, err := beginTxForBox(""); err == nil || tx != nil || err.Error() != "database is nil" {
		t.Fatalf("closed begin = %v, %v", tx, err)
	}
	if len(GetRootUpdated()) != 0 {
		t.Fatal("closed root update query returned data")
	}
	IsEncryptedBoxFn = func(boxID string) bool { return boxID == "locked" }
	if row := queryRowForBox("locked", "SELECT 1"); row != nil {
		t.Fatal("locked encrypted box must return nil row")
	}
	if GetBlockTreeInBox("test", "locked") != nil {
		t.Fatal("locked encrypted box returned a tree")
	}
}

func TestBlockTreeCloseWaitsForReaders(t *testing.T) {
	lifecycleDB(t)
	initDatabaseLock.RLock()
	started, done := make(chan struct{}), make(chan struct{})
	go func() {
		close(started)
		CloseDatabase()
		close(done)
	}()
	<-started
	select {
	case <-done:
		initDatabaseLock.RUnlock()
		t.Fatal("close did not wait for read lock")
	case <-time.After(100 * time.Millisecond):
	}
	initDatabaseLock.RUnlock()
	select {
	case <-done:
	case <-time.After(10 * time.Second):
		t.Fatal("close did not complete after releasing read lock")
	}
}

func TestBlockTreeConcurrentQueriesAndClose(t *testing.T) {
	lifecycleDB(t)
	const readers = 4
	ready := make(chan struct{}, readers+3)
	start := make(chan struct{})
	var group sync.WaitGroup
	for i := 0; i < readers; i++ {
		group.Add(1)
		go func() {
			defer group.Done()
			var value string
			if err := queryRow("SELECT id FROM blocktrees WHERE id = ?", "test").Scan(&value); err != nil || value != "test" {
				t.Errorf("initial lookup = %q, %v", value, err)
			}
			ready <- struct{}{}
			<-start
			if tree := GetBlockTree("test"); tree != nil && tree.ID != "test" {
				t.Errorf("concurrent lookup returned %#v", tree)
			}
			for j := 0; j < 40; j++ {
				_ = queryRow("SELECT id FROM blocktrees WHERE id = ?", "test").Scan(&value)
				rows, err := query("SELECT id FROM blocktrees")
				if err == nil {
					rows.Close()
				}
				_, _ = exec("SELECT 1")
			}
		}()
	}
	for _, operation := range []func(*parse.Tree){IndexBlockTree, UpsertBlockTree} {
		tree := lifecycleTree()
		group.Add(1)
		go func() {
			defer group.Done()
			ready <- struct{}{}
			<-start
			operation(tree)
		}()
	}
	done := make(chan struct{})
	go func() {
		ready <- struct{}{}
		<-start
		CloseDatabase()
		close(done)
	}()
	for i := 0; i < readers+3; i++ {
		<-ready
	}
	close(start)
	finished := make(chan struct{})
	go func() {
		group.Wait()
		close(finished)
	}()
	select {
	case <-finished:
	case <-time.After(10 * time.Second):
		t.Fatal("concurrent operations did not complete")
	}
	select {
	case <-done:
	case <-time.After(10 * time.Second):
		t.Fatal("concurrent close did not complete")
	}
	var value string
	if err := queryRow("SELECT 1").Scan(&value); err == nil {
		t.Fatal("query after concurrent close succeeded")
	}
	IndexBlockTree(lifecycleTree())
	UpsertBlockTree(lifecycleTree())
	if GetBlockTree("20261108000000-aaaaaaa") != nil || CountTrees() != 0 || CountBlocks() != 0 {
		t.Fatal("index or upsert after close returned data")
	}
	if tx, err := beginTxForBox("box"); err == nil || tx != nil {
		t.Fatalf("begin after concurrent close = %v, %v", tx, err)
	}
}
