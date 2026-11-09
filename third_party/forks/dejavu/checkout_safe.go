package dejavu

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"time"

	"github.com/icha-senpai/note/third_party/forks/dejavu/entity"
	"github.com/icha-senpai/note/third_party/forks/dejavu/util"
	"github.com/icha-senpai/note/third_party/forks/eventbus"
	"github.com/icha-senpai/note/third_party/forks/filelock"
)

type stagedCheckoutFile struct {
	file *entity.File
	path string
	temp string
}

var renameCheckoutFile = os.Rename

func checkoutKey(path string) string {
	path = filepath.Clean(path)
	if runtime.GOOS == "windows" {
		path = strings.ToLower(path)
	}
	return path
}

func checkoutRelativePath(name string) (string, error) {
	if strings.HasPrefix(name, "//") || strings.ContainsAny(name, `\:`) {
		return "", errors.New("invalid snapshot path")
	}
	name = strings.TrimPrefix(name, "/")
	if name == "" || strings.HasPrefix(name, "/") {
		return "", errors.New("invalid snapshot path")
	}
	for _, component := range strings.Split(name, "/") {
		if component == "" || component == "." || component == ".." || strings.HasSuffix(component, ".") || strings.HasSuffix(component, " ") {
			return "", errors.New("invalid snapshot path")
		}
	}
	local := filepath.FromSlash(name)
	if !filepath.IsLocal(local) {
		return "", errors.New("invalid snapshot path")
	}
	return local, nil
}

func resolveExistingParent(name string) (string, error) {
	clean := filepath.Clean(name)
	existing := clean
	for {
		_, err := os.Lstat(existing)
		if err == nil {
			break
		}
		if !errors.Is(err, os.ErrNotExist) {
			return "", err
		}
		parent := filepath.Dir(existing)
		if parent == existing {
			return "", err
		}
		existing = parent
	}
	resolved, err := resolveRealPath(existing)
	if err != nil {
		return "", err
	}
	relative, err := filepath.Rel(existing, clean)
	if err != nil {
		return "", err
	}
	return filepath.Join(resolved, relative), nil
}

func checkoutDestination(root, rootReal, name string) (string, string, error) {
	relative, err := checkoutRelativePath(name)
	if err != nil {
		return "", "", err
	}
	dest := filepath.Join(root, relative)
	real, err := resolveExistingParent(dest)
	if err != nil {
		return "", "", err
	}
	rel, err := filepath.Rel(rootReal, real)
	if err != nil || rel == "." || !filepath.IsLocal(rel) {
		return "", "", errors.New("snapshot path escapes data directory")
	}
	return dest, checkoutKey(real), nil
}

func (repo *Repo) validateCheckoutFiles(root string, files []*entity.File) (map[string]string, error) {
	rootReal, err := resolveRealPath(root)
	if err != nil {
		return nil, err
	}
	paths := make(map[string]string, len(files))
	seen := make(map[string]bool, len(files))
	for _, file := range files {
		if file == nil || !validObjectID(file.ID) || file.Size < 0 ||
			!strings.EqualFold(entity.NewFile(file.Path, file.Size, file.Updated).ID, file.ID) {
			return nil, errors.New("invalid snapshot file ID")
		}
		dest, key, pathErr := checkoutDestination(root, rootReal, file.Path)
		if pathErr != nil {
			return nil, pathErr
		}
		if seen[key] {
			return nil, errors.New("duplicate snapshot destination")
		}
		seen[key] = true
		paths[file.Path] = dest
		stored, readErr := repo.store.readFileFromDisk(file.ID)
		if readErr != nil {
			return nil, readErr
		}
		if !reflect.DeepEqual(stored, file) {
			return nil, errors.New("snapshot file metadata mismatch")
		}
		if err = repo.verifyStoredFile(file); err != nil {
			return nil, err
		}
	}
	for key := range seen {
		for parent := filepath.Dir(key); parent != key; parent = filepath.Dir(parent) {
			if seen[parent] {
				return nil, errors.New("snapshot file and directory collision")
			}
			if filepath.Dir(parent) == parent {
				break
			}
		}
	}
	return paths, nil
}

func checkoutWritable(path string) error {
	info, err := os.Stat(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() || info.Mode().Perm()&0222 == 0 {
		return fmt.Errorf("snapshot destination is not writable: %s", path)
	}
	f, err := os.OpenFile(path, os.O_WRONLY, 0)
	if err != nil {
		return err
	}
	if err = f.Close(); err != nil {
		return err
	}
	return checkoutRenameWritable(path)
}

func (repo *Repo) checkoutBatch(root string, files, removes []*entity.File, context map[string]interface{}) error {
	_, err := repo.checkoutBatchWithChanges(root, files, removes, context)
	return err
}

func (repo *Repo) checkoutBatchWithChanges(root string, files, removes []*entity.File, context map[string]interface{}) (changed bool, err error) {
	err = repo.checkoutBatchApply(root, files, removes, context, func() { changed = true })
	return
}

func (repo *Repo) checkoutBatchApply(root string, files, removes []*entity.File, context map[string]interface{}, markChanged func()) error {
	if err := mkdirCheckout(root, markChanged); err != nil {
		return err
	}
	paths, err := repo.validateCheckoutFiles(root, files)
	if err != nil {
		return err
	}
	rootReal, err := resolveRealPath(root)
	if err != nil {
		return err
	}
	targetKeys := make(map[string]bool, len(files))
	canonical := make(map[string]string, len(files))
	for _, file := range files {
		_, key, pathErr := checkoutDestination(root, rootReal, file.Path)
		if pathErr != nil {
			return pathErr
		}
		targetKeys[key] = true
		canonical[file.Path] = key
	}
	removePaths := make([]string, 0, len(removes))
	removeKeys := make([]string, 0, len(removes))
	for _, file := range removes {
		if file == nil {
			return errors.New("invalid snapshot removal")
		}
		dest, key, pathErr := checkoutDestination(root, rootReal, file.Path)
		if pathErr != nil {
			return pathErr
		}
		if targetKeys[key] {
			return errors.New("snapshot destination is also a removal")
		}
		removePaths = append(removePaths, dest)
		removeKeys = append(removeKeys, key)
	}
	for _, file := range files {
		if err = checkoutWritable(paths[file.Path]); err != nil {
			return err
		}
	}
	for _, path := range removePaths {
		if err = checkoutWritable(path); err != nil {
			return err
		}
	}
	var staged []stagedCheckoutFile
	defer func() {
		for _, item := range staged {
			if item.temp != "" {
				_ = os.Remove(item.temp)
			}
		}
	}()
	for _, file := range files {
		dest := paths[file.Path]
		if err = mkdirCheckout(filepath.Dir(dest), markChanged); err != nil {
			return err
		}
		_, key, pathErr := checkoutDestination(root, rootReal, file.Path)
		if pathErr != nil {
			return pathErr
		}
		if key != canonical[file.Path] {
			return errors.New("snapshot destination changed during checkout")
		}
		f, createErr := os.CreateTemp(filepath.Dir(dest), ".scribli-checkout-*.tmp")
		if createErr != nil {
			return createErr
		}
		staged = append(staged, stagedCheckoutFile{file: file, path: dest, temp: f.Name()})
		var size int64
		for _, id := range file.Chunks {
			chunk, getErr := repo.store.GetChunk(id)
			if getErr != nil {
				_ = f.Close()
				return getErr
			}
			if !strings.EqualFold(util.Hash(chunk.Data), id) || int64(len(chunk.Data)) > file.Size-size {
				_ = f.Close()
				return errors.New("invalid snapshot chunk")
			}
			if _, err = f.Write(chunk.Data); err != nil {
				_ = f.Close()
				return err
			}
			size += int64(len(chunk.Data))
		}
		if size != file.Size {
			_ = f.Close()
			return errors.New("snapshot file size mismatch")
		}
		if err = f.Sync(); err != nil {
			_ = f.Close()
			return err
		}
		if err = f.Chmod(0644); err != nil {
			_ = f.Close()
			return err
		}
		if err = f.Close(); err != nil {
			return err
		}
		updated := time.UnixMilli(file.Updated)
		if err = os.Chtimes(f.Name(), updated, updated); err != nil {
			return err
		}
	}
	eventbus.Publish(eventbus.EvtCheckoutUpsertFiles, context, len(staged))
	for i, item := range staged {
		_, key, pathErr := checkoutDestination(root, rootReal, item.file.Path)
		if pathErr != nil {
			return pathErr
		}
		if key != canonical[item.file.Path] {
			return errors.New("snapshot destination changed during checkout")
		}
		filelock.Lock(item.path)
		err = renameCheckoutFile(item.temp, item.path)
		filelock.Unlock(item.path)
		if err != nil {
			return err
		}
		markChanged()
		staged[i].temp = ""
		MarkFileChanged(item.path)
		eventbus.Publish(eventbus.EvtCheckoutUpsertFile, context, i+1, len(staged))
	}
	eventbus.Publish(eventbus.EvtCheckoutRemoveFiles, context, len(removePaths))
	for i, path := range removePaths {
		_, key, pathErr := checkoutDestination(root, rootReal, removes[i].Path)
		if pathErr != nil {
			return pathErr
		}
		if key != removeKeys[i] {
			return errors.New("snapshot removal changed during checkout")
		}
		_, statErr := os.Lstat(path)
		if statErr != nil && !errors.Is(statErr, os.ErrNotExist) {
			return statErr
		}
		if err = filelock.RemoveWithoutFatal(path); err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
		if statErr == nil {
			markChanged()
		}
		MarkFileChanged(path)
		eventbus.Publish(eventbus.EvtCheckoutRemoveFile, context, i+1, len(removePaths))
	}
	return nil
}

func mkdirCheckout(dir string, markChanged func()) error {
	var missing string
	for current := filepath.Clean(dir); ; current = filepath.Dir(current) {
		if _, err := os.Stat(current); !errors.Is(err, os.ErrNotExist) {
			break
		}
		missing = current
		if parent := filepath.Dir(current); parent == current {
			break
		}
	}
	err := os.MkdirAll(dir, 0755)
	if missing != "" {
		if _, statErr := os.Stat(missing); statErr == nil {
			markChanged()
		}
	}
	return err
}

func (repo *Repo) checkoutMatches(file *entity.File) (bool, error) {
	info, err := os.Stat(repo.absPath(file.Path))
	if errors.Is(err, os.ErrNotExist) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if !info.Mode().IsRegular() {
		return false, nil
	}
	return repo.matchesObservedContent(file, stampFile(repo.absPath(file.Path), info))
}
