// DejaVu - Data snapshot and sync.
// Copyright (c) 2022-present, Scribli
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

package dejavu

import (
	"bytes"
	"errors"
	"fmt"
	"os"
	"path"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/icha-senpai/note/third_party/forks/dataparser"
	"github.com/icha-senpai/note/third_party/forks/dejavu/cloud"
	"github.com/icha-senpai/note/third_party/forks/dejavu/entity"
	"github.com/icha-senpai/note/third_party/forks/dejavu/util"
	"github.com/icha-senpai/note/third_party/forks/eventbus"
	"github.com/icha-senpai/note/third_party/forks/filelock"
	"github.com/icha-senpai/note/third_party/forks/gulu"
	"github.com/icha-senpai/note/third_party/forks/logging"
	"github.com/icha-senpai/note/third_party/forks/lute"
	"github.com/icha-senpai/note/third_party/forks/lute/ast"
	"github.com/icha-senpai/note/third_party/forks/lute/parse"
	ignore "github.com/sabhiram/go-gitignore"
)

var (
	ErrCloudStorageSizeExceeded = errors.New("cloud storage limit size exceeded")
	ErrCloudBackupCountExceeded = errors.New("cloud backup count exceeded")

	ErrCloudGenerateConflictHistory = errors.New("generate conflict history failed")
)

type MergeResult struct {
	Time                        time.Time
	Upserts, Removes, Conflicts []*entity.File

	UpsertPetals []string
	RemovePetals []string
}

func (mr *MergeResult) DataChanged() bool {
	return len(mr.Upserts) > 0 || len(mr.Removes) > 0 || len(mr.Conflicts) > 0
}

type DownloadTrafficStat struct {
	DownloadFileCount  int
	DownloadChunkCount int
	DownloadBytes      int64
}

type UploadTrafficStat struct {
	UploadFileCount  int
	UploadChunkCount int
	UploadBytes      int64
}

type APITrafficStat struct {
	APIGet int
	APIPut int
}

type TrafficStat struct {
	DownloadTrafficStat
	UploadTrafficStat
	APITrafficStat

	m *sync.Mutex
}

func (repo *Repo) GetSyncCloudFiles(cloudLatest *entity.Index, context map[string]interface{}) (fetchedFiles []*entity.File, err error) {
	lock.Lock()
	defer lock.Unlock()

	fetchedFiles, err = repo.getSyncCloudFiles(cloudLatest, context)
	return
}

func (repo *Repo) GetCloudLatest(context map[string]interface{}) (cloudLatest *entity.Index, err error) {
	lock.Lock()
	defer lock.Unlock()

	_, cloudLatest, err = repo.downloadCloudLatest(context)
	return
}

func (repo *Repo) Sync(context map[string]interface{}) (mergeResult *MergeResult, trafficStat *TrafficStat, err error) {
	lock.Lock()
	defer lock.Unlock()

	err = repo.tryLockCloud(repo.DeviceID, context)
	if nil != err {
		return
	}
	defer repo.unlockCloud(context)

	mergeResult, trafficStat, err = repo.sync(context)
	if e, ok := err.(*os.PathError); ok && isNoSuchFileOrDirErr(err) {
		p := e.Path
		if !strings.Contains(p, "objects") {
			return
		}

		logging.LogErrorf("sync failed: %s", err)
		err = ErrRepoFatal
	}
	return
}

func (repo *Repo) sync(context map[string]interface{}) (mergeResult *MergeResult, trafficStat *TrafficStat, err error) {
	mergeResult = &MergeResult{Time: time.Now()}
	trafficStat = &TrafficStat{m: &sync.Mutex{}}

	latest, err := repo.Latest()
	if nil != err {
		logging.LogErrorf("get latest failed: %s", err)
		return
	}

	length, cloudLatest, base, err := repo.readSyncLatest(context)
	if err != nil {
		return
	}
	trafficStat.DownloadFileCount++
	trafficStat.DownloadBytes += length
	trafficStat.APIGet++

	if cloudLatest.ID == latest.ID {
		return
	}

	availableSize := repo.cloud.GetAvailableSize()
	if availableSize <= cloudLatest.Size || availableSize <= latest.Size {
		err = ErrCloudStorageSizeExceeded
		return
	}

	fetchFileIDs, err := repo.localNotFoundFiles(cloudLatest.Files)
	if nil != err {
		logging.LogErrorf("get local not found files failed: %s", err)
		return
	}

	length, fetchedFiles, err := repo.downloadCloudFilesPut(fetchFileIDs, context)
	if nil != err {
		logging.LogErrorf("download cloud files put failed: %s", err)
		return
	}
	trafficStat.DownloadBytes += length
	trafficStat.DownloadFileCount += len(fetchFileIDs)
	trafficStat.APIGet += trafficStat.DownloadFileCount

	err = repo.sync0(context, base, fetchedFiles, cloudLatest, latest, mergeResult, trafficStat)
	return
}

func (repo *Repo) sync0(context map[string]interface{}, base syncBase,
	fetchedFiles []*entity.File, cloudLatest *entity.Index, latest *entity.Index, mergeResult *MergeResult, trafficStat *TrafficStat) (err error) {
	cloudLatestFiles, err := repo.getFiles(cloudLatest.Files)
	if nil != err {
		logging.LogErrorf("get cloud latest files failed: %s", err)
		return
	}

	cloudChunkIDs := repo.getChunks(cloudLatestFiles)

	waitGroup := sync.WaitGroup{}
	waitGroup.Add(1)
	var errs [2]error
	go func() {
		defer waitGroup.Done()

		fetchChunkIDs, downloadErr := repo.localNotFoundChunks(cloudChunkIDs)
		if nil != downloadErr {
			logging.LogErrorf("get local not found chunks failed: %s", downloadErr)
			errs[0] = downloadErr
			return
		}

		length, downloadErr := repo.downloadCloudChunksPut(fetchChunkIDs, context)
		if nil != downloadErr {
			logging.LogErrorf("download cloud chunks put failed: %s", downloadErr)
			errs[0] = downloadErr
			return
		}
		trafficStat.DownloadBytes += length
		trafficStat.DownloadChunkCount += len(fetchChunkIDs)
		trafficStat.APIGet += trafficStat.DownloadChunkCount
	}()

	waitGroup.Add(1)
	go func() {
		defer waitGroup.Done()

		uploadErr := repo.uploadCloud(context, latest, cloudLatest, cloudChunkIDs, trafficStat)
		if nil != uploadErr {
			logging.LogErrorf("upload cloud failed: %s", uploadErr)
			errs[1] = uploadErr
			return
		}
	}()
	waitGroup.Wait()
	if err = errors.Join(errs[:]...); err != nil {
		return
	}

	latestFiles, err := repo.getFiles(latest.Files)
	if nil != err {
		logging.LogErrorf("get latest files failed: %s", err)
		return
	}
	logging.LogInfof("got local latest [%s] files [%d]", latest.ID, len(latestFiles))
	latestSync := repo.latestSync()
	latestSyncFiles, err := repo.getFiles(latestSync.Files)
	if nil != err {
		logging.LogErrorf("get latest sync files failed: %s", err)
		return
	}
	localUpserts, localRemoves := repo.diffUpsertRemove(latestFiles, latestSyncFiles, false)
	if repo.BeforeSyncCheckout != nil && cloudLatest.ID != "" {
		if err = repo.BeforeSyncCheckout(latestFiles, cloudLatestFiles, latestSyncFiles); err != nil {
			return
		}
	}

	latestFileMap := map[string]*entity.File{}
	for _, file := range latestFiles {
		latestFileMap[file.Path] = file
	}

	var cloudUpserts, cloudRemoves []*entity.File
	if "" != cloudLatest.ID {
		cloudUpserts, cloudRemoves = repo.diffUpsertRemove(cloudLatestFiles, latestFiles, true)
	}

	for _, c := range cloudUpserts {
		logging.LogInfof("cloud upsert [%s, %s, %s]", c.ID, c.Path, time.UnixMilli(c.Updated).Format("2006-01-02 15:04:05"))
	}
	for _, r := range cloudRemoves {
		logging.LogInfof("cloud remove [%s, %s, %s]", r.ID, r.Path, time.UnixMilli(r.Updated).Format("2006-01-02 15:04:05"))
	}
	for _, c := range localUpserts {
		logging.LogInfof("local upsert [%s, %s, %s]", c.ID, c.Path, time.UnixMilli(c.Updated).Format("2006-01-02 15:04:05"))
	}
	for _, r := range localRemoves {
		logging.LogInfof("local remove [%s, %s, %s]", r.ID, r.Path, time.UnixMilli(r.Updated).Format("2006-01-02 15:04:05"))
	}

	localUpserts = repo.filterLocalUpserts(localUpserts, cloudUpserts)
	localChanged := 0 < len(localUpserts) || 0 < len(localRemoves)

	var fetchedFileIDs []string
	for _, fetchedFile := range fetchedFiles {
		fetchedFileIDs = append(fetchedFileIDs, fetchedFile.ID)
	}

	nowStr := mergeResult.Time.Format("2006-01-02-150405")

	var tmpMergeConflicts []*entity.File
	var cloudUpsertIgnore *entity.File
	for _, cloudUpsert := range cloudUpserts {
		if "/.scribli/syncignore" == cloudUpsert.Path {
			cloudUpsertIgnore = cloudUpsert
		}

		if localUpsert := repo.getFile(localUpserts, cloudUpsert); nil != localUpsert {
			tmpMergeConflicts = append(tmpMergeConflicts, cloudUpsert)

			if gulu.Str.Contains(cloudUpsert.ID, fetchedFileIDs) {

				if repo.ignoreLocalUpsert(localUpsert, latestSyncFiles, nowStr, context) {
					mergeResult.Upserts = append(mergeResult.Upserts, cloudUpsert)
					logging.LogInfof("sync merge upsert [%s, %s, %s]", cloudUpsert.ID, cloudUpsert.Path, time.UnixMilli(cloudUpsert.Updated).Format("2006-01-02 15:04:05"))
					continue
				}

				mergeResult.Conflicts = append(mergeResult.Conflicts, cloudUpsert)
				logging.LogInfof("sync merge conflict [%s, %s, %s]", cloudUpsert.ID, cloudUpsert.Path, time.UnixMilli(cloudUpsert.Updated).Format("2006-01-02 15:04:05"))
			}
			continue
		}

		if nil == repo.getFile(localRemoves, cloudUpsert) {
			if strings.HasSuffix(cloudUpsert.Path, ".tmp") {
				logging.LogWarnf("ignored tmp file [%s]", cloudUpsert.Path)
				continue
			}

			cloudUpsertTooOld := false
			if localFile := latestFileMap[cloudUpsert.Path]; nil != localFile && localFile.Updated > cloudUpsert.Updated+7*60*1000 {
				logging.LogWarnf("ignored cloud upsert [%s, %s, %s] because local file is newer", cloudUpsert.ID, cloudUpsert.Path, time.UnixMilli(cloudUpsert.Updated).Format("2006-01-02 15:04:05"))
				cloudUpsertTooOld = true
			}
			if !cloudUpsertTooOld {
				mergeResult.Upserts = append(mergeResult.Upserts, cloudUpsert)
				logging.LogInfof("sync merge upsert [%s, %s, %s]", cloudUpsert.ID, cloudUpsert.Path, time.UnixMilli(cloudUpsert.Updated).Format("2006-01-02 15:04:05"))
			}
		}
	}

	for _, cloudRemove := range cloudRemoves {
		if nil == repo.getFile(localUpserts, cloudRemove) {
			mergeResult.Removes = append(mergeResult.Removes, cloudRemove)
		}
	}

	var ignoreLines []string
	if nil != cloudUpsertIgnore {
		ignoreLines, err = repo.readSyncIgnore(cloudUpsertIgnore)
		if err != nil {
			logging.LogErrorf("read snapshot ignore file failed: %s", err)
			return
		}
		//logging.LogInfof("sync merge ignore rules: \n  %s", strings.Join(ignoreLines, "\n  "))
	}

	ignoreMatcher := ignore.CompileIgnoreLines(ignoreLines...)
	var mergeResultRemovesTmp []*entity.File
	for _, remove := range mergeResult.Removes {
		if !ignoreMatcher.MatchesPath(remove.Path) {
			mergeResultRemovesTmp = append(mergeResultRemovesTmp, remove)
			continue
		}
		// logging.LogInfof("sync merge ignore remove [%s]", remove.Path)
	}
	mergeResult.Removes = mergeResultRemovesTmp

	if 0 < len(tmpMergeConflicts) {
		temp := filepath.Join(repo.TempPath, "repo", "sync", "conflicts", nowStr)
		for i, file := range tmpMergeConflicts {
			var checkoutTmp *entity.File
			checkoutTmp, err = repo.store.GetFile(file.ID)
			if nil != err {
				logging.LogErrorf("get file failed: %s", err)
				return
			}

			err = repo.checkoutFile(checkoutTmp, temp, i+1, len(tmpMergeConflicts), context)
			if nil != err {
				logging.LogErrorf("checkout file failed: %s", err)
				return
			}

			absPath := filepath.Join(temp, checkoutTmp.Path)
			err = repo.genSyncHistory(nowStr, file.Path, absPath)
			if nil != err {
				logging.LogErrorf("generate sync history failed: %s", err)
				err = ErrCloudGenerateConflictHistory
				return
			}
		}
	}

	err = repo.checkSyncBase(base)
	if err != nil {
		return
	}
	err = repo.restoreFiles(mergeResult, context)
	if nil != err {
		logging.LogErrorf("restore files failed: %s", err)
		return
	}

	err = repo.mergeSync(base, mergeResult, localChanged, true, latest, cloudLatest, cloudChunkIDs, trafficStat, context)
	if nil != err {
		logging.LogErrorf("merge sync failed: %s", err)
		return
	}

	go repo.cloud.AddTraffic(&cloud.Traffic{
		UploadBytes:   trafficStat.UploadBytes,
		DownloadBytes: trafficStat.DownloadBytes,
		APIGet:        trafficStat.APIGet,
		APIPut:        trafficStat.APIPut,
	})

	gulu.File.RemoveEmptyDirs(repo.DataPath, removeEmptyDirExcludes...)
	return
}

func (repo *Repo) readSyncIgnore(file *entity.File) ([]string, error) {
	if _, err := repo.validateCheckoutFiles(repo.DataPath, []*entity.File{file}); err != nil {
		return nil, err
	}
	data, err := repo.openFile(file)
	if err != nil {
		return nil, err
	}
	return strings.Split(strings.ReplaceAll(string(data), "\r\n", "\n"), "\n"), nil
}

func (repo *Repo) ignoreLocalUpsert(localUpsert *entity.File, latestSyncFiles []*entity.File, now string, context map[string]interface{}) bool {
	if !strings.HasSuffix(localUpsert.Path, ".sy") {
		return false
	}

	latestSyncFile := repo.getFile(latestSyncFiles, localUpsert)
	if nil == latestSyncFile {
		return false
	}

	luteEngine := lute.New()
	temp := filepath.Join(repo.TempPath, "repo", "sync", "resolves", now)
	localTree, err := repo.checkoutTree(localUpsert, temp, luteEngine, context)
	if nil != err {
		return false
	}
	localLastSyncTree, err := repo.checkoutTree(latestSyncFile, temp, luteEngine, context)
	if nil != err {
		return false
	}

	localNodes, localLastSyncNodes := map[string]*ast.Node{}, map[string]*ast.Node{}
	ast.Walk(localTree.Root, func(node *ast.Node, entering bool) ast.WalkStatus {
		if !entering || !node.IsBlock() || ast.NodeDocument == node.Type {
			return ast.WalkContinue
		}

		localNodes[node.ID] = node
		return ast.WalkContinue
	})
	ast.Walk(localLastSyncTree.Root, func(node *ast.Node, entering bool) ast.WalkStatus {
		if !entering || !node.IsBlock() || ast.NodeDocument == node.Type {
			return ast.WalkContinue
		}

		localLastSyncNodes[node.ID] = node
		return ast.WalkContinue
	})

	if len(localNodes) != len(localLastSyncNodes) {
		return false
	}

	for id, localNode := range localNodes {
		if lastSyncNode, ok := localLastSyncNodes[id]; !ok || localNode.ID != lastSyncNode.ID || localNode.Type != lastSyncNode.Type {
			return false
		}

		localLastSyncNode := localLastSyncNodes[id]
		if !onlyChangeFoldIAL(localNode, localLastSyncNode) {
			return false
		}
	}
	return true
}

func onlyChangeFoldIAL(n1, n2 *ast.Node) bool {
	if n1.Content() != n2.Content() {
		return false
	}

	n1Attrs := parse.IAL2Map(n1.KramdownIAL)
	n2Attrs := parse.IAL2Map(n2.KramdownIAL)

	delete(n1Attrs, "fold")
	delete(n1Attrs, "heading-fold")
	delete(n2Attrs, "fold")
	delete(n2Attrs, "heading-fold")

	delete(n1Attrs, "updated")
	delete(n2Attrs, "updated")

	if len(n1Attrs) != len(n2Attrs) {
		return false
	}

	for k, v1 := range n1Attrs {
		if v2, ok := n2Attrs[k]; !ok || v1 != v2 {
			return false
		}
	}
	return true
}

func (repo *Repo) checkoutTree(file *entity.File, checkoutDir string, luteEngine *lute.Lute, context map[string]interface{}) (ret *parse.Tree, err error) {
	checkoutTmp, err := repo.store.GetFile(file.ID)
	if nil != err {
		logging.LogErrorf("get file failed: %s", err)
		return
	}
	if err = repo.checkoutFile(checkoutTmp, checkoutDir, 1, 1, context); nil != err {
		logging.LogErrorf("checkout file failed: %s", err)
		return
	}
	absPath := filepath.Join(checkoutDir, checkoutTmp.Path)
	data, err := os.ReadFile(absPath)
	if nil != err {
		logging.LogErrorf("read file failed: %s", err)
		return
	}
	ret, err = dataparser.ParseJSONWithoutFix(data, luteEngine.ParseOptions)
	if nil != err {
		logging.LogErrorf("parse tree failed: %s", err)
		return
	}
	return
}

func (repo *Repo) restoreFiles(mergeResult *MergeResult, context map[string]interface{}) (err error) {
	err = repo.checkoutBatch(repo.DataPath, mergeResult.Upserts, mergeResult.Removes, context)
	if nil != err {
		logging.LogErrorf("remove files failed: %s", err)
		return
	}
	return
}

func (repo *Repo) mergeSync(base syncBase, mergeResult *MergeResult, localChanged, needSyncCloud bool, latest, cloudLatest *entity.Index, cloudChunkIDs []string, trafficStat *TrafficStat, context map[string]interface{}) (err error) {
	if mergeResult.DataChanged() {
		if localChanged {
			logging.LogInfof("creating merge index [%s]", latest.ID)
			mergeStart := time.Now()
			mergedLatest, mergeIndexErr := repo.index("[Sync] Cloud sync merge", false, context)
			if nil != mergeIndexErr {
				logging.LogErrorf("merge index failed: %s", mergeIndexErr)
				err = mergeIndexErr
				return
			}

			diff, mergeIndexErr := repo.diffIndex(mergedLatest, latest)
			if nil != mergeIndexErr {
				logging.LogErrorf("diff index failed: %s", mergeIndexErr)
				err = mergeIndexErr
				return
			}
			for _, add := range diff.AddsLeft {
				logging.LogInfof("merge index add [%s, %s, %s]", add.ID, add.Path, time.UnixMilli(add.Updated).Format("2006-01-02 15:04:05"))
			}
			for _, update := range diff.UpdatesLeft {
				logging.LogInfof("merge index update [%s, %s, %s]", update.ID, update.Path, time.UnixMilli(update.Updated).Format("2006-01-02 15:04:05"))
			}

			latest = mergedLatest
			mergeElapsed := time.Since(mergeStart)
			mergeMemo := fmt.Sprintf("[Sync] Cloud sync merge, completed in %.2fs", mergeElapsed.Seconds())
			latest.Memo = mergeMemo
			err = repo.store.PutIndex(latest)
			if nil != err {
				logging.LogErrorf("put merge index failed: %s", err)
				return
			}
			logging.LogInfof("created merge index [%s]", latest.ID)

			if needSyncCloud {
				err = repo.uploadCloud(context, latest, cloudLatest, cloudChunkIDs, trafficStat)
				if nil != err {
					logging.LogErrorf("upload cloud failed: %s", err)
					return
				}
			}
		} else {
			latest = cloudLatest
		}
	}

	if (localChanged && needSyncCloud) || "" == cloudLatest.ID {
		err = repo.updateCloudIndexes(base, latest, trafficStat, context)
		if nil != err {
			logging.LogErrorf("update cloud indexes failed: %s", err)
			return
		}
	}

	if err = repo.UpdateLatest(latest); nil != err {
		logging.LogErrorf("update latest failed: %s", err)
		return
	}
	if err = repo.store.PutIndex(latest); nil != err {
		logging.LogErrorf("put index failed: %s", err)
		return
	}

	err = repo.UpdateLatestSync(latest)
	if nil != err {
		logging.LogErrorf("update latest sync failed: %s", err)
		return
	}
	return
}

func (repo *Repo) updateCloudIndexes(base syncBase, latest *entity.Index, trafficStat *TrafficStat, context map[string]interface{}) (err error) {
	files, getErr := repo.getFiles(latest.Files)
	if nil != getErr {
		logging.LogErrorf("get files failed: %s", getErr)
		err = getErr
		return
	}

	checkIndex := &entity.CheckIndex{ID: util.RandHash(), IndexID: latest.ID}
	for _, file := range files {
		checkIndex.Files = append(checkIndex.Files, &entity.CheckIndexFile{ID: file.ID, Chunks: file.Chunks})
	}

	latest.CheckIndexID = checkIndex.ID
	if err = repo.store.PutIndex(latest); nil != err {
		logging.LogErrorf("put index failed: %s", err)
		return
	}

	if err = repo.checkSyncBase(base); err != nil {
		return
	}
	length, err := repo.uploadIndex(latest, context)
	if err != nil {
		return
	}
	trafficStat.UploadFileCount++
	trafficStat.UploadBytes += length
	trafficStat.APIPut++
	if err = repo.updateCloudCheckIndex(checkIndex, context); err != nil {
		return
	}
	repo.uploadCloudMissingObjects(trafficStat, context)
	if err = repo.checkSyncBase(base); err != nil {
		return
	}
	downloaded, uploaded, err := repo.updateCloudIndexesV2(latest, context)
	if err != nil {
		return
	}
	trafficStat.DownloadFileCount++
	trafficStat.DownloadBytes += downloaded
	trafficStat.UploadFileCount++
	trafficStat.UploadBytes += uploaded
	trafficStat.APIGet++
	trafficStat.APIPut++
	// Publish only after the index and its dependencies are available.
	eventbus.Publish(eventbus.EvtCloudBeforeUploadRef, context, "refs/latest")
	length, err = repo.publishLatest(base, latest.ID)
	if err != nil {
		return
	}
	trafficStat.UploadFileCount++
	trafficStat.UploadBytes += length
	trafficStat.APIPut++
	return
}

func (repo *Repo) filterLocalUpserts(localUpserts, cloudUpserts []*entity.File) (ret []*entity.File) {
	cloudUpsertsMap := map[string]*entity.File{}
	for _, cloudUpsert := range cloudUpserts {
		cloudUpsertsMap[cloudUpsert.Path] = cloudUpsert
	}

	var toRemoveLocalUpsertPaths []string
	for _, localUpsert := range localUpserts {
		if cloudUpsert := cloudUpsertsMap[localUpsert.Path]; nil != cloudUpsert {
			if localUpsert.Updated < cloudUpsert.Updated-1000*60*7 {
				toRemoveLocalUpsertPaths = append(toRemoveLocalUpsertPaths, localUpsert.Path)
				logging.LogWarnf("ignored local upsert [%s, %s, %s] because it is older than cloud upsert [%s, %s, %s]",
					localUpsert.ID, localUpsert.Path, time.UnixMilli(localUpsert.Updated).Format("2006-01-02 15:04:05"),
					cloudUpsert.ID, cloudUpsert.Path, time.UnixMilli(cloudUpsert.Updated).Format("2006-01-02 15:04:05"))
			}
		}
	}

	for _, localUpsert := range localUpserts {
		if !gulu.Str.Contains(localUpsert.Path, toRemoveLocalUpsertPaths) {
			ret = append(ret, localUpsert)
		}
	}

	if len(localUpserts) != len(ret) {
		buf := bytes.Buffer{}
		buf.WriteString("filtered local upserts from:\n")
		for _, localUpsert := range localUpserts {
			buf.WriteString(fmt.Sprintf("  [%s, %s, %s]\n", localUpsert.ID, localUpsert.Path, time.UnixMilli(localUpsert.Updated).Format("2006-01-02 15:04:05")))
		}
		buf.WriteString("to:\n")
		for _, localUpsert := range ret {
			buf.WriteString(fmt.Sprintf("  [%s, %s, %s]\n", localUpsert.ID, localUpsert.Path, time.UnixMilli(localUpsert.Updated).Format("2006-01-02 15:04:05")))
		}
		if 1 > len(ret) {
			buf.WriteString("  []")
		}
		logging.LogWarn(buf.String())
	}
	return
}

func (repo *Repo) getSyncCloudFiles(cloudLatest *entity.Index, context map[string]interface{}) (fetchedFiles []*entity.File, err error) {
	latest, err := repo.Latest()
	if nil != err {
		logging.LogErrorf("get latest failed: %s", err)
		return
	}

	if cloudLatest.ID == latest.ID {
		return
	}

	availableSize := repo.cloud.GetAvailableSize()
	if availableSize <= cloudLatest.Size || availableSize <= latest.Size {
		err = ErrCloudStorageSizeExceeded
		return
	}

	fetchFileIDs, err := repo.localNotFoundFiles(cloudLatest.Files)
	if nil != err {
		logging.LogErrorf("get local not found files failed: %s", err)
		return
	}

	length, fetchedFiles, err := repo.downloadCloudFilesPut(fetchFileIDs, context)
	if nil != err {
		logging.LogErrorf("download cloud files put failed: %s", err)
		return
	}
	trafficStat := &TrafficStat{m: &sync.Mutex{}}
	trafficStat.DownloadBytes += length
	trafficStat.DownloadFileCount += len(fetchFileIDs)
	trafficStat.APIGet += len(fetchFileIDs)

	go repo.cloud.AddTraffic(&cloud.Traffic{
		UploadBytes:   trafficStat.UploadBytes,
		DownloadBytes: trafficStat.DownloadBytes,
		APIGet:        trafficStat.APIGet,
	})
	return
}

// Wait for all in-flight transfers before releasing the lease, even on failure.
func (repo *Repo) transferObjects(total int, transfer func(int) (int64, error)) (int64, error) {
	if total == 0 {
		return 0, nil
	}
	var next, transferred atomic.Int64
	var workers sync.WaitGroup
	var failed atomic.Bool
	var firstErr error
	for range min(total, max(1, repo.cloud.GetConcurrentReqs())) {
		workers.Go(func() {
			for !failed.Load() {
				i := int(next.Add(1)) - 1
				if i >= total {
					return
				}
				n, err := transfer(i)
				if err != nil {
					if failed.CompareAndSwap(false, true) {
						firstErr = err
					}
					return
				}
				transferred.Add(n)
			}
		})
	}
	workers.Wait()
	return transferred.Load(), firstErr
}

func (repo *Repo) downloadCloudChunksPut(ids []string, context map[string]interface{}) (int64, error) {
	if len(ids) == 0 {
		return 0, nil
	}
	eventbus.Publish(eventbus.EvtCloudBeforeDownloadChunks, context, len(ids))
	return repo.transferObjects(len(ids), func(i int) (int64, error) {
		if !validObjectID(ids[i]) {
			return 0, errors.New("invalid cloud chunk ID")
		}
		n, chunk, err := repo.downloadCloudChunk(ids[i], i+1, len(ids), context)
		if err != nil {
			return 0, err
		}
		return n, repo.store.PutChunk(chunk)
	})
}

func (repo *Repo) downloadCloudFilesPut(ids []string, context map[string]interface{}) (int64, []*entity.File, error) {
	if len(ids) == 0 {
		return 0, nil, nil
	}
	eventbus.Publish(eventbus.EvtCloudBeforeDownloadFiles, context, len(ids))
	files := make([]*entity.File, len(ids))
	transferred, err := repo.transferObjects(len(ids), func(i int) (int64, error) {
		n, file, err := repo.downloadCloudFile(ids[i], i+1, len(ids), context)
		if err != nil {
			return 0, err
		}
		files[i] = file
		return n, repo.store.PutFile(file)
	})
	if err != nil {
		return transferred, nil, err
	}
	return transferred, files, nil
}

func (repo *Repo) getFile(files []*entity.File, file *entity.File) *entity.File {
	for _, f := range files {
		if f.ID == file.ID || f.Path == file.Path {
			return f
		}
	}
	return nil
}

func (repo *Repo) updateCloudRef(ref string, context map[string]interface{}) (uploadBytes int64, err error) {
	eventbus.Publish(eventbus.EvtCloudBeforeUploadRef, context, ref)
	absFilePath := filepath.Join(repo.cloud.GetConf().RepoPath, ref)
	data, err := os.ReadFile(absFilePath)
	if nil != err {
		logging.LogErrorf("read ref [%s] failed: %s", ref, err)
		return
	}

	length, err := repo.cloud.UploadObject(ref, true)
	uploadBytes += length
	logging.LogInfof("uploaded cloud ref [%s, id=%s]", ref, data)
	return
}

func (repo *Repo) uploadCloudMissingObjects(_ *TrafficStat, _ map[string]interface{}) {
	// Official-cloud object repair has been removed from Scribli. User-controlled
	// providers do not publish or consume the check/indexes-report object.
	return
}

func (repo *Repo) updateCloudCheckIndex(_ *entity.CheckIndex, _ map[string]interface{}) (err error) {
	return
}

func (repo *Repo) updateCloudIndexesV2(latest *entity.Index, context map[string]interface{}) (downloadBytes, uploadBytes int64, err error) {
	eventbus.Publish(eventbus.EvtCloudBeforeUploadIndexes, context)

	data, err := repo.cloud.DownloadObject("indexes-v2.json")
	if nil != err {
		if !errors.Is(err, cloud.ErrCloudObjectNotFound) {
			return
		}
		err = nil
	}
	downloadBytes = int64(len(data))

	data, err = repo.store.compressDecoder.DecodeAll(data, nil)
	if nil != err {
		logging.LogErrorf("decompress cloud indexes-v2.json failed: %s", err)
		return
	}

	indexes := &cloud.Indexes{}
	if 0 < len(data) {
		if err = gulu.JSON.UnmarshalJSON(data, &indexes); nil != err {
			logging.LogWarnf("unmarshal cloud indexes-v2.json failed: %s", err)
			return
		}

		// Deduplication when uploading cloud snapshot indexes
		found := false
		tmp := &cloud.Indexes{}
		added := map[string]bool{}
		for _, index := range indexes.Indexes {
			if index.ID == latest.ID {
				found = true
			}

			if !added[index.ID] {
				tmp.Indexes = append(tmp.Indexes, index)
				added[index.ID] = true
			}
		}
		if found {
			return
		}
		indexes = tmp
	}

	indexes.Indexes = append([]*cloud.Index{
		{
			ID:         latest.ID,
			SystemID:   latest.SystemID,
			SystemName: latest.SystemName,
			SystemOS:   latest.SystemOS,
		},
	}, indexes.Indexes...)
	if data, err = gulu.JSON.MarshalIndentJSON(indexes, "", "\t"); nil != err {
		logging.LogErrorf("marshal cloud indexes-v2.json failed: %s", err)
		return
	}

	data = repo.store.compressEncoder.EncodeAll(data, nil)

	if err = gulu.File.WriteFileSafer(filepath.Join(repo.Path, "indexes-v2.json"), data, 0644); nil != err {
		logging.LogErrorf("write indexes-v2.json failed: %s", err)
		return
	}

	length, err := repo.cloud.UploadObject("indexes-v2.json", true)
	uploadBytes = length
	return
}

func (repo *Repo) uploadIndex(index *entity.Index, context map[string]interface{}) (uploadBytes int64, err error) {
	eventbus.Publish(eventbus.EvtCloudBeforeUploadIndex, context, index.ID)
	length, err := repo.cloud.UploadObject(path.Join("indexes", index.ID), false)
	if err == nil && length == 0 {
		_, existing, readErr := repo.downloadCloudIndex(index.ID, context)
		if readErr != nil {
			return 0, readErr
		}
		if !slices.Equal(existing.Files, index.Files) {
			return 0, errors.New("remote snapshot index collision")
		}
	}
	uploadBytes += length
	logging.LogInfof("uploaded index [%s]", index.String())
	return
}

func (repo *Repo) uploadFiles(files []*entity.File, context map[string]interface{}) (int64, error) {
	if len(files) == 0 {
		return 0, nil
	}
	eventbus.Publish(eventbus.EvtCloudBeforeUploadFiles, context, len(files))
	return repo.transferObjects(len(files), func(i int) (int64, error) {
		eventbus.Publish(eventbus.EvtCloudBeforeUploadFile, context, i+1, len(files))
		n, err := repo.uploadImmutable(files[i].ID)
		if err != nil || n != 0 {
			return n, err
		}
		// Legacy file IDs only include the path and second-resolution timestamp.
		_, existing, err := repo.downloadCloudFile(files[i].ID, i+1, len(files), context)
		if err != nil {
			return 0, err
		}
		if existing.Path != files[i].Path || existing.Size != files[i].Size || !slices.Equal(existing.Chunks, files[i].Chunks) {
			return 0, errors.New("remote snapshot file ID collision")
		}
		return 0, nil
	})
}

func (repo *Repo) uploadChunks(ids []string, context map[string]interface{}) (int64, error) {
	if len(ids) == 0 {
		return 0, nil
	}
	eventbus.Publish(eventbus.EvtCloudBeforeUploadChunks, context, len(ids))
	return repo.transferObjects(len(ids), func(i int) (int64, error) {
		eventbus.Publish(eventbus.EvtCloudBeforeUploadChunk, context, i+1, len(ids))
		n, err := repo.uploadImmutable(ids[i])
		if err != nil || n != 0 {
			return n, err
		}
		_, chunk, err := repo.downloadCloudChunk(ids[i], i+1, len(ids), context)
		if err != nil {
			return 0, err
		}
		if !strings.EqualFold(util.Hash(chunk.Data), ids[i]) {
			return 0, errors.New("remote chunk hash mismatch")
		}
		return 0, nil
	})
}

func (repo *Repo) uploadImmutable(id string) (int64, error) {
	if !validObjectID(id) {
		return 0, errors.New("invalid sync object ID")
	}
	return repo.cloud.UploadObject(path.Join("objects", id[:2], id[2:]), false)
}

func (repo *Repo) localNotFoundChunks(chunkIDs []string) (ret []string, err error) {
	for _, chunkID := range chunkIDs {
		if _, getChunkErr := repo.store.Stat(chunkID); nil != getChunkErr {
			if isNoSuchFileOrDirErr(getChunkErr) {
				ret = append(ret, chunkID)
				continue
			}
			err = getChunkErr
			return
		}
	}
	ret = gulu.Str.RemoveDuplicatedElem(ret)
	return
}

func (repo *Repo) localNotFoundFiles(fileIDs []string) (ret []string, err error) {
	for _, fileID := range fileIDs {
		if _, getFileErr := repo.store.Stat(fileID); nil != getFileErr {
			if isNoSuchFileOrDirErr(getFileErr) {
				ret = append(ret, fileID)
				continue
			}
			err = getFileErr
			return
		}
	}
	ret = gulu.Str.RemoveDuplicatedElem(ret)
	return
}

func (repo *Repo) getChunks(files []*entity.File) (chunkIDs []string) {
	for _, file := range files {
		chunkIDs = append(chunkIDs, file.Chunks...)
	}
	chunkIDs = gulu.Str.RemoveDuplicatedElem(chunkIDs)
	return
}

func (repo *Repo) localUpsertChunkIDs(localFiles []*entity.File, cloudChunkIDs []string) (ret []string, err error) {
	chunks := map[string]bool{}
	for _, file := range localFiles {
		//logging.LogInfof("upsert file [%s, %s, %s] chunk [%s]",
		//	file.ID, file.Path, time.UnixMilli(file.Updated).Format("2006-01-02 15:04:05"), strings.Join(file.Chunks, ","))
		for _, chunkID := range file.Chunks {
			chunks[chunkID] = true
		}
	}

	for _, cloudChunkID := range cloudChunkIDs {
		delete(chunks, cloudChunkID)
	}

	for chunkID := range chunks {
		ret = append(ret, chunkID)
	}

	//for _, c := range ret {
	//	logging.LogInfof("upsert chunk [%s]", c)
	//}
	return
}

func (repo *Repo) localUpsertFiles(latest *entity.Index, cloudLatest *entity.Index) (ret []*entity.File, err error) {
	files := map[string]bool{}
	for _, file := range latest.Files {
		files[file] = true
	}

	for _, cloudFileID := range cloudLatest.Files {
		delete(files, cloudFileID)
	}

	for fileID := range files {
		file, getErr := repo.store.GetFile(fileID)
		if nil != getErr {
			logging.LogErrorf("get file [%s] failed: %s", fileID, getErr)
			return
		}
		if nil == file {
			logging.LogErrorf("file [%s] not found", fileID)
			err = ErrNotFoundObject
		}

		ret = append(ret, file)
	}
	return
}

func (repo *Repo) UpdateLatestSync(index *entity.Index) (err error) {
	refs := filepath.Join(repo.Path, "refs")
	err = os.MkdirAll(refs, 0755)
	if nil != err {
		return
	}
	err = gulu.File.WriteFileSafer(filepath.Join(refs, "latest-sync"), []byte(index.ID), 0644)
	if nil != err {
		return
	}
	logging.LogInfof("updated latest sync [%s]", index.String())
	return
}

func (repo *Repo) uploadCloud(context map[string]interface{},
	latest, cloudLatest *entity.Index, cloudChunkIDs []string, trafficStat *TrafficStat) (err error) {
	upsertFiles, err := repo.localUpsertFiles(latest, cloudLatest)
	if nil != err {
		logging.LogErrorf("get local upsert files failed: %s", err)
		return
	}

	if 1 > len(upsertFiles) {
		return
	}

	upsertChunkIDs, err := repo.localUpsertChunkIDs(upsertFiles, cloudChunkIDs)
	if nil != err {
		logging.LogErrorf("get local upsert chunk ids failed: %s", err)
		return
	}

	length, err := repo.uploadChunks(upsertChunkIDs, context)
	if nil != err {
		logging.LogErrorf("upload chunks failed: %s", err)
		return
	}
	trafficStat.UploadChunkCount += len(upsertChunkIDs)
	trafficStat.UploadBytes += length
	trafficStat.APIPut += trafficStat.UploadChunkCount

	length, err = repo.uploadFiles(upsertFiles, context)
	if nil != err {
		logging.LogErrorf("upload files failed: %s", err)
		return
	}
	trafficStat.UploadFileCount += len(upsertFiles)
	trafficStat.UploadBytes += length
	trafficStat.APIPut += trafficStat.UploadFileCount
	return
}

func (repo *Repo) latestSync() (ret *entity.Index) {
	ret = &entity.Index{}

	latestSync := filepath.Join(repo.Path, "refs", "latest-sync")
	if !filelock.IsExist(latestSync) {
		logging.LogInfof("latest sync index not found, return an empty index")
		return
	}

	data, err := filelock.ReadFile(latestSync)
	if nil != err {
		logging.LogWarnf("read latest sync index failed: %s", err)
		return
	}
	hash := string(data)
	hash = strings.TrimSpace(hash)
	if "" == hash {
		logging.LogWarnf("read latest sync index hash is empty")
		return
	}

	ret, err = repo.store.GetIndex(hash)
	if nil != err {
		logging.LogWarnf("get latest sync index failed: %s", err)
		ret = &entity.Index{}
		return
	}
	logging.LogInfof("got latest sync [%s]", ret.String())
	return
}

func (repo *Repo) downloadCloudChunk(id string, count, total int, context map[string]interface{}) (length int64, ret *entity.Chunk, err error) {
	eventbus.Publish(eventbus.EvtCloudBeforeDownloadChunk, context, count, total)

	key := path.Join("objects", id[:2], id[2:])
	data, err := repo.downloadCloudObject(key)
	if nil != err {
		logging.LogErrorf("download cloud chunk [%s] failed: %s", id, err)
		return
	}
	length = int64(len(data))
	ret = &entity.Chunk{ID: id, Data: data}
	return
}

func (repo *Repo) downloadCloudFile(id string, count, total int, context map[string]interface{}) (length int64, ret *entity.File, err error) {
	if !validObjectID(id) {
		return 0, nil, errors.New("invalid cloud file ID")
	}
	eventbus.Publish(eventbus.EvtCloudBeforeDownloadFile, context, count, total)

	key := path.Join("objects", id[:2], id[2:])
	data, err := repo.downloadCloudObject(key)
	if nil != err {
		logging.LogErrorf("download cloud file [%s] failed: %s", id, err)
		return
	}
	length = int64(len(data))
	ret = &entity.File{}
	err = gulu.JSON.UnmarshalJSON(data, ret)
	if err == nil && (!strings.EqualFold(ret.ID, id) ||
		!ret.ValidID()) {
		return 0, nil, errors.New("cloud file ID mismatch")
	}
	return
}

func (repo *Repo) downloadCloudObject(filePath string) (ret []byte, err error) {
	data, err := repo.cloud.DownloadObject(filePath)
	if nil != err {
		return
	}

	ret, err = repo.decodeDownloadedData(filePath, data)
	if nil != err {
		return
	}
	//logging.LogInfof("downloaded object [%s]", filePath)
	return
}

func (repo *Repo) decodeDownloadedData(key string, data []byte) (ret []byte, err error) {
	ret = data
	if strings.Contains(key, "objects") {
		ret, err = repo.store.decodeData(ret)
		if nil != err {
			logging.LogErrorf("decode downloaded data [%s] failed: %s", key, err)
			return
		}
	} else if strings.Contains(key, "indexes") {
		ret, err = repo.store.compressDecoder.DecodeAll(ret, nil)
	}
	if nil != err {
		logging.LogErrorf("decode downloaded data [%s] failed: %s", key, err)
		return
	}
	return
}

func (repo *Repo) downloadCloudIndex(id string, context map[string]interface{}) (downloadBytes int64, index *entity.Index, err error) {
	if !validObjectID(id) {
		return 0, nil, errors.New("invalid cloud index ID")
	}
	eventbus.Publish(eventbus.EvtCloudBeforeDownloadIndex, context, id)
	index = &entity.Index{}

	key := path.Join("indexes", id)
	data, err := repo.downloadCloudObject(key)
	if nil != err {
		return
	}
	err = gulu.JSON.UnmarshalJSON(data, index)
	if nil != err {
		return
	}
	if !strings.EqualFold(index.ID, id) {
		return 0, nil, errors.New("cloud index ID mismatch")
	}
	downloadBytes += int64(len(data))

	if !index.VerifyAESKey(repo.store.AesKey) {
		err = cloud.ErrDecryptFailed
		logging.LogErrorf("cloud index [%s] verify AES key failed", index.String())
		return
	}
	return
}

func (repo *Repo) downloadCloudLatest(context map[string]interface{}) (downloadBytes int64, index *entity.Index, err error) {
	downloadBytes, index, _, err = repo.readSyncLatest(context)
	return
}

func (repo *Repo) readSyncLatest(context map[string]interface{}) (int64, *entity.Index, syncBase, error) {
	eventbus.Publish(eventbus.EvtCloudBeforeDownloadRef, context, "refs/latest")
	base, err := repo.readSyncBase()
	if err != nil {
		return 0, nil, base, err
	}
	if base.id == "" {
		return 0, &entity.Index{}, base, nil
	}
	n, index, err := repo.downloadCloudIndex(base.id, context)
	if err != nil {
		return 0, nil, base, fmt.Errorf("read referenced snapshot %s: %w", base.id, err)
	}
	if base.sequenceID != "" && base.sequenceID != base.id {
		size, alternate, readErr := repo.downloadCloudIndex(base.sequenceID, context)
		if readErr != nil {
			return 0, nil, base, readErr
		}
		n += size
		if alternate.Created > index.Created {
			index = alternate
		}
	}
	return n, index, base, nil
}

func (repo *Repo) getSeqNumLatest() (id string, maxSeqNum int, seqNumLatests []string, err error) {
	refs, listErr := repo.cloud.ListObjects("refs/")
	if nil != listErr {
		err = listErr
		return
	}
	for _, ref := range refs {
		if ref == nil {
			continue
		}
		if !strings.HasPrefix(ref.Path, "latest-") {
			continue
		}

		p := strings.TrimPrefix(ref.Path, "latest-")
		parts := strings.Split(p, "-")
		if len(parts) != 2 || !validObjectID(parts[1]) {
			logging.LogWarnf("invalid cloud sequence reference [%s]", ref.Path)
			continue
		}

		seqNum, parseErr := strconv.Atoi(parts[0])
		if parseErr != nil || seqNum < 1 {
			logging.LogWarnf("invalid cloud sequence reference [%s]", ref.Path)
			continue
		}
		if seqNum > maxSeqNum {
			maxSeqNum = seqNum
			id = strings.ToLower(parts[1])
		}

		seqNumLatests = append(seqNumLatests, "refs/"+ref.Path)
	}
	return
}

func (repo *Repo) genSyncHistory(now, relPath, absPath string) (err error) {
	historyDir, err := repo.getHistoryDirNow(now, "sync")
	if nil != err {
		return
	}

	historyPath := filepath.Join(historyDir, relPath)
	if err = gulu.File.Copy(absPath, historyPath); nil != err {
		return
	}
	return
}

func (repo *Repo) getHistoryDirNow(now, suffix string) (ret string, err error) {
	ret = filepath.Join(repo.HistoryPath, now+"-"+suffix)
	err = os.MkdirAll(ret, 0755)
	return
}

func (repo *Repo) CheckoutFilesFromCloud(files []*entity.File, context map[string]interface{}) (stat *DownloadTrafficStat, err error) {
	stat = &DownloadTrafficStat{}

	chunkIDs := repo.getChunks(files)
	chunkIDs, err = repo.localNotFoundChunks(chunkIDs)
	if nil != err {
		return
	}

	stat.DownloadBytes, err = repo.downloadCloudChunksPut(chunkIDs, context)
	if nil != err {
		return
	}
	stat.DownloadChunkCount += len(chunkIDs)

	err = repo.checkoutFiles(files, context)
	return
}

func (repo *Repo) RemoveCloudRepo(name string) (err error) {
	lock.Lock()
	defer lock.Unlock()

	context := map[string]interface{}{eventbus.CtxPushMsg: eventbus.CtxPushMsgToStatusBar}
	err = repo.tryLockCloud("remove", context)
	if nil != err {
		return
	}
	defer repo.unlockCloud(context)

	return repo.cloud.RemoveRepo(name)
}

func (repo *Repo) CreateCloudRepo(name string) (err error) {
	lock.Lock()
	defer lock.Unlock()

	context := map[string]interface{}{eventbus.CtxPushMsg: eventbus.CtxPushMsgToStatusBar}
	err = repo.tryLockCloud("create", context)
	if nil != err {
		return
	}
	defer repo.unlockCloud(context)

	return repo.cloud.CreateRepo(name)
}

func (repo *Repo) GetCloudRepos() (repos []*cloud.Repo, size int64, err error) {
	return repo.cloud.GetRepos()
}

func (repo *Repo) GetCloudAvailableSize() (ret int64) {
	return repo.cloud.GetAvailableSize()
}

func (repo *Repo) GetCloudRepoStat() (stat *cloud.Stat, err error) {
	return repo.cloud.GetStat()
}
