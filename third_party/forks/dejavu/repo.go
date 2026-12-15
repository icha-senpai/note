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
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"math"
	"os"
	"path"
	"path/filepath"
	"reflect"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/icha-senpai/note/third_party/forks/dejavu/cloud"
	"github.com/icha-senpai/note/third_party/forks/dejavu/entity"
	"github.com/icha-senpai/note/third_party/forks/dejavu/util"
	"github.com/icha-senpai/note/third_party/forks/eventbus"
	"github.com/icha-senpai/note/third_party/forks/filelock"
	"github.com/icha-senpai/note/third_party/forks/gulu"
	"github.com/icha-senpai/note/third_party/forks/logging"
	"github.com/icha-senpai/note/third_party/forks/lute/ast"
	"github.com/icha-senpai/note/third_party/forks/lute/html"
	jsoniter "github.com/json-iterator/go"
	"github.com/panjf2000/ants/v2"
	"github.com/restic/chunker"
	ignore "github.com/sabhiram/go-gitignore"
)

type Repo struct {
	// BeforeSyncCheckout can preserve application-level generations before
	// file-level conflict resolution. All incoming chunks are locally available.
	BeforeSyncCheckout func(local, remote, base []*entity.File) error
	BeforeSyncUpload   func(local, remote, base []*entity.File) error
	DataPath           string
	Path               string
	HistoryPath        string
	TempPath           string
	DeviceID           string
	DeviceName         string
	DeviceOS           string
	IgnoreLines        []string

	store       *Store
	chunkPol    chunker.Pol
	cloud       cloud.Cloud
	leaseID     string
	stopRefresh chan struct{}
	fileStateMu sync.Mutex
	fileState   *localFileState
}

func NewRepo(dataPath, repoPath, historyPath, tempPath, deviceID, deviceName, deviceOS string, aesKey []byte, ignoreLines []string, cloud cloud.Cloud) (ret *Repo, err error) {
	if nil != cloud {
		cloud.GetConf().RepoPath = repoPath
	}
	ret = &Repo{
		DataPath:    filepath.Clean(dataPath),
		Path:        filepath.Clean(repoPath),
		HistoryPath: filepath.Clean(historyPath),
		TempPath:    filepath.Clean(tempPath),
		DeviceID:    deviceID,
		DeviceName:  deviceName,
		DeviceOS:    deviceOS,
		cloud:       cloud,
		chunkPol:    chunker.Pol(0x3DA3358B4DC173),
	}
	if !strings.HasSuffix(ret.DataPath, string(os.PathSeparator)) {
		ret.DataPath += string(os.PathSeparator)
	}
	if !strings.HasSuffix(ret.Path, string(os.PathSeparator)) {
		ret.Path += string(os.PathSeparator)
	}
	if !strings.HasSuffix(ret.HistoryPath, string(os.PathSeparator)) {
		ret.HistoryPath += string(os.PathSeparator)
	}
	ignoreLines = gulu.Str.RemoveDuplicatedElem(ignoreLines)
	ret.IgnoreLines = ignoreLines
	ret.store, err = NewStore(ret.Path, aesKey)
	return
}

var (
	ErrRepoFatal  = errors.New("repo fatal error")
	ErrEmptyIndex = errors.New("empty index")
	// ErrIndexFileChanged indicates that the file has changed during the index process.
	// Improve data snapshot and sync robustness
	ErrIndexFileChanged = errors.New("file changed")
)

var lock = sync.Mutex{}

func (repo *Repo) CountIndexes() (ret int, err error) {
	dir := filepath.Join(repo.Path, "indexes")
	files, err := os.ReadDir(dir)
	if nil != err {
		logging.LogErrorf("read dir [%s] failed: %s", dir, err)
		return
	}

	for _, file := range files {
		if file.IsDir() {
			continue
		}

		id := file.Name()
		if 40 == len(id) {
			ret++
		}
	}
	return
}

func (repo *Repo) Reset() (err error) {
	lock.Lock()
	defer lock.Unlock()

	if err = os.RemoveAll(repo.Path); nil != err {
		return
	}
	if err = os.MkdirAll(repo.Path, 0755); nil != err {
		return
	}
	return
}

func (repo *Repo) Purge(ctx context.Context, retentionIndexIDs ...string) (ret *entity.PurgeStat, err error) {
	lock.Lock()
	defer lock.Unlock()
	_, latestErr := os.Stat(filepath.Join(repo.Path, "refs", "latest"))
	if _, err = repo.Latest(); err != nil {
		if errors.Is(err, ErrNotFoundIndex) {
			return &entity.PurgeStat{}, nil
		}
		return nil, err
	}
	if errors.Is(latestErr, os.ErrNotExist) {
		return nil, errors.New("latest snapshot reference was recovered; retry purge after review")
	}
	if latestErr != nil {
		return nil, latestErr
	}
	return repo.store.Purge(ctx, retentionIndexIDs...)
}

// Support manual purge of unreferenced data snapshots in the S3/WebDAV cloud storage
func (repo *Repo) PurgeCloud() (ret *entity.PurgeStat, err error) {
	lock.Lock()
	defer lock.Unlock()

	lockCtx := map[string]interface{}{eventbus.CtxPushMsg: eventbus.CtxPushMsgToNone}
	err = repo.tryLockCloud("purge", lockCtx)
	if nil != err {
		return
	}
	defer repo.unlockCloud(lockCtx)

	logging.LogInfof("purging cloud...")
	context := map[string]interface{}{eventbus.CtxPushMsg: eventbus.CtxPushMsgToStatusBarAndProgress}
	eventbus.Publish(eventbus.EvtCloudPurgeListObjects, context)
	objInfos, listErr := repo.cloud.ListObjects("objects/")
	if nil != listErr {
		logging.LogErrorf("list objects failed: %s", listErr)
		err = listErr
		return
	}

	objIDs := map[string]string{}
	for objPath := range objInfos {
		objID := strings.ReplaceAll(objPath, "/", "")
		if !validObjectID(objID) || objPath != objID[:2]+"/"+objID[2:] || objInfos[objPath] == nil {
			logging.LogWarnf("invalid object path [%s]", objPath)
			continue
		}
		objIDs[strings.ToLower(objID)] = objPath
	}

	eventbus.Publish(eventbus.EvtCloudPurgeListIndexes, context)
	indexIDs, listErr := repo.cloud.ListObjects("indexes/")
	if nil != listErr {
		logging.LogErrorf("list indexes failed: %s", listErr)
		err = listErr
		return
	}

	if len(objInfos) > 0 && len(objIDs) == 0 {
		return nil, errors.New("cloud object listing is not recursive or contains no valid objects")
	}
	if 1 > len(indexIDs) || 1 > len(objIDs) {
		logging.LogInfof("skip purge cloud")
		return
	}

	eventbus.Publish(eventbus.EvtCloudPurgeListRefs, context)
	refs, listErr := repo.cloud.ListObjects("refs/")
	if nil != listErr {
		logging.LogErrorf("list refs failed: %s", listErr)
		err = listErr
		return
	}

	refIndexIDs := map[string]bool{}
	for r := range refs {
		if r == "tags" {
			return nil, errors.New("cloud reference listing is not recursive")
		}
		if r == "" || r == "." || r == ".." || strings.Contains(r, `\`) ||
			path.IsAbs(r) || path.Clean(r) != r || strings.HasPrefix(r, "../") {
			return nil, errors.New("invalid cloud ref path")
		}
		ref, getErr := repo.cloud.DownloadObject(path.Join("refs", r))
		if nil != getErr {
			err = getErr
			logging.LogErrorf("get ref [%s] failed: %s", r, err)
			return
		}

		refID := strings.TrimSpace(string(ref))
		if !validObjectID(refID) {
			return nil, errors.New("invalid cloud ref index ID")
		}
		refIndexIDs[strings.ToLower(refID)] = true
	}
	if len(refIndexIDs) == 0 {
		return nil, errors.New("cloud repository has no snapshot references")
	}

	unreferencedIndexIDs := map[string]bool{}
	for indexID := range indexIDs {
		if validObjectID(indexID) && !refIndexIDs[strings.ToLower(indexID)] {
			unreferencedIndexIDs[indexID] = true
		}
	}

	eventbus.Publish(eventbus.EvtCloudPurgeDownloadIndexes, context)
	referencedFileIDs := map[string]bool{}
	referencedObjIDs := map[string]bool{}
	for refID := range refIndexIDs {
		index, getErr := repo.cloud.GetIndex(refID)
		if nil != getErr {
			return nil, getErr
		}
		if index == nil || !strings.EqualFold(index.ID, refID) {
			return nil, errors.New("cloud index ID mismatch")
		}

		for _, fileID := range index.Files {
			if !validObjectID(fileID) {
				return nil, errors.New("invalid cloud file ID")
			}
			fileID = strings.ToLower(fileID)
			referencedObjIDs[fileID] = true
			referencedFileIDs[fileID] = true
		}
	}

	var files []*entity.File
	var filesIDs []string
	for fileID := range referencedFileIDs {
		f, getErr := repo.store.readFileFromDisk(fileID)
		if getErr == nil {
			files = append(files, f)
			continue
		}
		if !errors.Is(getErr, os.ErrNotExist) {
			return nil, getErr
		}

		filesIDs = append(filesIDs, fileID)
	}

	eventbus.Publish(eventbus.EvtCloudPurgeDownloadFiles, context)
	_, dFiles, downloadErr := repo.downloadCloudFilesPut(filesIDs, map[string]interface{}{eventbus.CtxPushMsg: eventbus.CtxPushMsgToNone})
	if nil != downloadErr {
		err = downloadErr
		logging.LogErrorf("download cloud files failed: %s", err)
		return
	}
	files = append(files, dFiles...)

	seenFiles := map[string]bool{}
	for _, f := range files {
		if f == nil || f.Size < 0 || len(f.Chunks) == 0 || !validObjectID(f.ID) || !referencedFileIDs[strings.ToLower(f.ID)] ||
			!f.ValidID() {
			return nil, errors.New("invalid cloud file metadata")
		}
		seenFiles[strings.ToLower(f.ID)] = true
		for _, chunkID := range f.Chunks {
			if !validObjectID(chunkID) {
				return nil, errors.New("invalid cloud chunk ID")
			}
			referencedObjIDs[strings.ToLower(chunkID)] = true
		}
	}
	if len(seenFiles) != len(referencedFileIDs) {
		return nil, errors.New("missing cloud file metadata")
	}
	for id := range referencedObjIDs {
		if _, ok := objIDs[id]; !ok {
			return nil, errors.New("referenced cloud object is missing from listing")
		}
	}

	unreferencedIDs := map[string]bool{}
	for objID := range objIDs {
		if !referencedObjIDs[objID] {
			unreferencedIDs[objID] = true
		}
	}

	ret = &entity.PurgeStat{}
	ret.Indexes = len(unreferencedIndexIDs)

	unreferencedPaths := []string{}
	for unreferencedID := range unreferencedIDs {
		unreferencedPath := objIDs[unreferencedID]
		objInfo := objInfos[unreferencedPath]
		if nil == objInfo {
			logging.LogWarnf("unreferenced object [%s] not found", unreferencedPath)
			continue
		}

		ret.Size += objInfo.Size
		ret.Objects++

		unreferencedPaths = append(unreferencedPaths, unreferencedPath)
	}
	unreferencedPaths = gulu.Str.RemoveDuplicatedElem(unreferencedPaths)

	checkIndexIDs, listErr := repo.cloud.ListObjects("check/indexes/")
	if listErr != nil {
		return nil, listErr
	}
	var unreferencedCheckIndexPaths []string
	for checkIndexID := range checkIndexIDs {
		if !validObjectID(checkIndexID) {
			continue
		}
		checkIndexPath := path.Join("check", "indexes", checkIndexID)
		unreferencedCheckIndexPaths = append(unreferencedCheckIndexPaths, checkIndexPath)
	}
	eventbus.Publish(eventbus.EvtCloudPurgeRemoveIndexes, context)
	err = repo.removeCloudObjects(unreferencedCheckIndexPaths)
	if nil != err {
		logging.LogErrorf("remove unreferenced check indexes failed: %s", err)
		return
	}

	var unreferencedIndexPaths []string
	for unreferencedID := range unreferencedIndexIDs {
		indexPath := path.Join("indexes", unreferencedID)
		unreferencedIndexPaths = append(unreferencedIndexPaths, indexPath)
	}

	eventbus.Publish(eventbus.EvtCloudPurgeRemoveIndexes, context)
	err = repo.removeCloudObjects(unreferencedIndexPaths)
	if nil != err {
		logging.LogErrorf("remove unreferenced indexes failed: %s", err)
		return
	}

	eventbus.Publish(eventbus.EvtCloudPurgeRemoveIndexesV2, context)
	err = repo.purgeIndexesV2(refIndexIDs)
	if nil != err {
		logging.LogErrorf("purge indexes-v2.json failed: %s", err)
		return
	}

	var unreferencedObjPaths []string
	for _, unreferencedPath := range unreferencedPaths {
		objPath := path.Join("objects", unreferencedPath)
		unreferencedObjPaths = append(unreferencedObjPaths, objPath)
	}
	eventbus.Publish(eventbus.EvtCloudPurgeRemoveObjects, context)
	err = repo.removeCloudObjects(unreferencedObjPaths)
	if nil != err {
		logging.LogErrorf("remove unreferenced objects failed: %s", err)
		return
	}

	logging.LogInfof("purged cloud, [%d] indexes, [%d] objects, [%d] bytes", ret.Indexes, ret.Objects, ret.Size)
	return
}

func (repo *Repo) purgeIndexesV2(refIndexIDs map[string]bool) (err error) {
	data, err := repo.cloud.DownloadObject("indexes-v2.json")
	if nil != err {
		if !errors.Is(err, cloud.ErrCloudObjectNotFound) {
			return
		}
		err = nil
		return
	}

	data, err = repo.store.compressDecoder.DecodeAll(data, nil)
	if nil != err {
		return
	}

	indexes := &cloud.Indexes{}
	if 0 < len(data) {
		if err = gulu.JSON.UnmarshalJSON(data, &indexes); nil != err {
			logging.LogWarnf("unmarshal cloud indexes-v2.json failed: %s", err)
		}
	}

	var tmp []*cloud.Index
	for _, index := range indexes.Indexes {
		if refIndexIDs[index.ID] {
			tmp = append(tmp, index)
		}
	}
	indexes.Indexes = tmp

	if data, err = gulu.JSON.MarshalIndentJSON(indexes, "", "\t"); nil != err {
		return
	}

	data = repo.store.compressEncoder.EncodeAll(data, nil)

	if err = gulu.File.WriteFileSafer(filepath.Join(repo.Path, "indexes-v2.json"), data, 0644); nil != err {
		return
	}

	_, err = repo.cloud.UploadObject("indexes-v2.json", true)
	return
}

func (repo *Repo) GetIndex(id string) (index *entity.Index, err error) {
	lock.Lock()
	defer lock.Unlock()
	return repo.store.GetIndex(id)
}

func (repo *Repo) PutIndex(index *entity.Index) (err error) {
	lock.Lock()
	defer lock.Unlock()
	return repo.store.PutIndex(index)
}

var workspaceDataDirs = []string{"assets", "emojis", "snippets", "storage", "templates", "widgets", "plugins", "public", "snippets"}
var removeEmptyDirExcludes = append(workspaceDataDirs, ".git")

func (repo *Repo) Checkout(id string, context map[string]interface{}) (upserts, removes []*entity.File, err error) {
	upserts, removes, _, err = repo.CheckoutWithChanges(id, context)
	return
}

func (repo *Repo) CheckoutWithChanges(id string, context map[string]interface{}, onChange ...func()) (upserts, removes []*entity.File, changed bool, err error) {
	lock.Lock()
	defer lock.Unlock()
	markChanged := func() {
		changed = true
		for _, observer := range onChange {
			if observer != nil {
				observer()
			}
		}
	}

	index, err := repo.store.GetIndex(id)
	if nil != err {
		return
	}

	_, statErr := os.Stat(repo.DataPath)
	if err = os.MkdirAll(repo.DataPath, 0755); nil != err {
		return
	}
	if errors.Is(statErr, os.ErrNotExist) {
		markChanged()
	}
	var files []*entity.File
	ignoreMatcher := repo.ignoreMatcher()
	eventbus.Publish(eventbus.EvtCheckoutBeforeWalkData, context, repo.DataPath)
	err = filelock.Walk(repo.DataPath, func(path string, d fs.DirEntry, err error) error {
		if nil != err {
			logging.LogErrorf("walk data failed: %s", err)
			return err
		}

		info, err := d.Info()
		if nil != err {
			logging.LogErrorf("walk data failed: %s", err)
			return err
		}
		if ignored, ignoreResult := repo.builtInIgnore(info, path); ignored || nil != ignoreResult {
			return ignoreResult
		}

		p := repo.relPath(path)
		if ignoreMatcher.MatchesPath(p) {
			return nil
		}

		files = append(files, entity.NewFile(p, info.Size(), info.ModTime().UnixMilli()))
		eventbus.Publish(eventbus.EvtCheckoutWalkData, context, p)
		return nil
	})
	if nil != err {
		return
	}

	latestFiles, err := repo.getFiles(index.Files)
	if nil != err {
		return
	}

	if _, err = repo.validateCheckoutFiles(repo.DataPath, latestFiles); err != nil {
		return
	}
	rootReal, err := resolveRealPath(repo.DataPath)
	if err != nil {
		return nil, nil, changed, err
	}
	targets := make(map[string]bool, len(latestFiles))
	for _, file := range latestFiles {
		_, key, pathErr := checkoutDestination(repo.DataPath, rootReal, file.Path)
		if pathErr != nil {
			return nil, nil, changed, pathErr
		}
		targets[key] = true
		var same bool
		same, err = repo.checkoutMatches(file)
		if err != nil {
			return nil, nil, changed, err
		}
		if !same {
			upserts = append(upserts, file)
		}
	}
	for _, file := range files {
		_, key, pathErr := checkoutDestination(repo.DataPath, rootReal, file.Path)
		if pathErr != nil {
			return nil, nil, changed, pathErr
		}
		if !targets[key] {
			removes = append(removes, file)
		}
	}
	if 1 > len(upserts) && 1 > len(removes) {
		return
	}

	err = repo.checkoutBatchApply(repo.DataPath, upserts, removes, context, markChanged)
	if nil != err {
		return
	}
	gulu.File.RemoveEmptyDirs(repo.DataPath, removeEmptyDirExcludes...)
	return
}

type IndexOptions struct {
	FullCheck bool
}

func (repo *Repo) Index(memo string, checkChunks bool, context map[string]interface{}) (*entity.Index, error) {
	return repo.IndexWithOptions(memo, checkChunks, context, IndexOptions{})
}

func (repo *Repo) IndexWithOptions(memo string, checkChunks bool, context map[string]interface{}, options IndexOptions) (ret *entity.Index, err error) {
	lock.Lock()
	defer lock.Unlock()

	ret, err = repo.indexWithOptions(memo, checkChunks, context, options)
	return
}

func (repo *Repo) GetFiles(index *entity.Index) (ret []*entity.File, err error) {
	ret, err = repo.getFiles(index.Files)
	return
}

func (repo *Repo) GetFilesIter(index *entity.Index, handler func(file *entity.File) error) (err error) {
	for _, fileID := range index.Files {
		file, getErr := repo.GetFile(fileID)
		if nil != getErr {
			err = getErr
			return
		}

		if err = handler(file); nil != err {
			return
		}
	}
	return
}

func (repo *Repo) GetFile(fileID string) (ret *entity.File, err error) {
	ret, err = repo.store.GetFile(fileID)
	return
}

func (repo *Repo) ValidateCheckoutFile(file *entity.File) error {
	_, err := repo.validateCheckoutFiles(repo.DataPath, []*entity.File{file})
	return err
}

func (repo *Repo) OpenFile(file *entity.File) (ret []byte, err error) {
	ret, err = repo.openFile(file)
	return
}

type IndexFilter func(*entity.Index) bool

func matchesIndexFilters(index *entity.Index, filters []IndexFilter) bool {
	for _, filter := range filters {
		if filter != nil && !filter(index) {
			return false
		}
	}
	return true
}

func pageBounds(total, page, pageSize int) (start, end, pageCount int) {
	if page <= 0 {
		page = 1
	}
	if pageSize <= 0 {
		pageSize = 32
	}
	pageCount = total / pageSize
	if total%pageSize != 0 {
		pageCount++
	}
	if total == 0 || page > pageCount {
		return 0, 0, pageCount
	}
	start = (page - 1) * pageSize
	end = start + min(pageSize, total-start)
	return
}

func (repo *Repo) SearchFile(keyword string, page int, pageSize int, filters ...IndexFilter) (ret []*entity.File, fileIndexIDs map[string]string, totalCount, pageCount int, err error) {
	if page <= 0 {
		page = 1
	}
	if pageSize <= 0 {
		pageSize = 32
	}

	keyword = strings.ToLower(keyword)

	var allFileIDs []string
	idSet := map[string]bool{}
	fileIndexIDsMap := map[string]string{}
	var collectErr error
	lock.Lock()
	{
		_, _, collectErr = repo.getIndexesIter(1, math.MaxInt, func(index *entity.Index) error {
			for _, fileID := range index.Files {
				if !idSet[fileID] {
					idSet[fileID] = true
					allFileIDs = append(allFileIDs, fileID)
					fileIndexIDsMap[fileID] = index.ID
				}
			}
			return nil
		}, filters...)
	}
	lock.Unlock()
	if nil != collectErr {
		err = collectErr
		return
	}
	idSet = nil

	if 0 == len(allFileIDs) {
		return
	}

	var matches []*entity.File
	matchSeen := map[string]bool{}
	var mu sync.Mutex
	var wg sync.WaitGroup
	var workerErrs []error
	var errMu sync.Mutex

	poolSize := 4
	if len(allFileIDs) < poolSize {
		poolSize = len(allFileIDs)
	}

	p, poolErr := ants.NewPoolWithFunc(poolSize, func(arg interface{}) {
		defer wg.Done()

		fileID := arg.(string)
		file, getErr := repo.store.GetFile(fileID)
		if nil != getErr {
			logging.LogErrorf("get file [%s] failed: %s", fileID, getErr)
			errMu.Lock()
			workerErrs = append(workerErrs, getErr)
			errMu.Unlock()
			return
		}

		mu.Lock()
		if matchSeen[file.ID] {
			mu.Unlock()
			return
		}
		mu.Unlock()

		name := path.Base(file.Path)
		if strings.HasSuffix(name, ".sy") && !ast.IsNodeIDPattern(keyword) {
			var data []byte
			for _, c := range file.Chunks {
				chunk, chunkErr := repo.store.GetChunk(c)
				if nil != chunkErr {
					logging.LogErrorf("get chunk [%s] for file [%s] failed: %s", c, file.Path, chunkErr)
					errMu.Lock()
					workerErrs = append(workerErrs, chunkErr)
					errMu.Unlock()
					return
				}
				data = append(data, chunk.Data...)
			}

			docIAL := map[string]string{}
			iter := jsoniter.ParseBytes(jsoniter.ConfigCompatibleWithStandardLibrary, data)
			for field := iter.ReadObject(); field != ""; field = iter.ReadObject() {
				if field == "Properties" {
					iter.ReadVal(&docIAL)
					break
				} else {
					iter.Skip()
				}
			}

			for k, v := range docIAL {
				docIAL[k] = html.UnescapeAttrVal(v)
			}
			if title := docIAL["title"]; "" != title {
				name = title
			}
		}

		if strings.Contains(strings.ToLower(name), keyword) {
			mu.Lock()
			if !matchSeen[file.ID] {
				matches = append(matches, file)
				matchSeen[file.ID] = true
			}
			mu.Unlock()
		}
	})
	if poolErr != nil {
		err = poolErr
		return
	}

	for _, fileID := range allFileIDs {
		wg.Add(1)
		if invokeErr := p.Invoke(fileID); invokeErr != nil {
			wg.Done()
			errMu.Lock()
			workerErrs = append(workerErrs, invokeErr)
			errMu.Unlock()
		}
	}
	wg.Wait()
	p.Release()

	if 0 < len(workerErrs) {
		err = workerErrs[0]
		return
	}

	sort.Slice(matches, func(i, j int) bool {
		if matches[i].Updated == matches[j].Updated {
			return matches[i].ID < matches[j].ID
		}
		return matches[i].Updated > matches[j].Updated
	})

	totalCount = len(matches)
	start, end, count := pageBounds(totalCount, page, pageSize)
	pageCount = count
	ret = matches[start:end]
	fileIndexIDs = make(map[string]string, len(ret))
	for _, f := range ret {
		fileIndexIDs[f.ID] = fileIndexIDsMap[f.ID]
	}
	return
}

func (repo *Repo) GetIndexesIter(page, pageSize int, handler func(index *entity.Index) error, filters ...IndexFilter) (totalCount, pageCount int, err error) {
	lock.Lock()
	defer lock.Unlock()
	return repo.getIndexesIter(page, pageSize, handler, filters...)
}

func (repo *Repo) getIndexesIter(page, pageSize int, handler func(index *entity.Index) error, filters ...IndexFilter) (totalCount, pageCount int, err error) {
	if handler == nil {
		return 0, 0, fmt.Errorf("handler is nil")
	}

	dir := filepath.Join(repo.Path, "indexes")
	entries, readErr := os.ReadDir(dir)
	if errors.Is(readErr, os.ErrNotExist) {
		if state := repo.noIndexError(); !errors.Is(state, ErrNotFoundIndex) {
			return 0, 0, state
		}
		return 0, 0, nil
	}
	if readErr != nil {
		logging.LogErrorf("read dir [%s] failed: %s", dir, readErr)
		err = readErr
		return
	}

	type idxEntry struct {
		id  string
		mod time.Time
	}
	var list []idxEntry
	for _, e := range entries {
		if e.IsDir() {
			continue
		}
		name := e.Name()
		if !validObjectID(name) {
			continue
		}
		info, infoErr := e.Info()
		if infoErr != nil {
			return 0, 0, infoErr
		}
		if info.IsDir() {
			continue
		}
		list = append(list, idxEntry{id: name, mod: info.ModTime()})
	}

	sort.Slice(list, func(i, j int) bool {
		if list[i].mod.Equal(list[j].mod) {
			return list[i].id < list[j].id
		}
		return list[i].mod.After(list[j].mod)
	})

	var filtered bool
	for _, filter := range filters {
		if filter != nil {
			filtered = true
			break
		}
	}
	if filtered {
		indexes := make([]*entity.Index, 0, len(list))
		for _, item := range list {
			index, getErr := repo.store.GetIndex(item.id)
			if getErr != nil {
				return 0, 0, getErr
			}
			if matchesIndexFilters(index, filters) {
				indexes = append(indexes, index)
			}
		}
		totalCount = len(indexes)
		start, end, count := pageBounds(totalCount, page, pageSize)
		pageCount = count
		for _, index := range indexes[start:end] {
			if err = handler(index); err != nil {
				return
			}
		}
		return
	}

	totalCount = len(list)
	start, end, count := pageBounds(totalCount, page, pageSize)
	pageCount = count
	for _, it := range list[start:end] {
		index, getErr := repo.store.GetIndex(it.id)
		if getErr != nil {
			err = getErr
			return
		}
		if hErr := handler(index); hErr != nil {
			err = hErr
			return
		}
	}
	return
}

func (repo *Repo) GetIndexes(page, pageSize int, filters ...IndexFilter) (ret []*entity.Index, totalCount, pageCount int, err error) {
	lock.Lock()
	defer lock.Unlock()
	totalCount, pageCount, err = repo.getIndexesIter(page, pageSize, func(index *entity.Index) error {
		ret = append(ret, index)
		return nil
	}, filters...)
	return
}

func (repo *Repo) removeCloudObjects(objects []string) (err error) {
	if len(objects) == 0 {
		return nil
	}
	waitGroup := &sync.WaitGroup{}
	var removeErr error
	poolSize := repo.cloud.GetConcurrentReqs()
	if poolSize > len(objects) {
		poolSize = len(objects)
	}

	p, err := ants.NewPoolWithFunc(poolSize, func(arg interface{}) {
		defer waitGroup.Done()
		if nil != removeErr {
			return
		}

		fileID := arg.(string)
		rmErr := repo.cloud.RemoveObject(fileID)
		if nil != rmErr {
			removeErr = rmErr
			return
		}
	})
	if nil != err {
		return
	}

	for _, obj := range objects {
		waitGroup.Add(1)
		if err = p.Invoke(obj); nil != err {
			logging.LogErrorf("invoke failed: %s", err)
			return
		}
		if nil != removeErr {
			err = removeErr
			return
		}
	}
	waitGroup.Wait()
	p.Release()
	if nil != removeErr {
		err = removeErr
		return
	}
	return
}

func (repo *Repo) index(memo string, checkChunks bool, context map[string]interface{}) (ret *entity.Index, err error) {
	return repo.indexWithOptions(memo, checkChunks, context, IndexOptions{})
}

func (repo *Repo) indexWithOptions(memo string, checkChunks bool, context map[string]interface{}, options IndexOptions) (ret *entity.Index, err error) {
	for i := 0; i < 7; i++ {
		ret, err = repo.index0(memo, checkChunks, context, options)
		if nil == err {
			return
		}

		if !errors.Is(err, ErrIndexFileChanged) {
			return
		}

		logging.LogWarnf("index failed, caused by: %s, retrying [%d]", err, i)
	}

	logging.LogWarnf("index failed after 7 retries, caused by: %s", err)
	return
}

func (repo *Repo) index0(memo string, checkChunks bool, context map[string]interface{}, options IndexOptions) (ret *entity.Index, err error) {
	var files []*entity.File
	stamps := map[string]fileStamp{}
	ignoreMatcher := repo.ignoreMatcher()
	eventbus.Publish(eventbus.EvtIndexBeforeWalkData, context, repo.DataPath)
	start := time.Now()
	err = filelock.Walk(repo.DataPath, func(path string, d fs.DirEntry, err error) error {
		if nil != err {
			if isNoSuchFileOrDirErr(err) {
				// An error `Failed to create data snapshot` is occasionally reported during automatic data sync
				logging.LogInfof("ignore not exist err [%s]", err)
				return nil
			}
			logging.LogErrorf("walk data failed: %s", err)
			return err
		}

		info, err := d.Info()
		if nil != err {
			logging.LogErrorf("walk data failed: %s", err)
			return err
		}
		if ignored, ignoreErr := repo.builtInIgnore(info, path); ignored || nil != ignoreErr {
			return ignoreErr
		}

		p := repo.relPath(path)
		if ignoreMatcher.MatchesPath(p) {
			return nil
		}

		files = append(files, entity.NewFile(p, info.Size(), info.ModTime().UnixMilli()))
		stamps[p] = stampFile(path, info)
		eventbus.Publish(eventbus.EvtIndexWalkData, context, p)
		return nil
	})
	if nil != err {
		logging.LogErrorf("walk data failed: %s", err)
		return
	}
	logging.LogInfof("walk data [files=%d] cost [%s]", len(files), time.Since(start))
	//sort.Slice(files, func(i, j int) bool { return files[i].Updated > files[j].Updated })
	//for _, f := range files {
	//	logging.LogInfof("walked data [file=%s]", f.Path)
	//}
	if 1 > len(files) {
		err = ErrEmptyIndex
		logging.LogErrorf("empty index [%s]", repo.DataPath)
		return
	}

	latest, err := repo.Latest()
	init := false
	if nil != err {
		if ErrNotFoundIndex != err {
			logging.LogErrorf("get latest index failed: %s", err)
			return
		}

		latest = &entity.Index{
			ID:         util.RandHash(),
			Memo:       memo,
			Created:    time.Now().UnixMilli(),
			SystemID:   repo.DeviceID,
			SystemName: repo.DeviceName,
			SystemOS:   repo.DeviceOS,
		}
		latest.InitAESKeyVerifyVal(repo.store.AesKey)
		init = true
	}

	var upserts, removes, latestFiles []*entity.File
	fullLatest := repo.getFullLatest(latest)
	if nil != fullLatest {
		latestFiles = fullLatest.Files
	} else {
		var workerErrs []error
		workerErrLock := sync.Mutex{}
		if !init {
			start = time.Now()
			count := atomic.Int32{}
			total := len(files)
			eventbus.Publish(eventbus.EvtIndexBeforeGetLatestFiles, context, total)
			lock := &sync.Mutex{}
			waitGroup := &sync.WaitGroup{}
			p, _ := ants.NewPoolWithFunc(4, func(arg interface{}) {
				defer waitGroup.Done()

				count.Add(1)
				eventbus.Publish(eventbus.EvtIndexGetLatestFile, context, int(count.Load()), total)

				fileID := arg.(string)
				var file *entity.File
				var getErr error
				if options.FullCheck {
					file, getErr = repo.store.readFileFromDisk(fileID)
				} else {
					file, getErr = repo.store.GetFile(fileID)
				}
				if nil != getErr {
					logging.LogErrorf("get file [%s] failed: %s", fileID, getErr)
					workerErrLock.Lock()
					workerErrs = append(workerErrs, ErrRepoFatal)
					workerErrLock.Unlock()
					return
				}

				lock.Lock()
				latestFiles = append(latestFiles, file)
				lock.Unlock()

			})

			for _, f := range latest.Files {
				waitGroup.Add(1)
				err = p.Invoke(f)
				if nil != err {
					logging.LogErrorf("invoke failed: %s", err)
					return
				}
			}
			waitGroup.Wait()
			p.Release()
			logging.LogInfof("get latest files [files=%d] cost [%s]", len(latestFiles), time.Since(start))
			if 0 < len(workerErrs) {
				err = workerErrs[0]
				logging.LogErrorf("get latest files failed: %s", err)
				return
			}
		}
	}

	if options.FullCheck || checkChunks {
		// Check local data chunk integrity before data synchronization
		for _, file := range latestFiles {
			var stored *entity.File
			var getErr error
			if options.FullCheck {
				stored, getErr = repo.store.readFileFromDisk(file.ID)
			} else {
				stored, getErr = repo.store.GetFile(file.ID)
			}
			if getErr != nil {
				return nil, getErr
			}
			if !reflect.DeepEqual(stored, file) {
				return nil, errors.New("snapshot file metadata mismatch")
			}
			if options.FullCheck {
				if err = repo.verifyStoredFile(stored); err != nil {
					return nil, err
				}
			} else {
				// Improve checking local data chunk integrity before data sync
				for _, chunkID := range stored.Chunks {
					info, statErr := repo.store.Stat(chunkID)
					if statErr != nil {
						return nil, statErr
					}
					if !info.Mode().IsRegular() || info.Mode().Perm()&0444 == 0 {
						return nil, os.ErrPermission
					}
					_, chunkPath := repo.store.AbsPath(chunkID)
					handle, openErr := os.Open(chunkPath)
					if openErr != nil {
						return nil, openErr
					}
					if closeErr := handle.Close(); closeErr != nil {
						return nil, closeErr
					}
				}
			}
		}
	}
	repo.loadFileState(latest.ID)
	upserts, removes, err = repo.diffLocalFiles(files, latestFiles, stamps, options.FullCheck)
	if err != nil {
		return nil, err
	}
	if 1 > len(upserts) && 1 > len(removes) {
		if err = repo.validateObservations(files); err != nil {
			return nil, err
		}
		ret = latest
		repo.saveFileState(ret, files)
		return
	}

	if init {
		ret = latest
	} else {
		ret = &entity.Index{
			ID:         util.RandHash(),
			Memo:       memo,
			Created:    time.Now().UnixMilli(),
			SystemID:   repo.DeviceID,
			SystemName: repo.DeviceName,
			SystemOS:   repo.DeviceOS,
		}
		ret.InitAESKeyVerifyVal(repo.store.AesKey)
	}

	count := atomic.Int32{}
	total := len(upserts)
	var workerErrs []error
	workerErrLock := sync.Mutex{}
	eventbus.Publish(eventbus.EvtIndexUpsertFiles, context, total)
	waitGroup := &sync.WaitGroup{}
	p, _ := ants.NewPoolWithFunc(4, func(arg interface{}) {
		defer waitGroup.Done()

		count.Add(1)
		file := arg.(*entity.File)
		putErr := repo.putFileChunks(file, stamps[file.Path], context, int(count.Load()), total)
		if nil != putErr {
			workerErrLock.Lock()
			workerErrs = append(workerErrs, putErr)
			workerErrLock.Unlock()
			return
		}

		if 1 > len(file.Chunks) {
			workerErrLock.Lock()
			putErr = fmt.Errorf("file [%s, %s, %s, %d] has no chunks", file.ID, file.Path, time.UnixMilli(file.Updated).Format("2006-01-02 15:04:05"), file.Size)
			workerErrs = append(workerErrs, putErr)
			workerErrLock.Unlock()
			return
		}
	})

	for _, file := range upserts {
		waitGroup.Add(1)
		err = p.Invoke(file)
		if nil != err {
			logging.LogErrorf("invoke failed: %s", err)
			return
		}
	}
	waitGroup.Wait()
	p.Release()

	if 0 < len(workerErrs) {
		for _, e := range workerErrs {
			if errors.Is(e, ErrIndexFileChanged) {
				err = e
				return
			}
		}

		err = workerErrs[0]
		logging.LogErrorf("put file chunks failed: %s", err)
		return
	}

	if err = repo.validateObservations(files); err != nil {
		return nil, err
	}
	for _, file := range files {
		ret.Files = append(ret.Files, file.ID)
		ret.Size += file.Size
	}
	ret.Count = len(ret.Files)

	err = repo.UpdateLatest(ret)
	if nil != err {
		logging.LogErrorf("update latest failed: %s", err)
		return
	}
	repo.saveFileState(ret, files)
	return
}

func (repo *Repo) builtInIgnore(info os.FileInfo, absPath string) (ignored bool, err error) {
	name := info.Name()
	if info.IsDir() {
		if strings.HasPrefix(name, ".") {
			if ".scribli" == name {
				return true, nil
			}
			return true, filepath.SkipDir
		}
		if "filesys_status_check" == name {
			return true, filepath.SkipDir
		}
		return true, nil
	} else {
		if strings.HasPrefix(name, ".") || strings.HasSuffix(name, ".tmp") {
			return true, nil
		}

		slashAbsPath := filepath.ToSlash(absPath)
		if strings.HasSuffix(slashAbsPath, "data/storage/local.json") {
			return true, nil
		}
		if strings.HasSuffix(slashAbsPath, "data/storage/recent-doc.json") {
			return true, nil
		}
		if strings.HasSuffix(slashAbsPath, "data/storage/ref-used.json") {
			return true, nil
		}
	}

	if gulu.File.IsHidden(absPath) {
		return true, nil
	}

	if !info.Mode().IsRegular() {
		return true, nil
	}
	return false, nil
}

func (repo *Repo) ignoreMatcher() *ignore.GitIgnore {
	return ignore.CompileIgnoreLines(repo.IgnoreLines...)
}

func (repo *Repo) absPath(relPath string) string {
	return filepath.Join(repo.DataPath, relPath)
}

func (repo *Repo) relPath(absPath string) string {
	absPath = filepath.Clean(absPath)
	return "/" + filepath.ToSlash(strings.TrimPrefix(absPath, repo.DataPath))
}

var indexAfterChunk = func(string) {}

func (repo *Repo) putFileChunks(file *entity.File, stamp fileStamp, context map[string]interface{}, count, total int) (err error) {
	absPath := repo.absPath(file.Path)
	filelock.Lock(absPath)
	defer filelock.Unlock(absPath)
	info, err := os.Stat(absPath)
	if err != nil {
		return err
	}
	if stampFile(absPath, info) != stamp {
		return ErrIndexFileChanged
	}
	reader, err := os.Open(absPath)
	if err != nil {
		return err
	}
	defer reader.Close()
	putChunk := func(data []byte) error {
		hash := util.Hash(data)
		if err := repo.store.PutChunk(&entity.Chunk{ID: hash, Data: data}); err != nil {
			return err
		}
		file.Chunks = append(file.Chunks, hash)
		indexAfterChunk(absPath)
		return nil
	}
	if file.Size < chunker.MinSize {
		data, readErr := io.ReadAll(reader)
		if readErr != nil {
			return readErr
		}
		if err = putChunk(data); err != nil {
			return err
		}
	} else {
		chnkr := chunker.NewWithBoundaries(reader, repo.chunkPol, chunker.MinSize, chunker.MaxSize)
		for {
			buf := make([]byte, chunker.MaxSize)
			chunk, chunkErr := chnkr.Next(buf)
			if errors.Is(chunkErr, io.EOF) {
				break
			}
			if chunkErr != nil {
				return chunkErr
			}
			if err = putChunk(chunk.Data); err != nil {
				return err
			}
		}
	}
	if err = reader.Close(); err != nil {
		return err
	}
	info, err = os.Stat(absPath)
	if err != nil {
		return err
	}
	if stampFile(absPath, info) != stamp {
		return ErrIndexFileChanged
	}
	eventbus.Publish(eventbus.EvtIndexUpsertFile, context, count, total)
	info, err = os.Stat(absPath)
	if err != nil {
		return err
	}
	if stampFile(absPath, info) != stamp {
		return ErrIndexFileChanged
	}
	stamp, err = repo.putIndexedFile(file, absPath, stamp)
	if err != nil {
		return err
	}
	repo.rememberFile(file, stamp)
	return nil
}

func (repo *Repo) getFiles(fileIDs []string) (ret []*entity.File, err error) {
	for _, fileID := range fileIDs {
		file, getErr := repo.store.GetFile(fileID)
		if nil != getErr {
			err = getErr
			return
		}
		ret = append(ret, file)
	}
	return
}

func (repo *Repo) openFile(file *entity.File) (ret []byte, err error) {
	for _, c := range file.Chunks {
		var chunk *entity.Chunk
		chunk, err = repo.store.GetChunk(c)
		if nil != err {
			return
		}
		ret = append(ret, chunk.Data...)
	}
	return
}

func (repo *Repo) removeFiles(files []*entity.File, context map[string]interface{}) (err error) {
	total := len(files)
	if 1 > total {
		return
	}

	eventbus.Publish(eventbus.EvtCheckoutRemoveFiles, context, total)
	for i, file := range files {
		absPath := repo.absPath(file.Path)
		if err = filelock.Remove(absPath); nil != err {
			return
		}
		eventbus.Publish(eventbus.EvtCheckoutRemoveFile, context, i+1, total)
	}
	return
}

func (repo *Repo) checkoutFiles(files []*entity.File, context map[string]interface{}) (err error) {
	if 1 > len(files) {
		return
	}

	//now := time.Now()

	var dotScriblis, assets, emojis, storage, plugins, widgets, templates, public, others, all []*entity.File
	for _, file := range files {
		if strings.Contains(file.Path, ".scribli") {
			dotScriblis = append(dotScriblis, file)
		} else if strings.HasPrefix(file.Path, "/assets/") {
			assets = append(assets, file)
		} else if strings.HasPrefix(file.Path, "/emojis/") {
			emojis = append(emojis, file)
		} else if strings.HasPrefix(file.Path, "/storage/") {
			storage = append(storage, file)
		} else if strings.HasPrefix(file.Path, "/plugins/") {
			plugins = append(plugins, file)
		} else if strings.HasPrefix(file.Path, "/widgets/") {
			widgets = append(widgets, file)
		} else if strings.HasPrefix(file.Path, "/templates/") {
			templates = append(templates, file)
		} else if strings.HasPrefix(file.Path, "/public/") {
			public = append(public, file)
		} else {
			others = append(others, file)
		}
	}
	files = nil

	sort.Slice(dotScriblis, func(i, j int) bool {
		return strings.Count(dotScriblis[i].Path, "/") < strings.Count(dotScriblis[j].Path, "/")
	})
	all = append(all, dotScriblis...)
	dotScriblis = nil

	sort.Slice(assets, func(i, j int) bool { return strings.Count(assets[i].Path, "/") < strings.Count(assets[j].Path, "/") })
	all = append(all, assets...)
	assets = nil

	sort.Slice(emojis, func(i, j int) bool { return strings.Count(emojis[i].Path, "/") < strings.Count(emojis[j].Path, "/") })
	all = append(all, emojis...)
	emojis = nil

	sort.Slice(storage, func(i, j int) bool { return strings.Count(storage[i].Path, "/") < strings.Count(storage[j].Path, "/") })
	all = append(all, storage...)
	storage = nil

	sort.Slice(plugins, func(i, j int) bool { return strings.Count(plugins[i].Path, "/") < strings.Count(plugins[j].Path, "/") })
	all = append(all, plugins...)
	plugins = nil

	sort.Slice(widgets, func(i, j int) bool { return strings.Count(widgets[i].Path, "/") < strings.Count(widgets[j].Path, "/") })
	all = append(all, widgets...)
	widgets = nil

	sort.Slice(templates, func(i, j int) bool {
		return strings.Count(templates[i].Path, "/") < strings.Count(templates[j].Path, "/")
	})
	all = append(all, templates...)
	templates = nil

	sort.Slice(public, func(i, j int) bool { return strings.Count(public[i].Path, "/") < strings.Count(public[j].Path, "/") })
	all = append(all, public...)
	public = nil

	sort.Slice(others, func(i, j int) bool { return strings.Count(others[i].Path, "/") < strings.Count(others[j].Path, "/") })
	all = append(all, others...)
	others = nil

	files = all
	err = repo.checkoutBatch(repo.DataPath, files, nil, context)
	//logging.LogInfof("checkout files done, total: %d, cost: %s", total, time.Since(now))
	return err
}

func (repo *Repo) checkoutFile(file *entity.File, checkoutDir string, count, total int, context map[string]interface{}) (err error) {
	return repo.checkoutBatch(checkoutDir, []*entity.File{file}, nil, context)
}

func isNoSuchFileOrDirErr(err error) bool {
	if nil == err {
		return false
	}
	return os.IsNotExist(err) || strings.Contains(err.Error(), "no such file or directory")
}

func (repo *Repo) isCloudS3() bool {
	if nil == repo.cloud {
		return false
	}

	switch repo.cloud.(type) {
	case *cloud.S3:
		return true
	default:
		return false
	}
}

func (repo *Repo) isCloudWebDAV() bool {
	if nil == repo.cloud {
		return false
	}

	switch repo.cloud.(type) {
	case *cloud.WebDAV:
		return true
	default:
		return false
	}
}
