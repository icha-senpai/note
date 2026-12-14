package api

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/icha-senpai/note/inkwell/conf"
	"github.com/icha-senpai/note/inkwell/model"
	"github.com/icha-senpai/note/inkwell/util"
)

func TestPhaseBRestoreAdmissionAfterAuthAndRole(t *testing.T) {
	gin.SetMode(gin.TestMode)
	oldConf := model.Conf
	model.Conf = &model.AppConf{Api: &conf.API{Token: "phase-b-test"}}
	defer func() { model.Conf = oldConf }()
	router := &restoreAdmissionRouter{Engine: gin.New()}
	handler := func(c *gin.Context) { c.Status(http.StatusNoContent) }
	router.Handle("POST", "/api/test/read", model.CheckAuth, handler)
	router.Handle("POST", "/api/test/write", model.CheckAuth, model.CheckAdminRole, model.CheckReadonly, handler)
	router.Handle("POST", "/api/repo/getWorkspaceRestoreState", model.CheckAuth, handler)
	router.Handle("POST", "/api/repo/checkoutRepo", model.CheckAuth, model.CheckAdminRole, handler)
	router.Any("/plugin/private", model.CheckAuth, handler)
	run, err := util.BeginWorkspaceRestore(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	defer run.Finish(false)
	if err = run.LockWrites(context.Background()); err != nil {
		t.Fatal(err)
	}
	request := func(method, path, token string, reader bool) int {
		req := httptest.NewRequest(method, path, nil)
		req.Header.Set("Authorization", "Token "+token)
		rec := httptest.NewRecorder()
		if !reader {
			router.ServeHTTP(rec, req)
		} else {
			context, _ := gin.CreateTestContext(rec)
			context.Request = req
			context.Set(model.RoleContextKey, model.RoleReader)
			for _, handler := range restoreHandlers([]gin.HandlerFunc{model.CheckAuth, model.CheckAdminRole, handler}) {
				handler(context)
				if context.IsAborted() {
					break
				}
			}
		}
		return rec.Code
	}
	for _, path := range []string{"/api/test/read", "/api/test/write", "/plugin/private"} {
		if got := request("POST", path, "phase-b-test", false); got != http.StatusLocked {
			t.Errorf("%s status = %d", path, got)
		}
		if got := request("POST", path, "wrong", false); got != http.StatusUnauthorized {
			t.Errorf("%s unauthorized status = %d", path, got)
		}
	}
	if got := request("POST", "/api/test/write", "", true); got != http.StatusForbidden {
		t.Errorf("reader status = %d", got)
	}
	for _, path := range []string{"/api/repo/getWorkspaceRestoreState", "/api/repo/checkoutRepo"} {
		if got := request("POST", path, "phase-b-test", false); got != http.StatusNoContent {
			t.Errorf("control %s status = %d", path, got)
		}
	}
}

func TestPhaseBEpochHTTPAfterRestore(t *testing.T) {
	gin.SetMode(gin.TestMode)
	oldConf := model.Conf
	model.Conf = &model.AppConf{Api: &conf.API{Token: "phase-b-test"}}
	defer func() { model.Conf = oldConf }()
	router := &restoreAdmissionRouter{Engine: gin.New()}
	calls := 0
	handler := func(c *gin.Context) { calls++; c.Status(http.StatusNoContent) }
	router.Handle("POST", "/api/test/save", model.CheckAuth, model.CheckAdminRole, handler)
	router.Handle("POST", "/upload", model.CheckAuth, model.CheckAdminRole, handler)
	router.Handle("POST", "/api/repo/checkoutRepo", model.CheckAuth, model.CheckAdminRole, checkoutRepo)
	router.Handle("POST", "/api/repo/rollbackRepoSnapshotFile", model.CheckAuth, model.CheckAdminRole, rollbackRepoSnapshotFile)
	epoch := util.WorkspaceEpoch()
	run, err := util.BeginWorkspaceRestore(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if err = run.LockWrites(context.Background()); err != nil {
		t.Fatal(err)
	}
	run.MarkChanged()
	run.Finish(false)
	call := func(path, token, value string) *httptest.ResponseRecorder {
		req := httptest.NewRequest("POST", path, bytes.NewBufferString(`{"id":"invalid"}`))
		req.Header.Set("Authorization", "Token "+token)
		req.Header.Set("X-Scribli-Workspace-Epoch", value)
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		return rec
	}
	for _, path := range []string{"/api/test/save", "/upload", "/api/repo/checkoutRepo", "/api/repo/rollbackRepoSnapshotFile"} {
		result := call(path, "phase-b-test", epoch)
		var body struct {
			Code int            `json:"code"`
			Data map[string]any `json:"data"`
		}
		if err := json.Unmarshal(result.Body.Bytes(), &body); err != nil || result.Code != http.StatusConflict || body.Code != -1 || body.Data["workspaceEpochMismatch"] != true {
			t.Errorf("%s stale = %d %s (%v)", path, result.Code, result.Body.String(), err)
		}
		if got := call(path, "wrong", epoch).Code; got != http.StatusUnauthorized {
			t.Errorf("%s auth precedence = %d", path, got)
		}
	}
	if calls != 0 {
		t.Fatalf("stale handler executed %d times", calls)
	}
	for _, value := range []string{"", util.WorkspaceEpoch()} {
		if got := call("/api/test/save", "phase-b-test", value).Code; got != http.StatusNoContent {
			t.Errorf("current/legacy request = %d", got)
		}
	}
	if _, err := util.BeginWorkspaceRestoreAtEpoch(context.Background(), epoch); !errors.Is(err, util.ErrWorkspaceEpochChanged) {
		t.Fatal("stale restore started")
	}
}
