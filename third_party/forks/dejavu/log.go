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
	"errors"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/icha-senpai/note/third_party/forks/dejavu/entity"
	"github.com/icha-senpai/note/third_party/forks/go-humanize"
	"github.com/icha-senpai/note/third_party/forks/gulu"
)

type Log struct {
	ID          string         `json:"id"`
	Memo        string         `json:"memo"`
	Created     int64          `json:"created"`
	HCreated    string         `json:"hCreated"`
	Files       []*entity.File `json:"files"`
	Count       int            `json:"count"`
	Size        int64          `json:"size"`
	HSize       string         `json:"hSize"`
	SystemID    string         `json:"systemID"`
	SystemName  string         `json:"systemName"`
	SystemOS    string         `json:"systemOS"`
	Tag         string         `json:"tag"`
	HTagUpdated string         `json:"hTagUpdated"`
}

func (log *Log) String() string {
	data, err := gulu.JSON.MarshalJSON(log)
	if nil != err {
		return "print log [" + log.ID + "] failed"
	}
	return string(data)
}

func (repo *Repo) GetCloudRepoLogs(page int) (ret []*Log, pageCount, totalCount int, err error) {
	cloudIndexes, pageCount, totalCount, err := repo.cloud.GetIndexes(page)
	if nil != err {
		return
	}

	for _, index := range cloudIndexes {
		var log *Log
		log, err = repo.getLog(index, true)
		if nil != err {
			return
		}
		ret = append(ret, log)
	}
	return
}

func (repo *Repo) GetCloudRepoTagLogs(context map[string]interface{}) (ret []*Log, err error) {
	cloudTags, err := repo.cloud.GetTags()
	if nil != err {
		return
	}
	for _, tag := range cloudTags {
		index, _ := repo.store.GetIndex(tag.ID)
		if nil == index {
			_, index, err = repo.downloadCloudIndex(tag.ID, context)
			if nil != err {
				return
			}
		}

		var log *Log
		log, err = repo.getLog(index, false)
		if nil != err {
			return
		}
		log.Tag = tag.Name
		log.HTagUpdated = tag.Updated
		ret = append(ret, log)
	}
	sort.Slice(ret, func(i, j int) bool { return ret[i].Created > ret[j].Created })
	return
}

func (repo *Repo) GetTagLogs(filters ...IndexFilter) (ret []*Log, err error) {
	lock.Lock()
	defer lock.Unlock()
	tags := filepath.Join(repo.Path, "refs", "tags")
	if !gulu.File.IsExist(tags) {
		return
	}

	entries, err := os.ReadDir(tags)
	if nil != err {
		return
	}
	for _, entry := range entries {
		if entry.IsDir() {
			continue
		}
		var data []byte
		name := entry.Name()
		data, err = os.ReadFile(filepath.Join(tags, name))
		if nil != err {
			return
		}
		info, statErr := os.Stat(filepath.Join(tags, name))
		if statErr != nil {
			return nil, statErr
		}
		updated := info.ModTime().Format("2006-01-02 15:04:05")
		id := strings.TrimSpace(string(data))
		if !validObjectID(id) {
			return nil, errors.New("invalid tag index ID")
		}
		id = strings.ToLower(id)
		var index *entity.Index
		index, err = repo.store.GetIndex(id)
		if nil != err {
			return
		}
		if !matchesIndexFilters(index, filters) {
			continue
		}

		var log *Log
		log, err = repo.getLog(index, true)
		if nil != err {
			return
		}
		log.Tag = name
		log.HTagUpdated = updated
		ret = append(ret, log)
	}
	sort.Slice(ret, func(i, j int) bool { return ret[i].Created > ret[j].Created })
	return
}

func (repo *Repo) GetIndexLogs(page, pageSize int, filters ...IndexFilter) (ret []*Log, pageCount, totalCount int, err error) {
	indexes, totalCount, pageCount, err := repo.GetIndexes(page, pageSize, filters...)
	if nil != err {
		return
	}

	for _, index := range indexes {
		var log *Log
		log, err = repo.getLog(index, true)
		if nil != err {
			return
		}
		ret = append(ret, log)
	}
	return
}

func (repo *Repo) getLog(index *entity.Index, fetchFiles bool) (ret *Log, err error) {
	var files []*entity.File
	if fetchFiles {
		files, err = repo.getFiles(index.Files)
		if err != nil {
			return
		}
	}
	ret = &Log{
		ID:         index.ID,
		Memo:       index.Memo,
		Created:    index.Created,
		HCreated:   time.UnixMilli(index.Created).Format("2006-01-02 15:04:05"),
		Files:      files,
		Count:      index.Count,
		Size:       index.Size,
		HSize:      humanize.BytesCustomCeil(uint64(index.Size), 2),
		SystemID:   index.SystemID,
		SystemName: index.SystemName,
		SystemOS:   index.SystemOS,
	}
	return
}
