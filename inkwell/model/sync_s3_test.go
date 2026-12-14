// Scribli - Refactor your thinking
// SPDX-License-Identifier: AGPL-3.0-or-later

package model

import (
	"bytes"
	"crypto/sha256"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"

	"github.com/icha-senpai/note/third_party/forks/dejavu"
	"github.com/icha-senpai/note/third_party/forks/dejavu/cloud"
	"github.com/icha-senpai/note/third_party/forks/eventbus"
)

// This fixture speaks only the path-style object operations used by sync.
// Keep the real SDK, repository encryption and conditional requests in the test.
type syncBucket struct {
	server        *httptest.Server
	mu            sync.Mutex
	objects       map[string][]byte
	competingHead string
}

func newSyncBucket(t *testing.T) *syncBucket {
	t.Helper()
	t.Setenv("AWS_EC2_METADATA_DISABLED", "true")
	b := &syncBucket{objects: make(map[string][]byte)}
	b.server = httptest.NewServer(b)
	t.Cleanup(b.server.Close)
	return b
}

func (b *syncBucket) client() cloud.Cloud {
	return cloud.NewS3(&cloud.BaseCloud{Conf: &cloud.Conf{
		Dir: "main", AvailableSize: 1 << 30,
		S3: &cloud.ConfS3{Endpoint: b.server.URL, Region: "us-east-1", Bucket: "fixture", PathStyle: true,
			Timeout: 5, ConcurrentReqs: 2, AccessKey: "fixture", SecretKey: "fixture"},
	}}, b.server.Client())
}

func (b *syncBucket) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if r.Method == "GET" && strings.TrimSuffix(r.URL.Path, "/") == "/fixture" && r.URL.Query().Get("list-type") == "2" {
		type item struct {
			Key  string
			Size int
		}
		var listing struct {
			XMLName  xml.Name `xml:"ListBucketResult"`
			Contents []item
		}
		for key, data := range b.objects {
			if strings.HasPrefix(key, r.URL.Query().Get("prefix")) {
				listing.Contents = append(listing.Contents, item{key, len(data)})
			}
		}
		w.Header().Set("Content-Type", "application/xml")
		xml.NewEncoder(w).Encode(listing)
		return
	}
	key, ok := strings.CutPrefix(r.URL.Path, "/fixture/")
	if !ok || !strings.HasPrefix(key, "repo/") {
		http.Error(w, "unexpected object path", 400)
		return
	}
	// A peer wins after the final preflight read but before the conditional PUT.
	if key == "repo/refs/latest" && r.Method == "PUT" && b.competingHead != "" {
		b.objects[key] = []byte(b.competingHead)
		b.competingHead = ""
	}
	data, exists := b.objects[key]
	etag := fmt.Sprintf(`"%x"`, sha256.Sum256(data))
	switch r.Method {
	case "GET", "HEAD":
		if !exists {
			w.WriteHeader(http.StatusNotFound)
			io.WriteString(w, "<Error><Code>NoSuchKey</Code></Error>")
			return
		}
		w.Header().Set("ETag", etag)
		w.Header().Set("Content-Length", strconv.Itoa(len(data)))
		if r.Method == "GET" {
			w.Write(data)
		}
	case "PUT":
		match := r.Header.Get("If-Match")
		if match != "" && (!exists || etag != match) || r.Header.Get("If-None-Match") == "*" && exists {
			w.WriteHeader(http.StatusPreconditionFailed)
			io.WriteString(w, "<Error><Code>PreconditionFailed</Code></Error>")
			return
		}
		payload, err := io.ReadAll(r.Body)
		if err != nil {
			http.Error(w, "read failed", 400)
			return
		}
		b.objects[key] = payload
		w.Header().Set("ETag", fmt.Sprintf(`"%x"`, sha256.Sum256(payload)))
	case "DELETE":
		delete(b.objects, key)
		w.WriteHeader(http.StatusNoContent)
	default:
		w.WriteHeader(http.StatusMethodNotAllowed)
	}
}

func TestS3CompetingPublication(t *testing.T) {
	setupFileOperationTest(t)
	for _, existing := range []bool{false, true} {
		t.Run(fmt.Sprintf("existing=%t", existing), func(t *testing.T) {
			b := newSyncBucket(t)
			root := t.TempDir()
			data := filepath.Join(root, "data")
			if err := os.MkdirAll(filepath.Join(data, "assets"), 0700); err != nil {
				t.Fatal(err)
			}
			repo, err := dejavu.NewRepo(data, filepath.Join(root, "repo"), filepath.Join(root, "history"), filepath.Join(root, "temp"), "writer", "test", "windows", bytes.Repeat([]byte{7}, 32), nil, b.client())
			if err != nil {
				t.Fatal(err)
			}
			ctx := map[string]any{eventbus.CtxPushMsg: eventbus.CtxPushMsgToNone}
			index := func(name string) *dejavu.SyncPreview {
				t.Helper()
				if err := os.WriteFile(filepath.Join(data, "assets", name), []byte(name), 0600); err != nil {
					t.Fatal(err)
				}
				if _, err := repo.Index(name, true, ctx); err != nil {
					t.Fatal(err)
				}
				p, err := repo.PreviewSync(ctx)
				if err != nil {
					t.Fatal(err)
				}
				return p
			}
			if existing {
				if _, err := repo.SyncUploadChecked(ctx, index("first.txt")); err != nil {
					t.Fatal(err)
				}
			}
			p := index("pending.txt")
			if (p.CloudID != "") != existing {
				t.Fatalf("unexpected preview %+v", p)
			}
			peer := strings.Repeat("a", 40)
			b.mu.Lock()
			b.competingHead = peer
			b.mu.Unlock()
			if _, err = repo.SyncUploadChecked(ctx, p); !errors.Is(err, dejavu.ErrSyncChanged) {
				t.Fatalf("expected publication conflict: %v", err)
			}
			b.mu.Lock()
			defer b.mu.Unlock()
			if string(b.objects["repo/refs/latest"]) != peer {
				t.Fatal("lost peer reference")
			}
			for key := range b.objects {
				if strings.HasPrefix(key, "repo/refs/latest-") && strings.HasSuffix(key, p.LocalID) {
					t.Fatal("advertised rejected snapshot")
				}
			}
			if got, err := os.ReadFile(filepath.Join(data, "assets", "pending.txt")); err != nil || string(got) != "pending.txt" {
				t.Fatal("lost local edit", err)
			}
		})
	}
}
