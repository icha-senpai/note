package model

import (
	"errors"
	"fmt"
	"os"
	"path"
	"path/filepath"
	"strings"
	"sync"
	"unicode/utf8"

	"github.com/icha-senpai/note/inkwell/util"
	"github.com/icha-senpai/note/third_party/forks/gulu"
)

var assetCleanupLock sync.Mutex

func AssetCleanupRules() (string, error) {
	data, err := os.ReadFile(filepath.Join(util.ConfDir, "asset-cleanup-ignore"))
	if errors.Is(err, os.ErrNotExist) {
		return "", nil
	}
	return string(data), err
}

func parseCleanupRules(text string) ([]string, error) {
	if len(text) > 1024*1024 || !utf8.ValidString(text) || strings.ContainsRune(text, 0) {
		return nil, errors.New("invalid cleanup rules")
	}
	var rules []string
	for i, line := range strings.Split(strings.TrimPrefix(text, "\ufeff"), "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		line = strings.Trim(strings.ReplaceAll(line, `\`, "/"), "/")
		if _, err := path.Match(line, ""); err != nil || line == "" || path.Clean(line) != line || strings.HasPrefix(line, "!") || strings.Contains(line, "**") {
			return nil, fmt.Errorf("invalid cleanup pattern on line %d", i+1)
		}
		rules = append(rules, strings.ToLower(line))
	}
	return rules, nil
}

func SaveAssetCleanupRules(text, previous string) error {
	if _, err := parseCleanupRules(text); err != nil {
		return err
	}
	assetCleanupLock.Lock()
	defer assetCleanupLock.Unlock()
	current, err := AssetCleanupRules()
	if err != nil {
		return err
	}
	if current != previous {
		return errors.New("cleanup rules changed; reopen before saving")
	}
	return gulu.File.WriteFileSafer(filepath.Join(util.ConfDir, "asset-cleanup-ignore"), []byte(text), 0600)
}

func matchesCleanupRule(name string, rules []string) bool {
	for p := strings.ToLower(name); p != "." && p != "/"; p = path.Dir(p) {
		for _, rule := range rules {
			target := p
			if !strings.Contains(rule, "/") {
				target = path.Base(p)
			}
			if ok, _ := path.Match(rule, target); ok {
				return true
			}
		}
	}
	return false
}

func protectCleanupAssets(assets map[string]string, rules []string) {
	if len(rules) == 0 {
		return
	}
	for key := range assets {
		name := strings.TrimSuffix(key, "/")
		// A recursive directory removal could otherwise include a protected descendant.
		if strings.HasSuffix(key, "/") || matchesCleanupRule(name, rules) ||
			(strings.HasSuffix(strings.ToLower(name), ".pdf.sya") && matchesCleanupRule(name[:len(name)-4], rules)) {
			delete(assets, key)
		}
	}
}
