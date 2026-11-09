package cloud

import (
	"errors"
	"path"
	"path/filepath"
	"strings"
)

func validListComponent(name string) bool {
	return name != "" && name != "." && name != ".." &&
		!strings.ContainsAny(name, `/\:`+"\x00") &&
		!strings.HasSuffix(name, ".") && !strings.HasSuffix(name, " ") &&
		filepath.IsLocal(name)
}

func listingPrefix(prefix string) (string, error) {
	if prefix == "" {
		return "", nil
	}
	if strings.HasPrefix(prefix, "/") || strings.Contains(prefix, `\`) {
		return "", errors.New("invalid listing prefix")
	}
	trimmed := strings.TrimSuffix(prefix, "/")
	for _, component := range strings.Split(trimmed, "/") {
		if !validListComponent(component) {
			return "", errors.New("invalid listing prefix")
		}
	}
	if path.Clean(trimmed) != trimmed {
		return "", errors.New("invalid listing prefix")
	}
	return trimmed, nil
}
