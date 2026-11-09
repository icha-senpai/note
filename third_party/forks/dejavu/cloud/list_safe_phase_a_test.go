package cloud

import (
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

	dav "golang.org/x/net/webdav"
)

func TestPhaseARecursiveLocalListing(t *testing.T) {
	root := t.TempDir()
	client := NewLocal(&BaseCloud{Conf: &Conf{Dir: "main", Local: &ConfLocal{Endpoint: root}}})
	repo := filepath.Join(root, "main")
	for name, content := range map[string]string{"objects/ab/value": "object", "refs/latest": "latest", "refs/tags/keep": "tag"} {
		target := filepath.Join(repo, filepath.FromSlash(name))
		if err := os.MkdirAll(filepath.Dir(target), 0755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(target, []byte(content), 0644); err != nil {
			t.Fatal(err)
		}
	}
	for prefix, keys := range map[string][]string{
		"objects/":   {"ab/value"},
		"refs/":      {"latest", "tags/keep"},
		"refs/tags/": {"keep"},
	} {
		got, err := client.ListObjects(prefix)
		if err != nil || len(got) != len(keys) {
			t.Fatalf("%s listing: %+v %v", prefix, got, err)
		}
		for _, key := range keys {
			if got[key] == nil || got[key].Path != key {
				t.Fatalf("%s missing %q: %+v", prefix, key, got)
			}
		}
	}
	for _, prefix := range []string{"../objects", "/refs", "refs//tags", `refs\..\objects`, "C:/outside"} {
		if _, err := client.ListObjects(prefix); err == nil {
			t.Fatalf("accepted unsafe prefix %q", prefix)
		}
	}
	if got, err := client.ListObjects("missing/"); err != nil || len(got) != 0 {
		t.Fatalf("missing listing root: %+v %v", got, err)
	}
	original := readLocalDirectory
	readLocalDirectory = func(name string) ([]os.DirEntry, error) {
		if filepath.Base(name) == "tags" {
			return nil, errors.New("injected nested listing failure")
		}
		return os.ReadDir(name)
	}
	defer func() { readLocalDirectory = original }()
	if got, err := client.ListObjects("refs/"); err == nil || got != nil {
		t.Fatalf("nested failure returned partial successful listing: %+v %v", got, err)
	}
}

func TestPhaseARecursiveWebDAVListing(t *testing.T) {
	root := t.TempDir()
	repo := filepath.Join(root, "main", "scribli", "repo")
	for _, name := range []string{"objects/ab/value", "refs/latest", "refs/tags/keep"} {
		target := filepath.Join(repo, filepath.FromSlash(name))
		if err := os.MkdirAll(filepath.Dir(target), 0755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(target, []byte("x"), 0644); err != nil {
			t.Fatal(err)
		}
	}
	handler := &dav.Handler{FileSystem: dav.Dir(root), LockSystem: dav.NewMemLS()}
	client := phaseAWebDAVClient(t, handler)
	for prefix, keys := range map[string][]string{"objects/": {"ab/value"}, "refs/": {"latest", "tags/keep"}} {
		got, err := client.ListObjects(prefix)
		if err != nil || len(got) != len(keys) {
			t.Fatalf("%s listing: %+v %v", prefix, got, err)
		}
		for _, key := range keys {
			if got[key] == nil || got[key].Path != key {
				t.Fatalf("%s missing %q: %+v", prefix, key, got)
			}
		}
	}
	if got, err := client.ListObjects("missing/"); err != nil || len(got) != 0 {
		t.Fatalf("missing listing root: %+v %v", got, err)
	}
	broken := phaseAWebDAVClient(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == "PROPFIND" && strings.HasSuffix(r.URL.Path, "/refs/tags/") {
			http.Error(w, "injected", http.StatusForbidden)
			return
		}
		handler.ServeHTTP(w, r)
	}))
	if got, err := broken.ListObjects("refs/"); err == nil || got != nil {
		t.Fatalf("nested failure returned partial successful listing: %+v %v", got, err)
	}
}

func TestPhaseAWebDAVListingDepthLimit(t *testing.T) {
	root := t.TempDir()
	dir := filepath.Join(root, "main", "scribli", "repo", "refs")
	for i := 0; i < 65; i++ {
		dir = filepath.Join(dir, "x")
	}
	if err := os.MkdirAll(dir, 0755); err != nil {
		t.Fatal(err)
	}
	client := phaseAWebDAVClient(t, &dav.Handler{FileSystem: dav.Dir(root), LockSystem: dav.NewMemLS()})
	if got, err := client.ListObjects("refs/"); err == nil || got != nil {
		t.Fatalf("accepted excessively deep listing: %+v %v", got, err)
	}
}
