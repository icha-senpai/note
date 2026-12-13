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

package cloud

import (
	"bytes"
	"encoding/hex"
	"errors"
	"fmt"
	"io/fs"
	"math"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/icha-senpai/note/third_party/forks/dejavu/entity"
	"github.com/icha-senpai/note/third_party/forks/gulu"
	"github.com/icha-senpai/note/third_party/forks/logging"
	"github.com/studio-b12/gowebdav"
)

type WebDAV struct {
	*BaseCloud
	Client *gowebdav.Client

	lock sync.Mutex
	dirs map[string]time.Time
}

var ErrWebDAVInvalidResponse = errors.New("WebDAV endpoint did not return a collection or repository data")

func NewWebDAV(baseCloud *BaseCloud, client *gowebdav.Client) (ret *WebDAV) {
	ret = &WebDAV{
		BaseCloud: baseCloud,
		Client:    client,
		lock:      sync.Mutex{},
		dirs:      map[string]time.Time{},
	}
	return
}

func (webdav *WebDAV) GetRepos() (repos []*Repo, size int64, err error) {
	repos, err = webdav.listRepos()
	if nil != err {
		return
	}

	for _, repo := range repos {
		size += repo.Size
	}
	return
}

func (webdav *WebDAV) UploadObject(filePath string, overwrite bool) (length int64, err error) {
	defer func() {
		if err != nil {
			webdav.clearDirs()
		}
	}()
	absFilePath := filepath.Join(webdav.Conf.RepoPath, filePath)
	data, err := os.ReadFile(absFilePath)
	if nil != err {
		return
	}

	length, err = webdav.UploadBytes(filePath, data, overwrite)
	return
}

func (webdav *WebDAV) UploadBytes(filePath string, data []byte, overwrite bool) (length int64, err error) {
	defer func() {
		if err != nil {
			webdav.clearDirs()
		}
	}()
	length = int64(len(data))
	key := path.Join(webdav.Dir, "scribli", "repo", filePath)
	folder := path.Dir(key)
	err = webdav.mkdirAll(folder)
	if nil != err {
		return
	}

	client := *webdav.Client
	if !overwrite {
		// Some DAV servers ignore conditional PUT. Check first under the sync lease.
		info, statErr := client.Stat(key)
		if statErr == nil {
			if file, ok := info.(*gowebdav.File); !ok || file == nil || file.IsDir() || file.Size() == 0 {
				return 0, ErrWebDAVInvalidResponse
			}
			return 0, nil
		}
		if !gowebdav.IsErrNotFound(statErr) {
			return 0, webdav.parseErr(statErr)
		}
		client.SetInterceptor(func(method string, req *http.Request) {
			if method == http.MethodPut {
				req.Header.Set("If-None-Match", "*")
			}
		})
	}
	err = client.Write(key, data, 0644)
	if !overwrite && gowebdav.IsErrCode(err, http.StatusPreconditionFailed) {
		return 0, nil
	}
	err = webdav.parseErr(err)
	if nil != err {
		logging.LogErrorf("upload object [%s] failed: %s", key, err)
		return
	}
	if path.Clean(filePath) == "refs/latest" {
		var readBack []byte
		readBack, err = webdav.readMetadata(key)
		if err != nil {
			err = webdav.parseErr(err)
			return
		}
		if len(readBack) == 0 || !bytes.Equal(readBack, data) {
			err = ErrWebDAVInvalidResponse
			return
		}
	}
	//logging.LogInfof("uploaded object [%s]", key)
	return
}

func (webdav *WebDAV) DownloadObject(filePath string) (data []byte, err error) {
	key := path.Join(webdav.Dir, "scribli", "repo", filePath)
	data, err = webdav.Client.Read(key)
	if err == nil && (strings.HasPrefix(path.Clean(filePath), "refs/") || path.Clean(filePath) == "lock-sync") && webDAVHTML(data) {
		return nil, ErrWebDAVInvalidResponse
	}
	err = webdav.parseErr(err)
	if nil != err {
		return
	}

	//logging.LogInfof("downloaded object [%s]", key)
	return
}

func (webdav *WebDAV) RemoveObject(filePath string) (err error) {
	defer webdav.clearDirs()
	key := path.Join(webdav.Dir, "scribli", "repo", filePath)
	err = webdav.Client.Remove(key)
	err = webdav.parseErr(err)
	if nil != err {
		return
	}

	//logging.LogInfof("removed object [%s]", key)
	return
}

func (webdav *WebDAV) GetTags() (tags []*Ref, err error) {
	tags, err = webdav.listRepoRefs("tags")
	if nil != err {
		err = webdav.parseErr(err)
		if errors.Is(err, ErrCloudObjectNotFound) { //
			err = nil
			tags = []*Ref{}
			return
		}
		return
	}
	if 1 > len(tags) {
		tags = []*Ref{}
	}
	return
}

func (webdav *WebDAV) GetIndexes(page int) (ret []*entity.Index, pageCount, totalCount int, err error) {
	ret = []*entity.Index{}
	data, err := webdav.DownloadObject("indexes-v2.json")
	if nil != err {
		err = webdav.parseErr(err)
		if ErrCloudObjectNotFound == err {
			err = nil
		}
		return
	}

	data, err = compressDecoder.DecodeAll(data, nil)
	if nil != err {
		return
	}

	indexesJSON := &Indexes{}
	if err = gulu.JSON.UnmarshalJSON(data, indexesJSON); nil != err {
		return
	}

	totalCount = len(indexesJSON.Indexes)
	pageCount = int(math.Ceil(float64(totalCount) / float64(pageSize)))

	start := (page - 1) * pageSize
	end := page * pageSize
	if end > totalCount {
		end = totalCount
	}

	repoKey := path.Join(webdav.Dir, "scribli", "repo")
	for i := start; i < end; i++ {
		index, getErr := webdav.repoIndex(repoKey, indexesJSON.Indexes[i].ID)
		if nil != getErr {
			logging.LogWarnf("get index [%s] failed: %s", indexesJSON.Indexes[i], getErr)
			continue
		}

		index.Files = nil // Optimize the performance of obtaining cloud snapshots
		ret = append(ret, index)
	}
	return
}

func (webdav *WebDAV) GetRefsFiles() (fileIDs []string, refs []*Ref, err error) {
	refs, err = webdav.listRepoRefs("")
	repoKey := path.Join(webdav.Dir, "scribli", "repo")
	var files []string
	for _, ref := range refs {
		index, getErr := webdav.repoIndex(repoKey, ref.ID)
		if nil != getErr {
			err = getErr
			return
		}
		if nil == index {
			continue
		}

		files = append(files, index.Files...)
	}
	fileIDs = gulu.Str.RemoveDuplicatedElem(files)
	if 1 > len(fileIDs) {
		fileIDs = []string{}
	}
	return
}

func (webdav *WebDAV) GetChunks(checkChunkIDs []string) (chunkIDs []string, err error) {
	repoObjects := path.Join(webdav.Dir, "scribli", "repo", "objects")
	var keys []string
	for _, chunk := range checkChunkIDs {
		if len(chunk) != 40 {
			return nil, ErrWebDAVInvalidResponse
		}
		if _, decodeErr := hex.DecodeString(chunk); decodeErr != nil {
			return nil, ErrWebDAVInvalidResponse
		}
		key := path.Join(repoObjects, chunk[:2], chunk[2:])
		keys = append(keys, key)
	}

	notFound, err := webdav.getNotFound(keys)
	if nil != err {
		return
	}

	var notFoundChunkIDs []string
	for _, key := range notFound {
		chunkID := strings.TrimPrefix(key, repoObjects)
		chunkID = strings.ReplaceAll(chunkID, "/", "")
		notFoundChunkIDs = append(notFoundChunkIDs, chunkID)
	}

	chunkIDs = append(chunkIDs, notFoundChunkIDs...)
	chunkIDs = gulu.Str.RemoveDuplicatedElem(chunkIDs)
	if 1 > len(chunkIDs) {
		chunkIDs = []string{}
	}
	return
}

func (webdav *WebDAV) GetIndex(id string) (index *entity.Index, err error) {
	repoKey := path.Join(webdav.Dir, "scribli", "repo")
	index, err = webdav.repoIndex(repoKey, id)
	if nil != err {
		logging.LogErrorf("get index [%s] failed: %s", id, err)
		return
	}
	if nil == index {
		err = ErrCloudObjectNotFound
		return
	}
	return
}

func (webdav *WebDAV) GetConcurrentReqs() (ret int) {
	ret = webdav.Conf.WebDAV.ConcurrentReqs
	if 1 > ret {
		ret = 1
	}
	if 16 < ret {
		ret = 16
	}
	return
}

func (webdav *WebDAV) ListObjects(pathPrefix string) (ret map[string]*entity.ObjectInfo, err error) {
	prefix, err := listingPrefix(pathPrefix)
	if err != nil {
		return nil, err
	}
	base := path.Join(webdav.Dir, "scribli", "repo", prefix)
	ret = map[string]*entity.ObjectInfo{}
	seen := map[string]bool{}
	count := 0
	var walk func(string, int) error
	walk = func(relative string, depth int) error {
		folder := strings.TrimRight(path.Join(base, relative), "/") + "/"
		infos, readErr := webdav.Client.ReadDir(folder)
		if readErr != nil {
			readErr = webdav.parseErr(readErr)
			if depth == 0 && errors.Is(readErr, ErrCloudObjectNotFound) {
				return nil
			}
			return readErr
		}
		for _, entry := range infos {
			count++
			if count > 1000000 {
				return errors.New("WebDAV listing exceeds entry limit")
			}
			file, infoErr := webDAVFileInfo(entry)
			if infoErr != nil {
				return infoErr
			}
			name := file.Name()
			if !validListComponent(name) {
				return errors.New("invalid WebDAV listing entry")
			}
			key := path.Join(relative, name)
			canonical := strings.ToLower(key)
			if seen[canonical] {
				return errors.New("ambiguous WebDAV listing entry")
			}
			seen[canonical] = true
			if file.IsDir() {
				if depth >= 64 {
					return errors.New("WebDAV listing exceeds depth limit")
				}
				if walkErr := walk(key, depth+1); walkErr != nil {
					return walkErr
				}
			} else {
				ret[key] = &entity.ObjectInfo{Path: key, Size: file.Size()}
			}
		}
		return nil
	}
	if err = walk("", 0); err != nil {
		return nil, err
	}
	return
}

func (webdav *WebDAV) listRepoRefs(refPrefix string) (ret []*Ref, err error) {
	keyPath := path.Join(webdav.Dir, "scribli", "repo", "refs", refPrefix)
	infos, err := webdav.Client.ReadDir(keyPath)
	if nil != err {
		err = webdav.parseErr(err)
		return
	}

	for _, info := range infos {
		file, infoErr := webDAVFileInfo(info)
		if infoErr != nil {
			return nil, infoErr
		}
		if file.IsDir() {
			continue
		}

		data, ReadErr := webdav.readMetadata(path.Join(keyPath, file.Name()))
		if nil != ReadErr {
			err = webdav.parseErr(ReadErr)
			return
		}
		id := strings.TrimSpace(string(data))
		if len(id) != 40 {
			return nil, ErrWebDAVInvalidResponse
		}
		if _, decodeErr := hex.DecodeString(id); decodeErr != nil {
			return nil, ErrWebDAVInvalidResponse
		}
		ref := &Ref{
			Name:    file.Name(),
			ID:      strings.ToLower(id),
			Updated: file.ModTime().Local().Format("2006-01-02 15:04:05"),
		}
		ret = append(ret, ref)
	}
	return
}

func (webdav *WebDAV) listRepos() (ret []*Repo, err error) {
	infos, err := webdav.Client.ReadDir("/")
	if nil != err {
		err = webdav.parseErr(err)
		if ErrCloudObjectNotFound == err {
			err = nil
		}
		return
	}

	for _, repoInfo := range infos {
		file, infoErr := webDAVFileInfo(repoInfo)
		if infoErr != nil {
			return nil, infoErr
		}
		if !file.IsDir() {
			continue
		}

		ret = append(ret, &Repo{
			Name:    file.Name(),
			Size:    0,
			Updated: file.ModTime().Local().Format("2006-01-02 15:04:05"),
		})
	}
	sort.Slice(ret, func(i, j int) bool { return ret[i].Name < ret[j].Name })
	return
}

func (webdav *WebDAV) repoLatest(repoDir string) (id string, err error) {
	latestPath := path.Join(repoDir, "refs", "latest")
	info, err := webdav.Client.Stat(latestPath)
	if nil != err {
		err = webdav.parseErr(err)
		return
	}
	file, err := webDAVFileInfo(info)
	if err != nil || file.IsDir() {
		return "", ErrWebDAVInvalidResponse
	}

	data, err := webdav.readMetadata(latestPath)
	if nil != err {
		return
	}
	id = string(data)
	return
}

func (webdav *WebDAV) getNotFound(keys []string) (ret []string, err error) {
	if 1 > len(keys) {
		return
	}
	for _, key := range keys {
		info, statErr := webdav.Client.Stat(key)
		statErr = webdav.parseErr(statErr)
		if errors.Is(statErr, ErrCloudObjectNotFound) {
			ret = append(ret, key)
			continue
		}
		if statErr != nil {
			return nil, statErr
		}
		file, infoErr := webDAVFileInfo(info)
		if infoErr != nil || file.IsDir() {
			return nil, ErrWebDAVInvalidResponse
		}
	}
	return
}

func (webdav *WebDAV) repoIndex(repoDir, id string) (ret *entity.Index, err error) {
	indexPath := path.Join(repoDir, "indexes", id)
	info, err := webdav.Client.Stat(indexPath)
	if nil != err {
		err = webdav.parseErr(err)
		return
	}
	file, err := webDAVFileInfo(info)
	if err != nil {
		return nil, err
	}
	if file.IsDir() || file.Size() < 1 {
		return nil, ErrWebDAVInvalidResponse
	}

	data, err := webdav.Client.Read(indexPath)
	if nil != err {
		return
	}
	data, err = compressDecoder.DecodeAll(data, nil)
	if nil != err {
		return
	}
	ret = &entity.Index{}
	err = gulu.JSON.UnmarshalJSON(data, ret)
	return
}

func (webdav *WebDAV) parseErr(err error) error {
	if nil == err {
		return nil
	}

	switch err.(type) {
	case *fs.PathError:
		if e := errors.Unwrap(err); nil != e {
			switch e.(type) {
			case gowebdav.StatusError:
				statusErr := e.(gowebdav.StatusError)
				if 404 == statusErr.Status {
					return ErrCloudObjectNotFound
				} else if 503 == statusErr.Status || 502 == statusErr.Status || 500 == statusErr.Status {
					return ErrCloudServiceUnavailable
				} else if 200 == statusErr.Status {
					return ErrWebDAVInvalidResponse
				}
			}
		}
	}
	msg := strings.ToLower(err.Error())
	if strings.Contains(msg, "404") || strings.Contains(msg, "no such file") {
		err = ErrCloudObjectNotFound
	}
	return err
}

func (webdav *WebDAV) mkdirAll(folder string) (err error) {
	webdav.lock.Lock()
	defer webdav.lock.Unlock()
	defer func() {
		if err != nil {
			clear(webdav.dirs)
		}
	}()
	if time.Now().Before(webdav.dirs[path.Clean(folder)]) {
		return nil
	}
	info, err := webdav.Client.Stat(strings.TrimRight(folder, "/") + "/")
	if err == nil {
		if err = webDAVDirectoryError(info, folder); err != nil {
			return err
		}
		webdav.dirs[path.Clean(folder)] = time.Now().Add(time.Minute)
		return nil
	}
	err = webdav.parseErr(err)
	if !errors.Is(err, ErrCloudObjectNotFound) {
		return err
	}
	paths := strings.Split(folder, "/")
	sub := "/"
	for _, e := range paths {
		if e == "" {
			continue
		}
		sub += e + "/"

		if time.Now().Before(webdav.dirs[path.Clean(sub)]) {
			continue
		}
		err = webdav.Client.Mkdir(sub, 0755)
		err = webdav.parseErr(err)
		if nil != err {
			return err
		}
		info, err = webdav.Client.Stat(sub)
		if err != nil {
			err = webdav.parseErr(err)
			if errors.Is(err, ErrCloudObjectNotFound) {
				return fmt.Errorf("WebDAV collection not created: %w", ErrWebDAVInvalidResponse)
			}
			return err
		}
		if err = webDAVDirectoryError(info, sub); err != nil {
			return err
		}
		webdav.dirs[path.Clean(sub)] = time.Now().Add(time.Minute)
	}
	return nil
}

func webDAVDirectoryError(info os.FileInfo, folder string) error {
	file, err := webDAVFileInfo(info)
	if err != nil {
		return err
	}
	if !file.IsDir() {
		return &fs.PathError{Op: "Mkdir", Path: folder, Err: fs.ErrExist}
	}
	return nil
}

func webDAVFileInfo(info os.FileInfo) (*gowebdav.File, error) {
	switch file := info.(type) {
	case *gowebdav.File:
		if file != nil {
			return file, nil
		}
	case gowebdav.File:
		return &file, nil
	}
	return nil, ErrWebDAVInvalidResponse
}

func (webdav *WebDAV) clearDirs() {
	webdav.lock.Lock()
	defer webdav.lock.Unlock()
	clear(webdav.dirs)
}

func (webdav *WebDAV) readMetadata(key string) ([]byte, error) {
	data, err := webdav.Client.Read(key)
	if err == nil && webDAVHTML(data) {
		return nil, ErrWebDAVInvalidResponse
	}
	return data, err
}

func webDAVHTML(data []byte) bool {
	data = bytes.TrimSpace(data)
	data = bytes.TrimSpace(bytes.TrimPrefix(data, []byte{0xef, 0xbb, 0xbf}))
	return len(data) > 0 && data[0] == '<'
}
