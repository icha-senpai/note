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
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/icha-senpai/note/third_party/forks/dejavu/cloud"
	"github.com/icha-senpai/note/third_party/forks/dejavu/entity"
	"github.com/icha-senpai/note/third_party/forks/eventbus"
	"github.com/icha-senpai/note/third_party/forks/filelock"
	"github.com/icha-senpai/note/third_party/forks/go-humanize"
	"github.com/icha-senpai/note/third_party/forks/gulu"
	"github.com/icha-senpai/note/third_party/forks/logging"
	"github.com/vmihailenco/msgpack/v5"
)

var ErrNotFoundIndex = errors.New("not found index")

func (repo *Repo) Latest() (ret *entity.Index, err error) {
	latest := filepath.Join(repo.Path, "refs", "latest")
	if _, statErr := os.Stat(latest); statErr != nil {
		if errors.Is(statErr, os.ErrNotExist) {
			return repo.recoverLatest()
		}
		return nil, statErr
	}

	data, err := os.ReadFile(latest)
	if nil != err {
		logging.LogErrorf("read latest index [%s] failed: %s", latest, err)
		return
	}
	hash := strings.TrimSpace(string(data))
	if !validObjectID(hash) {
		return nil, errors.New("invalid latest index ID")
	}
	hash = strings.ToLower(hash)
	ret, err = repo.store.GetIndex(hash)
	if errors.Is(err, os.ErrNotExist) {
		if repo.cloud == nil {
			return nil, fmt.Errorf("%w: missing latest index %s", ErrRepoFatal, hash)
		}
		_, ret, err = repo.downloadCloudIndex(hash, map[string]interface{}{eventbus.CtxPushMsg: eventbus.CtxPushMsgToNone})
		if errors.Is(err, cloud.ErrCloudObjectNotFound) {
			return nil, fmt.Errorf("%w: missing latest index %s", ErrRepoFatal, hash)
		}
		if err == nil {
			if ret == nil || !strings.EqualFold(ret.ID, hash) {
				return nil, fmt.Errorf("%w: recovered index ID mismatch", ErrRepoFatal)
			}
			err = repo.store.PutIndex(ret)
		}
	}
	if nil != err {
		logging.LogErrorf("get latest index [%s] failed: %s", hash, err)
		return
	}
	//logging.LogInfof("got local latest [%s]", ret.String())
	return
}

type FullIndex struct {
	ID    string         `json:"id"`
	Files []*entity.File `json:"files"`
	Spec  int            `json:"spec"`
}

func (repo *Repo) UpdateLatest(index *entity.Index) (err error) {
	start := time.Now()

	if index == nil || !validObjectID(index.ID) {
		return errors.New("invalid latest index ID")
	}
	files, err := repo.GetFiles(index)
	if err != nil {
		return err
	}
	if err = repo.store.PutIndex(index); err != nil {
		return err
	}
	refs := filepath.Join(repo.Path, "refs")
	err = os.MkdirAll(refs, 0755)
	if nil != err {
		return
	}
	fullLatestPath := filepath.Join(repo.Path, "full-latest.json")
	fullIndex := &FullIndex{ID: index.ID, Files: files, Spec: 0}
	data, err := msgpack.Marshal(fullIndex)
	if nil != err {
		return
	}
	err = gulu.File.WriteFileSafer(fullLatestPath, data, 0644)
	if nil != err {
		return
	}
	err = gulu.File.WriteFileSafer(filepath.Join(refs, "latest"), []byte(index.ID), 0644)
	if nil != err {
		return
	}

	logging.LogInfof("updated local latest to [%s], full latest [size=%s], cost [%s]", index.String(), humanize.Bytes(uint64(len(data))), time.Since(start))
	return
}

func (repo *Repo) getFullLatest(latest *entity.Index) (ret *FullIndex) {
	start := time.Now()

	fullLatestPath := filepath.Join(repo.Path, "full-latest.json")
	if !gulu.File.IsExist(fullLatestPath) {
		return
	}

	data, err := os.ReadFile(fullLatestPath)
	if nil != err {
		logging.LogErrorf("read full latest failed: %s", err)
		return
	}

	ret = &FullIndex{}
	if err = msgpack.Unmarshal(data, ret); nil != err {
		logging.LogErrorf("unmarshal full latest [%s] failed: %s", fullLatestPath, err)
		ret = nil
		return
	}

	if ret.ID != latest.ID {
		logging.LogErrorf("full latest ID [%s] not match latest ID [%s]", ret.ID, latest.ID)
		ret = nil
		return
	}
	if len(ret.Files) != len(latest.Files) {
		return nil
	}
	ids := make(map[string]int, len(latest.Files))
	for _, id := range latest.Files {
		if !validObjectID(id) {
			return nil
		}
		ids[strings.ToLower(id)]++
	}
	for _, file := range ret.Files {
		if file == nil || !validObjectID(file.ID) || ids[strings.ToLower(file.ID)] == 0 {
			return nil
		}
		ids[strings.ToLower(file.ID)]--
	}

	logging.LogInfof("got local full latest [files=%d, size=%s], cost [%s]", len(ret.Files), humanize.Bytes(uint64(len(data))), time.Since(start))
	return
}

func (repo *Repo) GetTag(tag string) (id string, err error) {
	if !gulu.File.IsValidFilename(tag) {
		return "", errors.New("invalid tag name")
	}
	tag = filepath.Join(repo.Path, "refs", "tags", tag)
	if !filelock.IsExist(tag) {
		return "", errors.New("tag not found")
	}
	data, err := filelock.ReadFile(tag)
	if nil != err {
		return
	}
	id = strings.TrimSpace(string(data))
	if !validObjectID(id) {
		return "", errors.New("invalid tag index ID")
	}
	id = strings.ToLower(id)
	return
}

func (repo *Repo) AddTag(id, tag string) (err error) {
	lock.Lock()
	defer lock.Unlock()
	return repo.addTag(id, tag)
}

func (repo *Repo) addTag(id, tag string) (err error) {
	if !gulu.File.IsValidFilename(tag) {
		return errors.New("invalid tag name")
	}
	if !validObjectID(id) {
		return errors.New("invalid tag index ID")
	}
	id = strings.ToLower(id)

	_, err = repo.store.GetIndex(id)
	if nil != err {
		return
	}

	tags := filepath.Join(repo.Path, "refs", "tags")
	if err = os.MkdirAll(tags, 0755); nil != err {
		return
	}
	tag = filepath.Join(tags, tag)
	err = gulu.File.WriteFileSafer(tag, []byte(id), 0644)
	return
}

func (repo *Repo) recoverLatest() (*entity.Index, error) {
	entries, err := os.ReadDir(filepath.Join(repo.Path, "indexes"))
	if errors.Is(err, os.ErrNotExist) {
		return nil, repo.noIndexError()
	}
	if err != nil {
		return nil, err
	}
	var latest *entity.Index
	ambiguous := false
	for _, entry := range entries {
		if entry.IsDir() || !validObjectID(entry.Name()) {
			continue
		}
		index, getErr := repo.store.GetIndex(entry.Name())
		if getErr != nil {
			return nil, getErr
		}
		if latest == nil || index.Created > latest.Created {
			latest = index
			ambiguous = false
		} else if index.Created == latest.Created && index.ID != latest.ID {
			ambiguous = true
		}
	}
	if latest == nil {
		return nil, repo.noIndexError()
	}
	if ambiguous {
		return nil, errors.New("cannot determine latest snapshot from equally timed indexes")
	}
	if err = repo.UpdateLatest(latest); err != nil {
		return nil, err
	}
	return latest, nil
}

func (repo *Repo) noIndexError() error {
	for _, name := range []string{"refs", "objects"} {
		entries, err := os.ReadDir(filepath.Join(repo.Path, name))
		if errors.Is(err, os.ErrNotExist) {
			continue
		}
		if err != nil {
			return err
		}
		if len(entries) != 0 {
			return fmt.Errorf("%w: repository has data but no indexes", ErrRepoFatal)
		}
	}
	if _, err := os.Stat(filepath.Join(repo.Path, "full-latest.json")); err == nil {
		return fmt.Errorf("%w: repository has data but no indexes", ErrRepoFatal)
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	return ErrNotFoundIndex
}

func (repo *Repo) RemoveTag(tag string) (err error) {
	normalized := strings.TrimRight(tag, " .")
	if normalized == "" || strings.ContainsAny(tag, "/\\:\x00") || filepath.IsAbs(tag) || filepath.VolumeName(tag) != "" {
		return errors.New("invalid tag name")
	}
	lock.Lock()
	defer lock.Unlock()
	tag = filepath.Join(repo.Path, "refs", "tags", tag)
	if !gulu.File.IsExist(tag) {
		return
	}

	err = os.Remove(tag)
	return
}
