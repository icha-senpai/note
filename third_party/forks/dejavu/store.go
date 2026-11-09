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
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"time"

	"github.com/dgraph-io/ristretto"
	"github.com/icha-senpai/note/third_party/forks/dejavu/entity"
	"github.com/icha-senpai/note/third_party/forks/dejavu/util"
	"github.com/icha-senpai/note/third_party/forks/encryption"
	"github.com/icha-senpai/note/third_party/forks/gulu"
	"github.com/icha-senpai/note/third_party/forks/logging"
	"github.com/klauspost/compress/zstd"
)

var ErrNotFoundObject = errors.New("not found object")

type Store struct {
	Path   string
	AesKey []byte

	compressEncoder *zstd.Encoder
	compressDecoder *zstd.Decoder
}

func NewStore(path string, aesKey []byte) (ret *Store, err error) {
	ret = &Store{Path: path, AesKey: aesKey}

	ret.compressEncoder, err = zstd.NewWriter(nil,
		zstd.WithEncoderLevel(zstd.SpeedDefault),
		zstd.WithEncoderCRC(false),
		zstd.WithWindowSize(512*1024))
	if nil != err {
		return
	}
	ret.compressDecoder, err = zstd.NewReader(nil,
		zstd.WithDecoderMaxMemory(16*1024*1024*1024))
	return
}

func isCancelled(ctx context.Context) bool {
	select {
	case <-ctx.Done():
		return true
	default:
		return false
	}
}

func (store *Store) Purge(ctx context.Context, retentionIndexIDs ...string) (ret *entity.PurgeStat, err error) {
	logging.LogInfof("purging data repo [%s], retention indexes [%d]", store.Path, len(retentionIndexIDs))

	objectsDir := filepath.Join(store.Path, "objects")
	if !gulu.File.IsDir(objectsDir) {
		logging.LogWarnf("objects dir [%s] is not a dir", objectsDir)
		return
	}

	entries, err := os.ReadDir(objectsDir)
	if nil != err {
		logging.LogErrorf("read objects dir [%s] failed: %s", objectsDir, err)
		return
	}

	objIDs := map[string]bool{}
	for _, entry := range entries {
		if !entry.IsDir() {
			continue
		}

		dirName := entry.Name()
		dir := filepath.Join(objectsDir, dirName)
		objs, readErr := os.ReadDir(dir)
		if nil != readErr {
			err = readErr
			logging.LogErrorf("read objects dir [%s] failed: %s", dir, err)
			return
		}

		for _, obj := range objs {
			id := dirName + obj.Name()
			objIDs[id] = true
		}
	}

	if isCancelled(ctx) {
		logging.LogWarnf("purging data repo [%s] cancelled after collecting objects", store.Path)
		return
	}

	indexIDs := map[string]bool{}
	indexesDir := filepath.Join(store.Path, "indexes")
	if gulu.File.IsDir(indexesDir) {
		entries, err = os.ReadDir(indexesDir)
		if nil != err {
			logging.LogErrorf("read indexes dir [%s] failed: %s", indexesDir, err)
			return
		}

		for _, entry := range entries {
			id := entry.Name()
			if !validObjectID(id) {
				continue
			}

			indexIDs[strings.ToLower(id)] = true
		}
	}

	if isCancelled(ctx) {
		logging.LogWarnf("purging data repo [%s] cancelled after collecting indexes", store.Path)
		return
	}

	refIndexIDs, err := store.readRefs()
	if nil != err {
		logging.LogErrorf("read refs failed: %s", err)
		return
	}
	for _, retentionIndexID := range retentionIndexIDs {
		retentionIndexID = strings.TrimSpace(retentionIndexID)
		if !validObjectID(retentionIndexID) {
			return nil, errors.New("invalid retention index ID")
		}
		refIndexIDs[strings.ToLower(retentionIndexID)] = true
	}
	unreferencedIndexIDs := map[string]bool{}
	for indexID := range indexIDs {
		if !refIndexIDs[indexID] {
			unreferencedIndexIDs[indexID] = true
		}
	}

	referencedObjIDs := map[string]bool{}
	for refID := range refIndexIDs {
		if isCancelled(ctx) {
			logging.LogWarnf("purging data repo [%s] cancelled while collecting referenced objects", store.Path)
			return
		}

		index, getErr := store.GetIndex(refID)
		if nil != getErr {
			return nil, getErr
		}

		for _, fileID := range index.Files {
			if !validObjectID(fileID) {
				return nil, errors.New("invalid referenced file ID")
			}
			referencedObjIDs[strings.ToLower(fileID)] = true
			file, getFileErr := store.readFileFromDisk(fileID)
			if nil != getFileErr {
				return nil, getFileErr
			}
			if file.Size < 0 || len(file.Chunks) == 0 ||
				!strings.EqualFold(entity.NewFile(file.Path, file.Size, file.Updated).ID, file.ID) {
				return nil, errors.New("invalid referenced file metadata")
			}

			for _, chunkID := range file.Chunks {
				if !validObjectID(chunkID) {
					return nil, errors.New("invalid referenced chunk ID")
				}
				referencedObjIDs[strings.ToLower(chunkID)] = true
			}
		}
	}

	unreferencedObjIDs := map[string]bool{}
	for objID := range objIDs {
		if !referencedObjIDs[objID] {
			unreferencedObjIDs[objID] = true
		}
	}

	ret = &entity.PurgeStat{}
	ret.Indexes = len(unreferencedIndexIDs)

	if isCancelled(ctx) {
		logging.LogWarnf("purging data repo [%s] cancelled after collecting unreferenced objects", store.Path)
		return
	}

	for unreferencedIndexID := range unreferencedIndexIDs {
		indexPath := filepath.Join(store.Path, "indexes", unreferencedIndexID)
		if err = os.RemoveAll(indexPath); nil != err {
			logging.LogErrorf("remove unreferenced index [%s] failed: %s", unreferencedIndexID, err)
			return
		}
	}

	// Clear check index when purging data repo
	checkIndexesDir := filepath.Join(store.Path, "check", "indexes")
	if gulu.File.IsDir(checkIndexesDir) {
		entries, err = os.ReadDir(checkIndexesDir)
		if nil != err {
			logging.LogErrorf("read check indexes dir [%s] failed: %s", checkIndexesDir, err)
		} else {
			for _, entry := range entries {
				if isCancelled(ctx) {
					logging.LogWarnf("purging data repo [%s] cancelled while cleaning check indexes", store.Path)
					return
				}

				id := entry.Name()
				if !validObjectID(id) {
					continue
				}

				data, readErr := os.ReadFile(filepath.Join(checkIndexesDir, id))
				if nil != readErr {
					logging.LogErrorf("read check index [%s] failed: %s", id, readErr)
					continue
				}

				if data, readErr = store.compressDecoder.DecodeAll(data, nil); nil != readErr {
					logging.LogErrorf("decode check index [%s] failed: %s", id, readErr)
					continue
				}

				checkIndex := &entity.CheckIndex{}
				if readErr = gulu.JSON.UnmarshalJSON(data, checkIndex); nil != readErr {
					logging.LogErrorf("unmarshal check index [%s] failed: %s", id, readErr)
					continue
				}
				if !validObjectID(checkIndex.ID) || !strings.EqualFold(checkIndex.ID, id) || !validObjectID(checkIndex.IndexID) {
					logging.LogWarnf("invalid check index [%s]", id)
					continue
				}

				if !unreferencedIndexIDs[checkIndex.IndexID] {
					continue
				}

				if _, statErr := os.Stat(filepath.Join(store.Path, "indexes", checkIndex.IndexID)); os.IsNotExist(statErr) {
					if removeErr := os.RemoveAll(filepath.Join(store.Path, "check", "indexes", checkIndex.ID)); nil != removeErr {
						logging.LogErrorf("remove check index [%s] failed: %s", checkIndex.ID, removeErr)
					}
				}
			}
		}
	}

	for unreferencedObjID := range unreferencedObjIDs {
		if isCancelled(ctx) {
			logging.LogWarnf("purging data repo [%s] cancelled while removing unreferenced objects", store.Path)
			return
		}

		stat, statErr := store.Stat(unreferencedObjID)
		if nil != statErr {
			logging.LogErrorf("stat [%s] failed: %s", unreferencedObjID, statErr)
			continue
		}

		ret.Size += stat.Size()
		ret.Objects++

		if err = store.Remove(unreferencedObjID); nil != err {
			logging.LogErrorf("remove unreferenced object [%s] failed: %s", unreferencedObjID, err)
			return
		}
	}

	fileCache.Clear()
	indexCache.Clear()

	logging.LogInfof("purged data repo [%s], [%d] indexes, [%d] objects, [%d] bytes", store.Path, ret.Indexes, ret.Objects, ret.Size)
	return
}

func (store *Store) readRefs() (ret map[string]bool, err error) {
	ret = map[string]bool{}
	refsDir := filepath.Join(store.Path, "refs")
	if !gulu.File.IsDir(refsDir) {
		return
	}

	err = filepath.Walk(refsDir, func(path string, info os.FileInfo, err error) error {
		if nil != err {
			return err
		}

		if info.IsDir() {
			return nil
		}

		if info.Size() > 1024*1024 {
			return fmt.Errorf("invalid ref file %s", path)
		}

		data, err := os.ReadFile(path)
		if nil != err {
			return err
		}

		content := strings.TrimSpace(string(data))
		if !validObjectID(content) {
			return fmt.Errorf("invalid ref file %s", path)
		}

		ret[strings.ToLower(content)] = true
		return nil
	})
	return
}

func (store *Store) PutIndex(index *entity.Index) (err error) {
	if index == nil || !validObjectID(index.ID) {
		return errors.New("invalid id")
	}
	dir, file := store.IndexAbsPath(index.ID)
	if err = os.MkdirAll(dir, 0755); nil != err {
		return errors.New("put index failed: " + err.Error())
	}

	data, err := gulu.JSON.MarshalJSON(index)
	if nil != err {
		return errors.New("put index failed: " + err.Error())
	}

	data = store.compressEncoder.EncodeAll(data, nil)

	err = gulu.File.WriteFileSafer(file, data, 0644)
	if nil != err {
		return errors.New("put index failed: " + err.Error())
	}

	created := time.UnixMilli(index.Created)
	if err = os.Chtimes(file, created, created); nil != err {
		logging.LogWarnf("change index [%s] time failed: %s", index.ID, err.Error())
	}

	indexCache.Set(store.cacheKey(index.ID), index, int64(len(data)))
	return
}

func (store *Store) GetIndex(id string) (ret *entity.Index, err error) {
	if !validObjectID(id) {
		return nil, errors.New("invalid index ID")
	}
	id = strings.ToLower(id)
	_, file := store.IndexAbsPath(id)
	var data []byte
	data, err = os.ReadFile(file)
	if nil != err {
		if errors.Is(err, os.ErrNotExist) {
			cached, _ := indexCache.Get(store.cacheKey(id))
			if index, ok := cached.(*entity.Index); ok && index != nil && strings.EqualFold(index.ID, id) {
				if err = store.PutIndex(index); err == nil {
					return index, nil
				}
			}
		}
		return
	}

	data, err = store.compressDecoder.DecodeAll(data, nil)
	if nil == err {
		ret = &entity.Index{}
		err = gulu.JSON.UnmarshalJSON(data, ret)
	}
	if nil != err {
		return
	}
	if ret == nil || !strings.EqualFold(ret.ID, id) {
		return nil, errors.New("snapshot index ID mismatch")
	}
	indexCache.Set(store.cacheKey(id), ret, int64(len(data)))
	return
}

func (store *Store) PutFile(file *entity.File) (err error) {
	if file == nil || !validObjectID(file.ID) {
		return errors.New("invalid id")
	}
	_, f := store.AbsPath(file.ID)
	if existing, readErr := store.readFileFromDisk(file.ID); readErr == nil {
		if existing.Path != file.Path || existing.Size != file.Size || !reflect.DeepEqual(existing.Chunks, file.Chunks) {
			return errors.New("snapshot file ID collision")
		}
		return nil
	} else if !errors.Is(readErr, os.ErrNotExist) {
		return readErr
	}
	if err = store.putFileExclusive(file, f); !errors.Is(err, os.ErrExist) {
		return err
	}
	existing, err := store.readFileFromDisk(file.ID)
	if err != nil {
		return err
	}
	if existing.Path != file.Path || existing.Size != file.Size || !reflect.DeepEqual(existing.Chunks, file.Chunks) {
		return errors.New("snapshot file ID collision")
	}
	return nil
}

type cachedFileMetadata struct {
	file     *entity.File
	size     int64
	modified int64
}

func cloneFile(file *entity.File) *entity.File {
	ret := *file
	ret.Chunks = append([]string(nil), file.Chunks...)
	return &ret
}

var readFileMetadata = os.ReadFile
var readChunkObject = os.ReadFile

func (store *Store) GetFile(id string) (*entity.File, error) {
	if !validObjectID(id) {
		return nil, errors.New("invalid file ID")
	}
	id = strings.ToLower(id)
	_, name := store.AbsPath(id)
	before, err := os.Stat(name)
	if err != nil {
		return nil, err
	}
	key := store.fileCacheKey(id)
	if cached, ok := fileCache.Get(key); ok {
		entry, ok := cached.(*cachedFileMetadata)
		if ok && entry.size == before.Size() && entry.modified == before.ModTime().UnixNano() {
			return cloneFile(entry.file), nil
		}
	}
	file, err := store.readFileFromDisk(id)
	if err != nil {
		return nil, err
	}
	after, err := os.Stat(name)
	if err != nil {
		return nil, err
	}
	if before.Size() == after.Size() && before.ModTime().UnixNano() == after.ModTime().UnixNano() {
		fileCache.Set(key, &cachedFileMetadata{file: cloneFile(file), size: after.Size(), modified: after.ModTime().UnixNano()}, int64(256+len(file.Chunks)*40))
	}
	return cloneFile(file), nil
}

func (store *Store) readFileFromDisk(id string) (ret *entity.File, err error) {
	if !validObjectID(id) {
		return nil, errors.New("invalid file ID")
	}
	id = strings.ToLower(id)

	_, file := store.AbsPath(id)
	data, err := readFileMetadata(file)
	if nil != err {
		return
	}
	if data, err = store.decodeData(data); nil != err {
		return
	}
	ret = &entity.File{}
	err = gulu.JSON.UnmarshalJSON(data, ret)
	if nil != err {
		ret = nil
		return
	}

	if !strings.EqualFold(ret.ID, id) {
		return nil, errors.New("snapshot file ID mismatch")
	}
	return
}

func (store *Store) putFileExclusive(file *entity.File, name string) (err error) {
	if err = os.MkdirAll(filepath.Dir(name), 0755); err != nil {
		return err
	}
	data, err := gulu.JSON.MarshalJSON(file)
	if err != nil {
		return err
	}
	data, err = store.encodeData(data)
	if err != nil {
		return err
	}
	f, err := os.OpenFile(name, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0644)
	if err != nil {
		return err
	}
	defer func() {
		_ = f.Close()
		if err != nil {
			_ = os.Remove(name)
		}
	}()
	if _, err = f.Write(data); err != nil {
		return err
	}
	if err = f.Sync(); err != nil {
		return err
	}
	if err = f.Close(); err != nil {
		return err
	}
	fileCache.Del(store.fileCacheKey(file.ID))
	return nil
}

func (store *Store) PutChunk(chunk *entity.Chunk) (err error) {
	if chunk == nil || !validObjectID(chunk.ID) || !strings.EqualFold(util.Hash(chunk.Data), chunk.ID) {
		return errors.New("invalid id")
	}
	dir, file := store.AbsPath(chunk.ID)
	if _, statErr := os.Stat(file); statErr == nil {
		existing, getErr := store.GetChunk(chunk.ID)
		if getErr != nil || !strings.EqualFold(util.Hash(existing.Data), chunk.ID) {
			if getErr != nil {
				return getErr
			}
			return errors.New("snapshot chunk hash mismatch")
		}
		return nil
	} else if !errors.Is(statErr, os.ErrNotExist) {
		return statErr
	}

	if err = os.MkdirAll(dir, 0755); nil != err {
		return errors.New("put chunk failed: " + err.Error())
	}

	data := chunk.Data
	if data, err = store.encodeData(data); nil != err {
		return
	}

	err = gulu.File.WriteFileSafer(file, data, 0644)
	if nil != err {
		return errors.New("put chunk failed: " + err.Error())
	}
	return
}

func (store *Store) GetChunk(id string) (ret *entity.Chunk, err error) {
	if !validObjectID(id) {
		return nil, errors.New("invalid chunk ID")
	}
	id = strings.ToLower(id)
	_, file := store.AbsPath(id)
	data, err := readChunkObject(file)
	if nil != err {
		return
	}
	if data, err = store.decodeData(data); nil != err {
		return
	}
	if !strings.EqualFold(util.Hash(data), id) {
		return nil, errors.New("snapshot chunk hash mismatch")
	}
	ret = &entity.Chunk{ID: id, Data: data}
	return
}

func (store *Store) Remove(id string) (err error) {
	if !validObjectID(id) {
		return errors.New("invalid object ID")
	}
	_, file := store.AbsPath(id)
	err = os.RemoveAll(file)
	return
}

func (store *Store) Stat(id string) (stat os.FileInfo, err error) {
	if !validObjectID(id) {
		return nil, errors.New("invalid object ID")
	}
	_, file := store.AbsPath(id)
	stat, err = os.Stat(file)
	return
}

func (store *Store) IndexAbsPath(id string) (dir, file string) {
	dir = filepath.Join(store.Path, "indexes")
	file = filepath.Join(dir, id)
	return
}

func (store *Store) AbsPath(id string) (dir, file string) {
	dir, file = id[0:2], id[2:]
	dir = filepath.Join(store.Path, "objects", dir)
	file = filepath.Join(dir, file)
	return
}

func (store *Store) encodeData(data []byte) ([]byte, error) {
	data = store.compressEncoder.EncodeAll(data, nil)
	return encryption.AesEncrypt(data, store.AesKey)
}

func (store *Store) decodeData(data []byte) (ret []byte, err error) {
	if len(data) < 12 {
		return nil, errors.New("invalid encrypted snapshot object")
	}
	ret, err = encryption.AesDecrypt(data, store.AesKey)
	if nil != err {
		return
	}
	ret, err = store.compressDecoder.DecodeAll(ret, nil)
	return
}

var fileCache, _ = ristretto.NewCache(&ristretto.Config{
	NumCounters: 200000,
	MaxCost:     1000 * 1000 * 32,
	BufferItems: 64,
})

var indexCache, _ = ristretto.NewCache(&ristretto.Config{
	NumCounters: 200000,
	MaxCost:     1000 * 1000 * 128,
	BufferItems: 64,
})

func validObjectID(id string) bool {
	if len(id) != 40 {
		return false
	}
	_, err := hex.DecodeString(id)
	return err == nil
}

func (store *Store) cacheKey(id string) string {
	return fileWriteKey(store.Path) + "\x00" + strings.ToLower(id)
}

func (store *Store) fileCacheKey(id string) string {
	digest := sha256.Sum256(store.AesKey)
	return store.cacheKey(id) + "\x00" + hex.EncodeToString(digest[:])
}
