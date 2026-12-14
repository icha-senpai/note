package api

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/icha-senpai/note/inkwell/conf"
	"github.com/icha-senpai/note/inkwell/model"
	"github.com/icha-senpai/note/inkwell/util"
)

type annotationTestResult struct {
	Code int            `json:"code"`
	Msg  string         `json:"msg"`
	Data map[string]any `json:"data"`
}

func annotationTestRequest(t *testing.T, router *gin.Engine, endpoint string, arg map[string]any) annotationTestResult {
	t.Helper()
	body, err := json.Marshal(arg)
	if err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(http.MethodPost, endpoint, bytes.NewReader(body))
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	var result annotationTestResult
	if err := json.Unmarshal(rec.Body.Bytes(), &result); err != nil {
		t.Fatalf("invalid response %s: %v", rec.Body.String(), err)
	}
	return result
}

func annotationTestSetup(t *testing.T) (*gin.Engine, string) {
	t.Helper()
	root := t.TempDir()
	oldWorkspace, oldData, oldTemp, oldHistory, oldReadOnly, oldConf := util.WorkspaceDir, util.DataDir, util.TempDir, util.HistoryDir, util.ReadOnly, model.Conf
	util.WorkspaceDir, util.DataDir = root, filepath.Join(root, "data")
	util.TempDir, util.HistoryDir = filepath.Join(root, "temp"), filepath.Join(root, "history")
	util.ReadOnly = true
	model.Conf = model.NewAppConf()
	model.Conf.Sync = conf.NewSync()
	model.Conf.NotebookCrypto = conf.NewNotebookCrypto()
	model.Conf.FileTree = conf.NewFileTree()
	model.Conf.Editor = conf.NewEditor()
	model.Conf.Search = conf.NewSearch()
	for _, dir := range []string{util.DataDir, util.TempDir, util.HistoryDir, filepath.Join(util.DataDir, "assets")} {
		if err := os.MkdirAll(dir, 0700); err != nil {
			t.Fatal(err)
		}
	}
	pdf := filepath.Join(util.DataDir, "assets", "test.pdf")
	if err := os.WriteFile(pdf, []byte("pdf"), 0600); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		util.WorkspaceDir, util.DataDir, util.TempDir, util.HistoryDir, util.ReadOnly, model.Conf = oldWorkspace, oldData, oldTemp, oldHistory, oldReadOnly, oldConf
	})
	router := gin.New()
	router.POST("/set", setFileAnnotation)
	router.POST("/get", getFileAnnotation)
	return router, pdf
}

func TestAnnotationConcurrentAdds(t *testing.T) {
	router, pdf := annotationTestSetup(t)
	const count = 12
	var wg sync.WaitGroup
	for i := 0; i < count; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			data, err := json.Marshal(map[string]any{string(rune('a' + i)): map[string]any{"value": i}})
			if err != nil {
				t.Error(err)
				return
			}
			body, err := json.Marshal(map[string]any{"path": "assets/test.pdf.sya", "baseData": "{}", "data": string(data)})
			if err != nil {
				t.Error(err)
				return
			}
			req := httptest.NewRequest(http.MethodPost, "/set", bytes.NewReader(body))
			rec := httptest.NewRecorder()
			router.ServeHTTP(rec, req)
			var got annotationTestResult
			if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
				t.Error(err)
				return
			}
			if got.Code != 0 {
				t.Errorf("addition %d: %+v", i, got)
			}
		}(i)
	}
	wg.Wait()
	data, err := os.ReadFile(pdf + ".sya")
	if err != nil {
		t.Fatal(err)
	}
	annotations, err := parseFileAnnotations(string(data))
	if err != nil || len(annotations) != count {
		t.Fatalf("concurrent additions: %d, %v", len(annotations), err)
	}
}

func TestAnnotationMergeAPI(t *testing.T) {
	router, pdf := annotationTestSetup(t)
	sidecar := pdf + ".sya"
	path := "assets/test.pdf.sya"
	get := func() annotationTestResult {
		return annotationTestRequest(t, router, "/get", map[string]any{"path": path})
	}
	set := func(base, data string) annotationTestResult {
		return annotationTestRequest(t, router, "/set", map[string]any{"path": path, "baseData": base, "data": data})
	}
	if got := get(); got.Code != 1 {
		t.Fatalf("missing sidecar: %+v", got)
	}
	first := `{"a":{"value":"first","extra":{"big":9007199254740993}}}`
	second := `{"b":{"value":"second"}}`
	for _, data := range []string{first, second} {
		if got := set("{}", data); got.Code != 0 {
			t.Fatalf("independent addition: %+v", got)
		}
	}
	stored, err := os.ReadFile(sidecar)
	if err != nil || !strings.Contains(string(stored), "9007199254740993") || !strings.Contains(string(stored), `"b"`) {
		t.Fatalf("merged raw data: %s, %v", stored, err)
	}
	if got := set(first, `{"a":{"value":"edited"}}`); got.Code != 0 {
		t.Fatalf("unchanged base edit: %+v", got)
	}
	before, _ := os.ReadFile(sidecar)
	if got := set(first, `{"a":{"value":"other"}}`); got.Code == 0 || !strings.Contains(got.Msg, "conflict") {
		t.Fatalf("same-ID conflict: %+v", got)
	}
	after, _ := os.ReadFile(sidecar)
	if !bytes.Equal(before, after) {
		t.Fatal("conflict changed sidecar")
	}
	if got := set(first, `{"a":{"value":"edited"}}`); got.Code != 0 {
		t.Fatalf("idempotent desired: %+v", got)
	}
	edited := `{"a":{"value":"edited"}}`
	if got := set(edited, "{}"); got.Code != 0 {
		t.Fatalf("deletion with remote addition: %+v", got)
	}
	after, _ = os.ReadFile(sidecar)
	if strings.Contains(string(after), `"a"`) || !strings.Contains(string(after), `"b"`) {
		t.Fatalf("deletion did not preserve remote addition: %s", after)
	}
	if got := set(edited, `{"a":{"value":"local"}}`); got.Code == 0 || !strings.Contains(got.Msg, "conflict") {
		t.Fatalf("remote deletion vs edit: %+v", got)
	}
	before, _ = os.ReadFile(sidecar)
	for _, data := range []string{"null", "[]", `"scalar"`, `{"a":null}`, `{"a":[]}`, `{"a":1}`, `{broken`} {
		if got := set("{}", data); got.Code == 0 {
			t.Errorf("accepted malformed desired %s", data)
		}
	}
	for _, base := range []string{"null", "[]", `{"a":null}`, `{broken`} {
		if got := set(base, "{}"); got.Code == 0 {
			t.Errorf("accepted malformed base %s", base)
		}
	}
	if got := annotationTestRequest(t, router, "/set", map[string]any{"path": path, "data": 9}); got.Code == 0 {
		t.Error("accepted non-string data")
	}
	for _, arg := range []map[string]any{
		{"path": path, "data": "{}", "baseData": nil},
		{"path": path, "data": "{}", "baseData": 9},
		{"path": 9, "data": "{}"},
		{"data": "{}"},
	} {
		if got := annotationTestRequest(t, router, "/set", arg); got.Code == 0 {
			t.Errorf("accepted invalid arguments: %v", arg)
		}
	}
	if got := annotationTestRequest(t, router, "/get", map[string]any{"path": 9}); got.Code == 0 {
		t.Error("accepted non-string get path")
	}
	if got := annotationTestRequest(t, router, "/set", map[string]any{"path": "assets/../../outside.pdf.sya", "data": "{}"}); got.Code == 0 {
		t.Error("accepted traversal outside assets")
	}
	after, _ = os.ReadFile(sidecar)
	if !bytes.Equal(before, after) {
		t.Fatal("invalid requests modified sidecar")
	}
	if err := os.WriteFile(sidecar, []byte("null"), 0600); err != nil {
		t.Fatal(err)
	}
	if got := set("{}", second); got.Code == 0 {
		t.Fatal("accepted malformed current data")
	}
	after, _ = os.ReadFile(sidecar)
	if string(after) != "null" {
		t.Fatalf("malformed current data changed: %s", after)
	}
	legacy := annotationTestRequest(t, router, "/set", map[string]any{"path": path, "data": first})
	if legacy.Code != 0 {
		t.Fatalf("legacy last-writer-wins: %+v", legacy)
	}
	if got := set(`{"a":{"extra":{"big":9007199254740992},"value":"first"}}`, `{"a":{"value":"changed"}}`); got.Code == 0 {
		t.Fatal("large numeric metadata was rounded during comparison")
	}
	if got := set(`{"a":{"extra":{"big":9007199254740993},"value":"first"}}`, first); got.Code != 0 {
		t.Fatalf("object key order should not conflict: %+v", got)
	}
	if got := get(); got.Code != 0 || !strings.Contains(got.Data["data"].(string), "9007199254740993") {
		t.Fatalf("get plaintext: %+v", got)
	}
	if got := set(first, "{}"); got.Code != 0 {
		t.Fatalf("delete: %+v", got)
	}
	if got := set("{}", "{}"); got.Code != 0 {
		t.Fatalf("missing sidecar delete: %+v", got)
	}
	if b, err := os.ReadFile(pdf); err != nil || string(b) != "pdf" {
		t.Fatalf("PDF changed: %q, %v", b, err)
	}
}

func TestAnnotationIOFailures(t *testing.T) {
	router, pdf := annotationTestSetup(t)
	sidecar := pdf + ".sya"
	if err := os.Mkdir(sidecar, 0700); err != nil {
		t.Fatal(err)
	}
	marker := filepath.Join(sidecar, "keep")
	if err := os.WriteFile(marker, []byte("untouched"), 0600); err != nil {
		t.Fatal(err)
	}
	path := "assets/test.pdf.sya"
	for _, request := range []struct {
		endpoint string
		arg      map[string]any
	}{
		{"/get", map[string]any{"path": path}},
		{"/set", map[string]any{"path": path, "baseData": "{}", "data": `{"a":{}}`}},
		{"/set", map[string]any{"path": path, "data": `{"a":{}}`}},
		{"/set", map[string]any{"path": path, "data": `{}`}},
	} {
		if got := annotationTestRequest(t, router, request.endpoint, request.arg); got.Code == 0 {
			t.Errorf("I/O failure returned success for %s: %+v", request.endpoint, got)
		}
		if data, err := os.ReadFile(marker); err != nil || string(data) != "untouched" {
			t.Fatalf("I/O failure changed data: %q, %v", data, err)
		}
	}
	if data, err := os.ReadFile(pdf); err != nil || string(data) != "pdf" {
		t.Fatalf("I/O failure changed PDF: %q, %v", data, err)
	}
}

func TestAnnotationEncryptedAPI(t *testing.T) {
	router, _ := annotationTestSetup(t)
	const password = "isolated-test-password"
	const boxID = "20260101000000-abcdefg"
	if err := model.EnableEncryptedNotebook(password); err != nil {
		t.Fatal(err)
	}
	kek := util.DeriveKey(password, model.Conf.NotebookCrypto.MasterSalt, model.Conf.NotebookCrypto.KDFParams)
	crypt, _, err := model.WrapNewDEK(boxID, kek)
	if err != nil {
		t.Fatal(err)
	}
	boxConf := conf.NewBoxConf()
	boxConf.Encrypted, boxConf.BoxCrypt = true, crypt
	box := &model.Box{ID: boxID}
	if err = box.SaveConf(boxConf); err != nil {
		t.Fatal(err)
	}
	if err = model.UnlockBox(boxID, password, crypt); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { model.LockBox(boxID) })
	assetDir := filepath.Join(util.DataDir, boxID, "assets")
	if err = os.MkdirAll(assetDir, 0700); err != nil {
		t.Fatal(err)
	}
	pdf := filepath.Join(assetDir, "secret.pdf")
	if err = os.WriteFile(pdf, []byte("pdf"), 0600); err != nil {
		t.Fatal(err)
	}
	path := "assets/secret.pdf.sya?box=" + boxID
	data := `{"a":{"content":"private","unknown":9007199254740993}}`
	args := map[string]any{"path": path, "baseData": "{}", "data": data}
	if got := annotationTestRequest(t, router, "/set", args); got.Code != 0 {
		t.Fatalf("encrypted set: %+v", got)
	}
	cipher, err := os.ReadFile(pdf + ".sya")
	if err != nil || bytes.Contains(cipher, []byte("private")) {
		t.Fatalf("sidecar is not encrypted: %v", err)
	}
	if got := annotationTestRequest(t, router, "/get", map[string]any{"path": path}); got.Code != 0 || !strings.Contains(got.Data["data"].(string), "private") {
		t.Fatalf("encrypted get: %+v", got)
	}
	tampered := append([]byte(nil), cipher...)
	tampered[len(tampered)-1] ^= 1
	if err := os.WriteFile(pdf+".sya", tampered, 0600); err != nil {
		t.Fatal(err)
	}
	if got := annotationTestRequest(t, router, "/set", args); got.Code == 0 {
		t.Fatal("accepted corrupted ciphertext")
	}
	if after, err := os.ReadFile(pdf + ".sya"); err != nil || !bytes.Equal(tampered, after) {
		t.Fatalf("decryption error changed ciphertext: %v", err)
	}
	if got := annotationTestRequest(t, router, "/get", map[string]any{"path": path}); got.Code == 0 {
		t.Fatal("read accepted corrupted ciphertext")
	}
	if err := os.WriteFile(pdf+".sya", cipher, 0600); err != nil {
		t.Fatal(err)
	}
	model.LockBox(boxID)
	if got := annotationTestRequest(t, router, "/set", args); got.Code == 0 {
		t.Fatal("locked encrypted notebook accepted write")
	}
	if got := annotationTestRequest(t, router, "/set", map[string]any{"path": path, "data": "{}"}); got.Code == 0 {
		t.Fatal("locked encrypted notebook accepted legacy deletion")
	}
	if got := annotationTestRequest(t, router, "/get", map[string]any{"path": path}); got.Code == 0 {
		t.Fatal("locked encrypted notebook accepted read")
	}
	after, err := os.ReadFile(pdf + ".sya")
	if err != nil || !bytes.Equal(cipher, after) {
		t.Fatalf("locked write changed ciphertext: %v", err)
	}
}
