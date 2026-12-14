package server

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/icha-senpai/note/inkwell/conf"
	"github.com/icha-senpai/note/inkwell/util"
	"golang.org/x/net/webdav"
)

func TestWebDAVBoundaryWindows(t *testing.T) {
	root := t.TempDir()
	oldWorkspace, oldData := util.WorkspaceDir, util.DataDir
	util.WorkspaceDir, util.DataDir = root, filepath.Join(root, "data")
	t.Cleanup(func() { util.WorkspaceDir, util.DataDir = oldWorkspace, oldData })
	const box = "20260101000000-abcdefg"
	const externalBox = "20260101000000-extboxa"
	encrypted := filepath.Join(util.DataDir, box)
	external := filepath.Join(root, "physical-box")
	for _, dir := range []string{filepath.Join(encrypted, ".scribli"), filepath.Join(external, ".scribli"), filepath.Join(root, "temp"), filepath.Join(util.DataDir, "ordinary")} {
		if err := os.MkdirAll(dir, 0700); err != nil {
			t.Fatal(err)
		}
	}
	boxConf := conf.NewBoxConf()
	boxConf.Encrypted = true
	data, err := json.Marshal(boxConf)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(encrypted, ".scribli", "conf.json"), data, 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(external, ".scribli", "conf.json"), data, 0600); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{filepath.Join(encrypted, "secret"), filepath.Join(external, "secret"), filepath.Join(root, "temp", "secret"), filepath.Join(util.DataDir, "ordinary", "file")} {
		if err := os.WriteFile(name, []byte("content"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	for _, link := range []struct{ name, target string }{
		{filepath.Join(root, "box-link"), encrypted},
		{filepath.Join(util.DataDir, externalBox), external},
		{filepath.Join(root, "external-box-link"), external},
		{filepath.Join(root, "temp-link"), filepath.Join(root, "temp")},
		{filepath.Join(root, "root-link"), root},
	} {
		if output, err := exec.Command("cmd", "/c", "mklink", "/J", link.name, link.target).CombinedOutput(); err != nil {
			t.Fatalf("create junction: %v: %s", err, output)
		}
	}
	fs := &encryptedBoxAwareWebdavFS{inner: webdav.Dir(root)}
	ctx := context.Background()
	for _, name := range []string{"temp/secret", "TEMP/secret", "../temp/secret", "temp-link/secret", "data/" + box + "/secret", "DATA/" + strings.ToUpper(box) + "/secret", "box-link/secret", "data/" + externalBox + "/secret", "external-box-link/secret", "physical-box/secret"} {
		if file, err := fs.OpenFile(ctx, name, os.O_RDONLY, 0); !errors.Is(err, os.ErrPermission) {
			if file != nil {
				file.Close()
			}
			t.Errorf("read %s: expected permission error, got %v", name, err)
		}
		if file, err := fs.OpenFile(ctx, name, os.O_CREATE|os.O_WRONLY, 0600); !errors.Is(err, os.ErrPermission) {
			if file != nil {
				file.Close()
			}
			t.Errorf("write %s: expected permission error, got %v", name, err)
		}
	}
	for _, name := range []string{"/", "data", "DATA", "root-link"} {
		if err := fs.RemoveAll(ctx, name); !errors.Is(err, os.ErrPermission) {
			t.Errorf("remove %s: expected permission error, got %v", name, err)
		}
		if err := fs.Rename(ctx, name, "moved"); !errors.Is(err, os.ErrPermission) {
			t.Errorf("rename %s: expected permission error, got %v", name, err)
		}
	}
	handler := &webdav.Handler{Prefix: "/webdav/", FileSystem: fs, LockSystem: webdav.NewMemLS()}
	for _, name := range []string{"TEMP/secret", "temp-link/secret", "DATA/" + strings.ToUpper(box) + "/secret", "box-link/secret", "external-box-link/secret", "physical-box/secret"} {
		for _, method := range []string{http.MethodGet, http.MethodPut} {
			r := httptest.NewRequest(method, "http://localhost/webdav/"+name, strings.NewReader("updated"))
			w := httptest.NewRecorder()
			handler.ServeHTTP(w, r)
			if w.Code >= 200 && w.Code < 300 {
				t.Errorf("protected %s %s returned %d", method, name, w.Code)
			}
		}
	}
	t.Run("short-name", func(t *testing.T) {
		output, err := exec.Command("cmd", "/c", fmt.Sprintf("for %%I in (\"%s\") do @echo %%~sI", encrypted)).Output()
		if err != nil {
			t.Fatalf("get short name: %v", err)
		}
		short := filepath.Base(strings.TrimSpace(string(output)))
		if !strings.Contains(short, "~") {
			t.Skip("8.3 names unavailable for fixture")
		}
		if file, err := fs.OpenFile(ctx, "data/"+short+"/secret", os.O_RDONLY, 0); !errors.Is(err, os.ErrPermission) {
			if file != nil {
				file.Close()
			}
			t.Errorf("short-name read: expected permission error, got %v", err)
		}
	})
	for _, method := range []string{http.MethodGet, http.MethodPut, http.MethodDelete} {
		r := httptest.NewRequest(method, "http://localhost/webdav/data/ordinary/file", strings.NewReader("updated"))
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		if w.Code < 200 || w.Code >= 300 {
			t.Errorf("normal %s returned %d: %s", method, w.Code, w.Body.String())
		}
	}
}

func TestWebDAVBoundaryClassificationFailure(t *testing.T) {
	root := t.TempDir()
	oldWorkspace, oldData := util.WorkspaceDir, util.DataDir
	util.WorkspaceDir, util.DataDir = root, filepath.Join(root, "data")
	t.Cleanup(func() { util.WorkspaceDir, util.DataDir = oldWorkspace, oldData })
	const plain = "20260101000000-plainab"
	const bad = "20260101000000-invalid"
	const missing = "20260101000000-missing"
	const null = "20260101000000-nullcfg"
	for _, dir := range []string{"ordinary", filepath.Join(plain, ".scribli"), filepath.Join(bad, ".scribli"), missing, filepath.Join(null, ".scribli")} {
		if err := os.MkdirAll(filepath.Join(util.DataDir, dir), 0700); err != nil {
			t.Fatal(err)
		}
	}
	for name, data := range map[string]string{
		filepath.Join(util.DataDir, plain, ".scribli", "conf.json"): `{"encrypted":false}`,
		filepath.Join(util.DataDir, bad, ".scribli", "conf.json"):   `{broken`,
		filepath.Join(util.DataDir, null, ".scribli", "conf.json"):  `null`,
		filepath.Join(util.DataDir, "ordinary", "file"):             "ordinary",
		filepath.Join(util.DataDir, plain, "file"):                  "plain",
		filepath.Join(util.DataDir, bad, "file"):                    "secret",
		filepath.Join(util.DataDir, missing, "file"):                "unknown",
		filepath.Join(util.DataDir, null, "file"):                   "unknown",
	} {
		if err := os.WriteFile(name, []byte(data), 0600); err != nil {
			t.Fatal(err)
		}
	}
	fs := &encryptedBoxAwareWebdavFS{inner: webdav.Dir(root)}
	ctx := context.Background()
	for _, name := range []string{"data/ordinary/file", "data/" + plain + "/file"} {
		file, err := fs.OpenFile(ctx, name, os.O_RDONLY, 0)
		if err != nil {
			t.Errorf("known plain path %s denied: %v", name, err)
		} else {
			file.Close()
		}
	}
	for _, id := range []string{bad, missing, null} {
		if file, err := fs.OpenFile(ctx, "data/"+id+"/file", os.O_RDONLY, 0); !errors.Is(err, os.ErrPermission) {
			if file != nil {
				file.Close()
			}
			t.Errorf("unknown notebook %s must fail closed: %v", id, err)
		}
	}
	handler := &webdav.Handler{Prefix: "/webdav/", FileSystem: fs, LockSystem: webdav.NewMemLS()}
	for _, method := range []string{http.MethodGet, http.MethodPut, http.MethodDelete} {
		r := httptest.NewRequest(method, "http://localhost/webdav/data/"+plain+"/file", strings.NewReader("updated"))
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		if w.Code < 200 || w.Code >= 300 {
			t.Errorf("known plain notebook %s returned %d: %s", method, w.Code, w.Body.String())
		}
	}
	fs.readDir = func(string) ([]os.DirEntry, error) { return nil, os.ErrPermission }
	if file, err := fs.OpenFile(ctx, "data/ordinary/file", os.O_RDONLY, 0); !errors.Is(err, os.ErrPermission) {
		if file != nil {
			file.Close()
		}
		t.Errorf("directory classification failure must fail closed: %v", err)
	}
	fs.readDir = nil
	fs.stat = func(string) (os.FileInfo, error) { return nil, os.ErrPermission }
	if file, err := fs.OpenFile(ctx, "data/ordinary/file", os.O_RDONLY, 0); !errors.Is(err, os.ErrPermission) {
		if file != nil {
			file.Close()
		}
		t.Errorf("entry identity failure must fail closed: %v", err)
	}
}
