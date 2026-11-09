// SiYuan - https://github.com/siyuan-note/siyuan
// Copyright (c) 2020-present, b3log.org
// SPDX-License-Identifier: AGPL-3.0-or-later

package api

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"os"
	"reflect"
	"sync"

	"github.com/icha-senpai/note/third_party/forks/filelock"
	"github.com/icha-senpai/note/third_party/forks/gulu"
)

var fileAnnotationMu sync.Mutex
var errAnnotationConflict = errors.New("annotation revision conflict")

func readFileAnnotation(path string) ([]byte, error) {
	filelock.Lock(path)
	defer filelock.Unlock(path)
	return os.ReadFile(path)
}

func writeFileAnnotation(path string, data []byte) error {
	filelock.Lock(path)
	defer filelock.Unlock(path)
	return gulu.File.WriteFileSafer(path, data, 0644)
}

func removeFileAnnotation(path string) error {
	filelock.Lock(path)
	defer filelock.Unlock(path)
	info, err := os.Lstat(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	if info.IsDir() {
		return errors.New("annotation sidecar is a directory")
	}
	err = os.Remove(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	return err
}

func parseFileAnnotations(data string) (map[string]json.RawMessage, error) {
	var annotations map[string]json.RawMessage
	if err := json.Unmarshal([]byte(data), &annotations); err != nil {
		return nil, err
	}
	if annotations == nil {
		return nil, errors.New("invalid annotation object")
	}
	for _, value := range annotations {
		var object map[string]json.RawMessage
		if err := json.Unmarshal(value, &object); err != nil || object == nil {
			return nil, errors.New("invalid annotation entry")
		}
	}
	return annotations, nil
}

func annotationEqual(a, b json.RawMessage) bool {
	decode := func(data []byte) any {
		decoder := json.NewDecoder(bytes.NewReader(data))
		decoder.UseNumber()
		var value any
		if err := decoder.Decode(&value); err != nil {
			return nil
		}
		if err := decoder.Decode(new(any)); err != io.EOF {
			return nil
		}
		return value
	}
	return reflect.DeepEqual(decode(a), decode(b))
}

func mergeFileAnnotations(base, desired, current map[string]json.RawMessage) (map[string]json.RawMessage, error) {
	ids := make(map[string]struct{}, len(base)+len(desired))
	for id := range base {
		ids[id] = struct{}{}
	}
	for id := range desired {
		ids[id] = struct{}{}
	}
	for id := range ids {
		before, hadBefore := base[id]
		after, hasAfter := desired[id]
		if hadBefore == hasAfter && (!hadBefore || annotationEqual(before, after)) {
			continue
		}
		latest, hasLatest := current[id]
		if hasLatest == hasAfter && (!hasAfter || annotationEqual(latest, after)) {
			continue
		}
		if hasLatest != hadBefore || (hadBefore && !annotationEqual(latest, before)) {
			return nil, errAnnotationConflict
		}
		if hasAfter {
			current[id] = after
		} else {
			delete(current, id)
		}
	}
	return current, nil
}
