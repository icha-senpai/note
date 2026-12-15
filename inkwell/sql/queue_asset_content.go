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

package sql

import (
	"database/sql"
	"errors"
	"fmt"
	"runtime/debug"
	"sync"
	"time"

	"github.com/icha-senpai/note/inkwell/task"
	"github.com/icha-senpai/note/inkwell/util"
	"github.com/icha-senpai/note/third_party/forks/eventbus"
	"github.com/icha-senpai/note/third_party/forks/logging"
)

var (
	assetContentOperationQueue []*assetContentDBQueueOperation
	assetContentDBQueueLock    = sync.Mutex{}
	assetContentTxLock         = sync.Mutex{}
)

type assetContentDBQueueOperation struct {
	inQueueTime time.Time
	action      string // index/deletePath

	assetContents []*AssetContent // index
	path          string          // deletePath
}

func FlushAssetContentTxJob() {
	task.AppendTask(task.AssetContentDatabaseIndexCommit, FlushAssetContentQueue)
}

func FlushAssetContentQueue() {
	assetContentTxLock.Lock()
	defer assetContentTxLock.Unlock()
	ops := getAssetContentOperations()
	total := len(ops)
	if 1 > total {
		return
	}

	start := time.Now()

	groupOpsTotal := map[string]int{}
	for _, op := range ops {
		groupOpsTotal[op.action]++
	}

	context := map[string]any{eventbus.CtxPushMsg: eventbus.CtxPushMsgToStatusBar}
	groupOpsCurrent := map[string]int{}
	for i, op := range ops {
		if util.IsExiting.Load() {
			return
		}

		tx, err := beginAssetContentTx()
		if err != nil {
			return
		}

		groupOpsCurrent[op.action]++
		context["current"] = groupOpsCurrent[op.action]
		context["total"] = groupOpsTotal[op.action]

		if err = execAssetContentOp(op, tx, context); err != nil {
			tx.Rollback()
			logging.LogErrorf("queue operation failed: %s", err)
			eventbus.Publish(util.EvtSQLAssetContentRebuild)
			return
		}

		if err = commitAssetContentTx(tx); err != nil {
			logging.LogErrorf("commit tx failed: %s", err)
			return
		}

		if 16 < i && 0 == i%128 {
			debug.FreeOSMemory()
		}
	}

	if 128 < total {
		debug.FreeOSMemory()
	}

	elapsed := time.Since(start).Milliseconds()
	if 7000 < elapsed {
		logging.LogInfof("database asset content op tx [%dms]", elapsed)
	}
}

// Keep the old searchable snapshot until the full replacement commits. Edits
// queued during the scan still run afterwards, in their original order.
func RefreshAssetContentIndex(scan func() ([]*AssetContent, error)) error {
	assetContentTxLock.Lock()
	defer assetContentTxLock.Unlock()
	assetContentDBQueueLock.Lock()
	before := len(assetContentOperationQueue)
	assetContentDBQueueLock.Unlock()
	contents, err := scan()
	if err != nil {
		return err
	}
	tx, err := assetContentDB.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	defer closeTxPreparedStmts(tx)
	if _, err = tx.Exec("DELETE FROM asset_contents_fts_case_insensitive"); err != nil {
		return err
	}
	progress := map[string]any{eventbus.CtxPushMsg: eventbus.CtxPushMsgToStatusBar, "current": 1, "total": 1}
	if err = insertAssetContents(tx, contents, progress); err != nil {
		return err
	}
	if err = tx.Commit(); err != nil {
		return err
	}
	assetContentDBQueueLock.Lock()
	assetContentOperationQueue = append([]*assetContentDBQueueOperation(nil), assetContentOperationQueue[before:]...)
	assetContentDBQueueLock.Unlock()
	return nil
}

func execAssetContentOp(op *assetContentDBQueueOperation, tx *sql.Tx, context map[string]any) (err error) {
	switch op.action {
	case "replace":
		if err = deleteAssetContentsByPath(tx, op.path); err == nil {
			err = insertAssetContents(tx, op.assetContents, context)
		}
	case "index":
		err = insertAssetContents(tx, op.assetContents, context)
	case "deletePath":
		err = deleteAssetContentsByPath(tx, op.path)
	default:
		msg := fmt.Sprintf("unknown asset content operation [%s]", op.action)
		logging.LogErrorf("%s", msg)
		err = errors.New(msg)
	}
	return
}

// A rebuild must not split a file update between its delete and insert.
func ReplaceAssetContentQueue(content *AssetContent) {
	assetContentDBQueueLock.Lock()
	defer assetContentDBQueueLock.Unlock()
	assetContentOperationQueue = append(assetContentOperationQueue, &assetContentDBQueueOperation{
		inQueueTime: time.Now(), action: "replace", path: content.Path, assetContents: []*AssetContent{content},
	})
}

func DeleteAssetContentsByPathQueue(path string) {
	assetContentDBQueueLock.Lock()
	defer assetContentDBQueueLock.Unlock()

	newOp := &assetContentDBQueueOperation{inQueueTime: time.Now(), action: "deletePath", path: path}
	assetContentOperationQueue = append(assetContentOperationQueue, newOp)
}

func IndexAssetContentsQueue(assetContents []*AssetContent) {
	assetContentDBQueueLock.Lock()
	defer assetContentDBQueueLock.Unlock()

	newOp := &assetContentDBQueueOperation{inQueueTime: time.Now(), action: "index", assetContents: assetContents}
	assetContentOperationQueue = append(assetContentOperationQueue, newOp)
}

func getAssetContentOperations() (ops []*assetContentDBQueueOperation) {
	assetContentDBQueueLock.Lock()
	defer assetContentDBQueueLock.Unlock()

	ops = assetContentOperationQueue
	assetContentOperationQueue = nil
	return
}
