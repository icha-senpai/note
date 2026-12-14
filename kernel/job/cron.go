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

package job

import (
	"time"

	"github.com/icha-senpai/note/kernel/model"
	"github.com/icha-senpai/note/kernel/sql"
	"github.com/icha-senpai/note/kernel/task"
	"github.com/icha-senpai/note/kernel/util"
	"github.com/icha-senpai/note/third_party/forks/logging"
)

func StartCron() {
	go every(100*time.Millisecond, task.ExecTaskJob)
	go every(100*time.Millisecond, task.ExecAsyncTaskJob)
	go every(7*time.Second, task.StatusJob)
	go every(5*time.Second, model.SyncDataJob)
	go every(2*time.Hour, model.StatJob)
	go every(3*time.Second, model.FlushUpdateRefTextRenameDocJob)
	go every(util.SQLFlushInterval, sql.FlushTxJob)
	go every(util.SQLFlushInterval, sql.FlushHistoryTxJob)
	go every(util.SQLFlushInterval, sql.FlushAssetContentTxJob)
	go every(10*time.Minute, model.IndexEmbedBlockJob)
	go every(10*time.Minute, model.CacheVirtualBlockRefJob)
	go every(30*time.Second, model.OCRAssetsJob)
	go every(30*time.Second, model.FlushAssetsTextsJob)
	go every(30*time.Second, model.HookDesktopUIProcJob)
	go every(24*time.Hour, model.AutoPurgeRepoJob)
	go every(1*time.Minute, model.AutoFixIndex)
	go every(7*24*time.Hour, model.AutoCheckMicrosoftDefenderJob)
	go every(24*time.Hour, model.ClearOutdatedHistoryDirJob)
	go every(1*time.Minute, model.AutoLockIdleEncryptedBoxesJob)
	go every(time.Minute, model.KnowledgeScheduleJob)
	if util.IsMobileContainer() {
		go every(3*time.Second, model.AutoConsumeShorthandsJob)
	}

	model.StartPushQueueConsumer()
}

func every(interval time.Duration, f func(), name ...string) {
	util.RandomSleep(50, 200)

	func() {
		defer logging.Recover()
		f()
		if 0 < len(name) {
			logging.LogInfof("cron job [%s] executed", name)
		}
	}()

	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for range ticker.C {
		func() {
			defer logging.Recover()
			f()
			if 0 < len(name) {
				logging.LogInfof("cron job [%s] executed", name)
			}
		}()
	}
}
