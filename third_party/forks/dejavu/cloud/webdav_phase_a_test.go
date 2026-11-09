package cloud

import (
	"errors"
	"io"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/studio-b12/gowebdav"
	dav "golang.org/x/net/webdav"
)

func phaseAWebDAVClient(t *testing.T, handler http.Handler) *WebDAV {
	t.Helper()
	server := httptest.NewServer(handler)
	t.Cleanup(server.Close)
	return NewWebDAV(&BaseCloud{Conf: &Conf{Dir: "main", WebDAV: &ConfWebDAV{}}}, gowebdav.NewClient(server.URL, "", ""))
}

func TestPhaseAWebDAVInvalidResponses(t *testing.T) {
	for _, response := range []struct {
		name string
		code int
		body string
	}{
		{"html", http.StatusOK, "<html>login</html>"},
		{"empty-multistatus", http.StatusMultiStatus, `<d:multistatus xmlns:d="DAV:"/>`},
	} {
		t.Run(response.name, func(t *testing.T) {
			client := phaseAWebDAVClient(t, http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				w.WriteHeader(response.code)
				_, _ = io.WriteString(w, response.body)
			}))
			if _, err := client.UploadBytes("probe", []byte("x"), true); !errors.Is(err, ErrWebDAVInvalidResponse) {
				t.Fatalf("accepted invalid response: %v", err)
			}
		})
	}
	var typedNil *gowebdav.File
	if err := webDAVDirectoryError(typedNil, "/x"); !errors.Is(err, ErrWebDAVInvalidResponse) {
		t.Fatalf("accepted typed nil: %v", err)
	}
	if err := webDAVDirectoryError(nil, "/x"); !errors.Is(err, ErrWebDAVInvalidResponse) {
		t.Fatalf("accepted nil: %v", err)
	}
	if err := webDAVDirectoryError(testFileInfo{}, "/x"); !errors.Is(err, ErrWebDAVInvalidResponse) {
		t.Fatalf("accepted wrong FileInfo type: %v", err)
	}
}

type testFileInfo struct{ fs.FileInfo }

func TestPhaseAWebDAVDirectoryBoundaries(t *testing.T) {
	for _, mode := range []string{"slash", "missing-405", "file", "separate-client", "expired", "failed-upload", "remove", "failed-remove"} {
		t.Run(mode, func(t *testing.T) {
			root := t.TempDir()
			handler := &dav.Handler{FileSystem: dav.Dir(root), LockSystem: dav.NewMemLS()}
			var failPut atomic.Bool
			var mkcols, propfinds atomic.Int32
			wrapped := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method == "PROPFIND" {
					propfinds.Add(1)
				}
				if mode == "slash" && r.Method == "PROPFIND" && !strings.HasSuffix(r.URL.Path, "/") {
					http.Redirect(w, r, r.URL.Path+"/", http.StatusMovedPermanently)
					return
				}
				if r.Method == "MKCOL" {
					mkcols.Add(1)
					if mode == "missing-405" {
						w.WriteHeader(http.StatusMethodNotAllowed)
						return
					}
				}
				if failPut.Load() && r.Method == "PUT" {
					w.WriteHeader(http.StatusForbidden)
					return
				}
				if mode == "failed-remove" && r.Method == "DELETE" {
					w.WriteHeader(http.StatusForbidden)
					return
				}
				handler.ServeHTTP(w, r)
			})
			client := phaseAWebDAVClient(t, wrapped)
			if mode == "file" {
				if err := os.MkdirAll(filepath.Join(root, "main"), 0755); err != nil {
					t.Fatal(err)
				}
				if err := os.WriteFile(filepath.Join(root, "main", "scribli"), []byte("file"), 0600); err != nil {
					t.Fatal(err)
				}
			}
			_, err := client.UploadBytes("probe", []byte("value"), true)
			if mode == "missing-405" {
				if !errors.Is(err, ErrWebDAVInvalidResponse) || len(client.dirs) != 0 {
					t.Fatalf("accepted missing collection: %v", err)
				}
				return
			}
			if mode == "file" {
				if !errors.Is(err, fs.ErrExist) || len(client.dirs) != 0 {
					t.Fatalf("accepted file as directory: %v", err)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			data, readErr := os.ReadFile(filepath.Join(root, "main", "scribli", "repo", "probe"))
			if readErr != nil || string(data) != "value" {
				t.Fatalf("Scribli repository path: %q %v", data, readErr)
			}
			if mode == "separate-client" {
				otherRoot := t.TempDir()
				other := phaseAWebDAVClient(t, &dav.Handler{FileSystem: dav.Dir(otherRoot), LockSystem: dav.NewMemLS()})
				if _, err = other.UploadBytes("probe", []byte("other"), true); err != nil {
					t.Fatalf("client shared cached directories: %v", err)
				}
			}
			if mode == "failed-upload" {
				failPut.Store(true)
				if _, err = client.UploadBytes("probe", []byte("x"), true); err == nil || len(client.dirs) != 0 {
					t.Fatalf("failure did not invalidate cache: %v", err)
				}
			}
			if mode == "expired" {
				before := propfinds.Load()
				for key := range client.dirs {
					client.dirs[key] = time.Now().Add(-time.Second)
				}
				if _, err = client.UploadBytes("probe", []byte("new"), true); err != nil || propfinds.Load() <= before {
					t.Fatalf("expired directory was not rechecked: %v", err)
				}
			}
			if mode == "remove" {
				if err = client.RemoveObject("probe"); err != nil || len(client.dirs) != 0 {
					t.Fatalf("remove did not invalidate cache: %v", err)
				}
			}
			if mode == "failed-remove" {
				if err = client.RemoveObject("missing"); err == nil || len(client.dirs) != 0 {
					t.Fatalf("failed remove retained cache: %v", err)
				}
			}
			if mkcols.Load() == 0 {
				t.Fatal("expected collection creation")
			}
		})
	}
}

func TestPhaseAWebDAVMetadataReads(t *testing.T) {
	root := t.TempDir()
	handler := &dav.Handler{FileSystem: dav.Dir(root), LockSystem: dav.NewMemLS()}
	for _, mode := range []string{"html", "missing", "mismatch", "valid"} {
		t.Run(mode, func(t *testing.T) {
			client := phaseAWebDAVClient(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method == "GET" && strings.HasSuffix(r.URL.Path, "/refs/latest") {
					switch mode {
					case "html":
						_, _ = w.Write([]byte(" \n\xef\xbb\xbf<html>login</html>"))
					case "missing":
						http.NotFound(w, r)
					case "mismatch":
						_, _ = w.Write([]byte("different"))
					default:
						handler.ServeHTTP(w, r)
					}
					return
				}
				if r.Method == "GET" && (strings.HasSuffix(r.URL.Path, "/lock-sync") || strings.Contains(r.URL.Path, "/objects/")) {
					_, _ = w.Write([]byte("\xef\xbb\xbf<html>payload</html>"))
					return
				}
				handler.ServeHTTP(w, r)
			}))
			_, err := client.UploadBytes("refs/latest", []byte("snapshot"), true)
			if mode == "valid" && err != nil {
				t.Fatalf("valid readback: %v", err)
			}
			if mode != "valid" && err == nil {
				t.Fatalf("accepted %s readback", mode)
			}
			if _, err = client.DownloadObject("lock-sync"); !errors.Is(err, ErrWebDAVInvalidResponse) {
				t.Fatalf("accepted HTML metadata: %v", err)
			}
			data, err := client.DownloadObject("objects/ab/cipher")
			if err != nil || len(data) == 0 {
				t.Fatalf("inspected binary object: %v", err)
			}
		})
	}
}

func TestPhaseAWebDAVReferenceValidation(t *testing.T) {
	root := t.TempDir()
	client := phaseAWebDAVClient(t, &dav.Handler{FileSystem: dav.Dir(root), LockSystem: dav.NewMemLS()})
	id := strings.Repeat("a", 40)
	if _, err := client.UploadBytes("refs/tags/good", []byte(" \n"+strings.ToUpper(id)+"\n"), true); err != nil {
		t.Fatal(err)
	}
	tags, err := client.GetTags()
	if err != nil || len(tags) != 1 || tags[0].ID != id {
		t.Fatalf("valid trimmed tag: %+v %v", tags, err)
	}
	if _, err = client.UploadBytes("refs/tags/bad", []byte(strings.Repeat("z", 40)), true); err != nil {
		t.Fatal(err)
	}
	if _, err = client.GetTags(); !errors.Is(err, ErrWebDAVInvalidResponse) {
		t.Fatalf("accepted malformed tag: %v", err)
	}
}

func TestPhaseAWebDAVEmptyIndexResponse(t *testing.T) {
	client := phaseAWebDAVClient(t, http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusMultiStatus)
		_, _ = io.WriteString(w, `<d:multistatus xmlns:d="DAV:"/>`)
	}))
	if _, err := client.GetIndex(strings.Repeat("a", 40)); !errors.Is(err, ErrWebDAVInvalidResponse) {
		t.Fatalf("accepted empty index stat: %v", err)
	}
}

func TestPhaseAWebDAVChunkStatFailsClosed(t *testing.T) {
	for _, response := range []struct {
		name string
		code int
		body string
	}{
		{"html", http.StatusOK, "<html>login</html>"},
		{"empty", http.StatusMultiStatus, `<d:multistatus xmlns:d="DAV:"/>`},
	} {
		t.Run(response.name, func(t *testing.T) {
			client := phaseAWebDAVClient(t, http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				w.WriteHeader(response.code)
				_, _ = io.WriteString(w, response.body)
			}))
			if _, err := client.GetChunks([]string{strings.Repeat("a", 40)}); !errors.Is(err, ErrWebDAVInvalidResponse) {
				t.Fatalf("invalid chunk stat was treated as present: %v", err)
			}
			if _, err := client.GetChunks([]string{"bad"}); !errors.Is(err, ErrWebDAVInvalidResponse) {
				t.Fatalf("invalid chunk ID accepted: %v", err)
			}
		})
	}
}
