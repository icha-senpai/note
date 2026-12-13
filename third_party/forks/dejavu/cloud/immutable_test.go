package cloud

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"

	dav "golang.org/x/net/webdav"
)

func TestImmutableUpload(t *testing.T) {
	local := NewLocal(&BaseCloud{Conf: &Conf{Local: &ConfLocal{Endpoint: t.TempDir()}}})
	web := phaseAWebDAVClient(t, &dav.Handler{FileSystem: dav.Dir(t.TempDir()), LockSystem: dav.NewMemLS()})
	for name, backend := range map[string]Cloud{"folder": local, "dav": web} {
		t.Run(name, func(t *testing.T) {
			for _, value := range []string{"original", "replacement"} {
				if _, err := backend.UploadBytes("objects/abc", []byte(value), false); err != nil {
					t.Fatal(err)
				}
			}
			if data, err := backend.DownloadObject("objects/abc"); err != nil || string(data) != "original" {
				t.Fatalf("existing object changed: %s, %v", data, err)
			}
		})
	}
}

func TestS3ConditionalWrites(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == "HEAD" {
			w.Header().Set("Content-Length", "8")
			return
		}
		if r.Header.Get("If-None-Match") != "*" && r.Header.Get("If-Match") != `"old"` {
			t.Error("unconditional write")
		}
		w.WriteHeader(http.StatusPreconditionFailed)
	}))
	defer server.Close()
	s3 := NewS3(&BaseCloud{Conf: &Conf{S3: &ConfS3{Endpoint: server.URL, Region: "us-east-1", Bucket: "test", PathStyle: true, Timeout: 5, AccessKey: "test", SecretKey: "test"}}}, server.Client())
	if n, err := s3.UploadBytes("objects/abc", []byte("new"), false); err != nil || n != 0 {
		t.Fatalf("immutable upload: %d %v", n, err)
	}
	if _, err := s3.UploadBytesIfUnchanged("refs/latest", []byte("new"), `"old"`, true); !errors.Is(err, ErrCloudObjectChanged) {
		t.Fatalf("stale ETag: %v", err)
	}
}
