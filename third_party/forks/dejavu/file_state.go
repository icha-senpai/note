package dejavu

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/icha-senpai/note/third_party/forks/dejavu/entity"
	"github.com/icha-senpai/note/third_party/forks/dejavu/util"
	"github.com/icha-senpai/note/third_party/forks/filelock"
	"github.com/icha-senpai/note/third_party/forks/gulu"
	"github.com/icha-senpai/note/third_party/forks/logging"
)

type fileStamp struct {
	Size     int64  `json:"size"`
	Modified int64  `json:"modified"`
	Version  uint64 `json:"writeVersion"`
}

type fileObservation struct {
	ID    string    `json:"id"`
	Stamp fileStamp `json:"stamp"`
}

type localFileState struct {
	Version  int                        `json:"version"`
	IndexID  string                     `json:"indexID"`
	DataPath string                     `json:"dataPath"`
	Session  string                     `json:"session"`
	Files    map[string]fileObservation `json:"files"`
}

var fileWritesMu sync.Mutex
var fileWrites = map[string]uint64{}
var fileWriteSequence uint64
var fileStateSession = util.RandHash()

func fileWriteKey(path string) string {
	path = filepath.Clean(path)
	if runtime.GOOS == "windows" {
		path = strings.ToLower(path)
	}
	return path
}

func MarkFileChanged(absPath string) {
	fileWritesMu.Lock()
	defer fileWritesMu.Unlock()
	fileWriteSequence++
	fileWrites[fileWriteKey(absPath)] = fileWriteSequence
}

func stampFile(path string, info os.FileInfo) fileStamp {
	stamp := fileStamp{Size: info.Size(), Modified: info.ModTime().UnixNano()}
	fileWritesMu.Lock()
	stamp.Version = fileWrites[fileWriteKey(path)]
	fileWritesMu.Unlock()
	return stamp
}

func (repo *Repo) loadFileState(indexID string) {
	state := &localFileState{Version: 1, IndexID: indexID, DataPath: repo.DataPath, Session: fileStateSession, Files: map[string]fileObservation{}}
	data, err := os.ReadFile(filepath.Join(repo.Path, "file-state-v1.json"))
	if err == nil {
		var saved localFileState
		if json.Unmarshal(data, &saved) == nil && saved.Version == 1 && saved.IndexID == indexID &&
			saved.DataPath == repo.DataPath && saved.Files != nil {
			if saved.Session == fileStateSession {
				state = &saved
			}
		} else {
			logging.LogWarnf("invalid local snapshot file observations")
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		logging.LogWarnf("read local snapshot file observations failed: %s", err)
	}
	repo.fileStateMu.Lock()
	repo.fileState = state
	repo.fileStateMu.Unlock()
}

func (repo *Repo) observedFile(file *entity.File, stamp fileStamp) bool {
	repo.fileStateMu.Lock()
	defer repo.fileStateMu.Unlock()
	observation, ok := repo.fileState.Files[file.Path]
	return ok && observation.ID == file.ID && observation.Stamp == stamp
}

func (repo *Repo) rememberFile(file *entity.File, stamp fileStamp) {
	repo.fileStateMu.Lock()
	defer repo.fileStateMu.Unlock()
	repo.fileState.Files[file.Path] = fileObservation{ID: file.ID, Stamp: stamp}
}

func (repo *Repo) validateObservations(files []*entity.File) error {
	repo.fileStateMu.Lock()
	defer repo.fileStateMu.Unlock()
	for _, file := range files {
		observation, ok := repo.fileState.Files[file.Path]
		if !ok || observation.ID != file.ID {
			return ErrIndexFileChanged
		}
		abs := repo.absPath(file.Path)
		info, err := os.Stat(abs)
		if err != nil {
			return err
		}
		if stampFile(abs, info) != observation.Stamp {
			return ErrIndexFileChanged
		}
	}
	return nil
}

func (repo *Repo) saveFileState(index *entity.Index, files []*entity.File) {
	repo.fileStateMu.Lock()
	defer repo.fileStateMu.Unlock()
	state := &localFileState{Version: 1, IndexID: index.ID, DataPath: repo.DataPath, Session: fileStateSession, Files: map[string]fileObservation{}}
	for _, file := range files {
		if observation, ok := repo.fileState.Files[file.Path]; ok && observation.ID == file.ID {
			state.Files[file.Path] = observation
		}
	}
	data, err := json.Marshal(state)
	if err == nil {
		err = gulu.File.WriteFileSafer(filepath.Join(repo.Path, "file-state-v1.json"), data, 0600)
	}
	if err != nil {
		logging.LogWarnf("save local snapshot file observations failed: %s", err)
		return
	}
	repo.fileState = state
}

func (repo *Repo) verifyStoredFile(file *entity.File) error {
	if file == nil || file.Size < 0 || len(file.Chunks) == 0 || !validObjectID(file.ID) ||
		!file.ValidID() {
		return errors.New("invalid snapshot file")
	}
	var size int64
	for _, id := range file.Chunks {
		if !validObjectID(id) {
			return errors.New("invalid snapshot chunk ID")
		}
		chunk, err := repo.store.GetChunk(id)
		if err != nil {
			return err
		}
		if !strings.EqualFold(util.Hash(chunk.Data), id) {
			return errors.New("snapshot chunk hash mismatch")
		}
		if int64(len(chunk.Data)) > file.Size-size {
			return errors.New("snapshot file size mismatch")
		}
		size += int64(len(chunk.Data))
	}
	if size != file.Size {
		return errors.New("snapshot file size mismatch")
	}
	return nil
}

func (repo *Repo) matchesObservedContent(file *entity.File, expected fileStamp) (bool, error) {
	if file == nil || file.Size < 0 || len(file.Chunks) == 0 {
		return false, errors.New("invalid snapshot file")
	}
	abs := repo.absPath(file.Path)
	filelock.Lock(abs)
	defer filelock.Unlock(abs)
	info, err := os.Stat(abs)
	if err != nil {
		return false, err
	}
	if stampFile(abs, info) != expected {
		return false, ErrIndexFileChanged
	}
	f, err := os.Open(abs)
	if err != nil {
		return false, err
	}
	defer f.Close()
	matches := info.Size() == file.Size
	var total int64
	for _, id := range file.Chunks {
		if !validObjectID(id) {
			return false, errors.New("invalid snapshot chunk ID")
		}
		chunk, getErr := repo.store.GetChunk(id)
		if getErr != nil {
			return false, getErr
		}
		if !strings.EqualFold(util.Hash(chunk.Data), id) {
			return false, errors.New("snapshot chunk hash mismatch")
		}
		if int64(len(chunk.Data)) > file.Size-total {
			return false, errors.New("snapshot file size mismatch")
		}
		total += int64(len(chunk.Data))
		if matches {
			data := make([]byte, len(chunk.Data))
			if _, readErr := io.ReadFull(f, data); readErr != nil || !bytes.Equal(data, chunk.Data) {
				matches = false
			}
		}
	}
	if total != file.Size {
		return false, errors.New("snapshot file size mismatch")
	}
	info, err = os.Stat(abs)
	if err != nil {
		return false, err
	}
	if stampFile(abs, info) != expected {
		return false, ErrIndexFileChanged
	}
	return matches, nil
}

func (repo *Repo) diffLocalFiles(files, previous []*entity.File, stamps map[string]fileStamp, fullCheck bool) (upserts, removes []*entity.File, err error) {
	old := make(map[string]*entity.File, len(previous))
	current := make(map[string]bool, len(files))
	for _, file := range previous {
		old[file.Path] = file
	}
	for i, file := range files {
		current[file.Path] = true
		before := old[file.Path]
		stamp := stamps[file.Path]
		if before != nil {
			if !fullCheck && repo.observedFile(before, stamp) {
				files[i] = before
				continue
			}
			var same bool
			same, err = repo.matchesObservedContent(before, stamp)
			if err != nil {
				return
			}
			if same {
				files[i] = before
				repo.rememberFile(before, stamp)
				continue
			}
		}
		upserts = append(upserts, file)
	}
	for _, file := range previous {
		if !current[file.Path] {
			removes = append(removes, file)
		}
	}
	return
}

func (repo *Repo) putIndexedFile(file *entity.File, abs string, stamp fileStamp) (fileStamp, error) {
	if id := file.StudyID(); id != "" {
		file.ID = id
		_, path := repo.store.AbsPath(id)
		if err := repo.store.putFileExclusive(file, path); !errors.Is(err, os.ErrExist) {
			return stamp, err
		}
		existing, err := repo.store.readFileFromDisk(id)
		if err != nil || !reflect.DeepEqual(existing, file) {
			return stamp, errors.New("study snapshot object mismatch")
		}
		return stamp, nil
	}
	initialSecond := file.SecUpdated()
	for offset := int64(0); offset < 86400; offset++ {
		candidate := entity.NewFile(file.Path, file.Size, (initialSecond+offset)*1000)
		_, objectPath := repo.store.AbsPath(candidate.ID)
		_, statErr := os.Stat(objectPath)
		if statErr == nil {
			if offset == 0 {
				existing, readErr := repo.store.readFileFromDisk(candidate.ID)
				if readErr != nil {
					return stamp, readErr
				}
				if existing.Path == file.Path && existing.Size == file.Size && reflect.DeepEqual(existing.Chunks, file.Chunks) {
					*file = *existing
					return stamp, nil
				}
			}
			continue
		}
		if !errors.Is(statErr, os.ErrNotExist) {
			return stamp, statErr
		}
		if offset > 0 {
			root, resolveErr := resolveRealPath(repo.DataPath)
			if resolveErr != nil {
				return stamp, resolveErr
			}
			dest, _, resolveErr := checkoutDestination(repo.DataPath, root, file.Path)
			if resolveErr != nil || checkoutKey(dest) != checkoutKey(abs) {
				return stamp, errors.New("snapshot file is outside data directory")
			}
			info, statErr := os.Stat(abs)
			if statErr != nil {
				return stamp, statErr
			}
			if stampFile(abs, info) != stamp {
				return stamp, ErrIndexFileChanged
			}
			updated := time.UnixMilli(candidate.Updated)
			if err := os.Chtimes(abs, updated, updated); err != nil {
				return stamp, err
			}
			info, statErr = os.Stat(abs)
			if statErr != nil {
				return stamp, statErr
			}
			newStamp := stampFile(abs, info)
			if newStamp.Size != stamp.Size || newStamp.Version != stamp.Version || info.ModTime().Unix() != candidate.SecUpdated() {
				return stamp, ErrIndexFileChanged
			}
			stamp = newStamp
			file.Updated = info.ModTime().UnixMilli()
		}
		file.ID = candidate.ID
		err := repo.store.putFileExclusive(file, objectPath)
		if errors.Is(err, os.ErrExist) {
			continue
		}
		return stamp, err
	}
	return stamp, fmt.Errorf("no available snapshot file ID for %s", file.Path)
}
