package api

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/icha-senpai/note/inkwell/conf"
	"github.com/icha-senpai/note/inkwell/model"
	"github.com/icha-senpai/note/inkwell/util"
	"github.com/icha-senpai/note/third_party/forks/dejavu"
	"github.com/icha-senpai/note/third_party/forks/dejavu/entity"
	"github.com/icha-senpai/note/third_party/forks/eventbus"
)

type phaseCTransport struct{ calls atomic.Int64 }

func (s *phaseCTransport) RoundTrip(*http.Request) (*http.Response, error) {
	s.calls.Add(1)
	return nil, errors.New("unexpected network request")
}

func TestPhaseCRepoEndpointsLocalCompatibility(t *testing.T) {
	if os.Getenv("SCRIBLI_PHASE_C_API_CHILD") != "1" {
		command := exec.Command(os.Args[0], "-test.run=^TestPhaseCRepoEndpointsLocalCompatibility$", "-test.v")
		command.Env = append(os.Environ(), "SCRIBLI_PHASE_C_API_CHILD=1")
		output, err := command.CombinedOutput()
		if err != nil {
			t.Fatalf("isolated API fixture: %v\n%s", err, output)
		}
		t.Log(string(output))
		return
	}
	gin.SetMode(gin.TestMode)
	root := t.TempDir()
	util.WorkspaceDir = root
	util.DataDir = filepath.Join(root, "data")
	util.RepoDir = filepath.Join(root, "repo")
	util.HistoryDir = filepath.Join(root, "history")
	util.TempDir = filepath.Join(root, "temp")
	for _, dir := range []string{util.DataDir, util.TempDir} {
		if err := os.MkdirAll(dir, 0755); err != nil {
			t.Fatal(err)
		}
	}
	model.Conf = model.NewAppConf()
	model.Conf.Repo = conf.NewRepo()
	model.Conf.Repo.Key = bytes.Repeat([]byte{4}, 32)
	model.Conf.Editor = conf.NewEditor()
	model.Conf.System = &conf.System{ID: "local", Name: "test", OS: "windows"}
	model.Conf.Sync = conf.NewSync()
	model.Conf.Sync.Provider = conf.ProviderDisabled
	util.Langs["en"] = map[int]string{349: "Choose valid dates with the start date on or before the end date."}
	spy := &phaseCTransport{}
	http.DefaultTransport = spy
	if err := os.WriteFile(filepath.Join(util.DataDir, "O'Brien.txt"), []byte("draft"), 0644); err != nil {
		t.Fatal(err)
	}
	repo, err := dejavu.NewRepo(util.DataDir, util.RepoDir, util.HistoryDir, util.TempDir,
		"local", "test", "windows", model.Conf.Repo.Key, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	index, err := repo.IndexWithOptions("fixture", true, map[string]any{eventbus.CtxPushMsg: eventbus.CtxPushMsgToNone}, dejavu.IndexOptions{FullCheck: true})
	if err != nil {
		t.Fatal(err)
	}
	tagDir := filepath.Join(util.RepoDir, "refs", "tags")
	if err = os.MkdirAll(tagDir, 0755); err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(filepath.Join(tagDir, "one"), []byte(index.ID), 0644); err != nil {
		t.Fatal(err)
	}
	call := func(handler gin.HandlerFunc, body string) (int, map[string]any) {
		t.Helper()
		rec := httptest.NewRecorder()
		context, _ := gin.CreateTestContext(rec)
		context.Request = httptest.NewRequest(http.MethodPost, "/api/repo/test", strings.NewReader(body))
		context.Request.Header.Set("Content-Type", "application/json")
		handler(context)
		var response struct {
			Code int            `json:"code"`
			Msg  string         `json:"msg"`
			Data map[string]any `json:"data"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &response); err != nil {
			t.Fatalf("invalid API result: %s: %v", rec.Body.String(), err)
		}
		return response.Code, response.Data
	}
	today := time.UnixMilli(index.Created).In(time.Local).Format("2006-01-02")
	cases := []struct {
		name    string
		handler gin.HandlerFunc
		body    string
		key     string
		want    int
	}{
		{"list omitted", getRepoSnapshots, `{"page":1}`, "snapshots", 1},
		{"list included", getRepoSnapshots, fmt.Sprintf(`{"page":1,"startDate":%q,"endDate":%q}`, today, today), "snapshots", 1},
		{"list excluded", getRepoSnapshots, `{"page":1,"startDate":"9999-01-01"}`, "snapshots", 0},
		{"search omitted", searchRepoFile, `{"page":1,"keyword":"o'brien"}`, "files", 1},
		{"search included", searchRepoFile, fmt.Sprintf(`{"page":1,"keyword":"o'brien","startDate":%q}`, today), "files", 1},
		{"search excluded", searchRepoFile, `{"page":1,"keyword":"o'brien","startDate":"9999-01-01"}`, "files", 0},
		{"tag empty body", getRepoTagSnapshots, "", "snapshots", 1},
		{"tag empty object", getRepoTagSnapshots, `{}`, "snapshots", 1},
		{"tag included", getRepoTagSnapshots, fmt.Sprintf(`{"endDate":%q}`, today), "snapshots", 1},
		{"tag excluded", getRepoTagSnapshots, `{"startDate":"9999-01-01"}`, "snapshots", 0},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			code, data := call(tc.handler, tc.body)
			items, ok := data[tc.key].([]any)
			if code != 0 || !ok || len(items) != tc.want {
				t.Fatalf("result code=%d data=%v", code, data)
			}
			if tc.handler != nil && tc.key == "snapshots" && strings.HasPrefix(tc.name, "tag") && data["totalCount"] != float64(tc.want) {
				t.Fatalf("tag count = %v", data["totalCount"])
			}
		})
	}
	bad := []struct {
		handler gin.HandlerFunc
		body    string
	}{
		{getRepoSnapshots, `{"page":0}`}, {getRepoSnapshots, `{"page":-1}`},
		{getRepoSnapshots, `{"page":1.5}`}, {getRepoSnapshots, `{"page":1e30}`},
		{getRepoSnapshots, `{"page":"1"}`},
		{getRepoSnapshots, `{"page":1,"startDate":null}`},
		{getRepoSnapshots, `{"page":1,"startDate":123}`},
		{getRepoSnapshots, `{"page":1,"startDate":"2026-02-29"}`},
		{getRepoSnapshots, `{"page":1,"startDate":"2026-3-08"}`},
		{getRepoSnapshots, `{"page":1,"startDate":"2026-03-09","endDate":"2026-03-08"}`},
		{searchRepoFile, `{"page":1,"keyword":"x","endDate":false}`},
		{searchRepoFile, `{"page":1.1,"keyword":"x"}`},
		{getRepoTagSnapshots, `{"startDate":false}`},
		{getRepoTagSnapshots, `{"startDate":`},
		{getRepoTagSnapshots, `null`},
	}
	for _, tc := range bad {
		if code, _ := call(tc.handler, tc.body); code == 0 {
			t.Errorf("invalid request accepted: %s", tc.body)
		}
	}
	if snapshots, _, _, err := model.GetRepoSnapshots(1); err != nil || len(snapshots) != 1 {
		t.Fatalf("legacy list wrapper: %v %v", snapshots, err)
	}
	if files, _, _, err := model.SearchRepoFile("o'brien", 1); err != nil || len(files) != 1 {
		t.Fatalf("legacy search wrapper: %v %v", files, err)
	}
	if tags, err := model.GetTagSnapshots(); err != nil || len(tags) != 1 {
		t.Fatalf("legacy tag wrapper: %v %v", tags, err)
	}
	store, err := dejavu.NewStore(util.RepoDir, model.Conf.Repo.Key)
	if err != nil {
		t.Fatal(err)
	}
	missingTitleID := "20260308000000-abcdefg"
	file := entity.NewFile("/"+missingTitleID+".sy", 1, time.Now().UnixMilli())
	file.Chunks = []string{strings.Repeat("c", 40)}
	if err = store.PutFile(file); err != nil {
		t.Fatal(err)
	}
	if err = store.PutIndex(&entity.Index{ID: strings.Repeat("a", 40), Created: time.Now().UnixMilli(), Files: []string{file.ID}}); err != nil {
		t.Fatal(err)
	}
	if code, _ := call(searchRepoFile, fmt.Sprintf(`{"page":1,"keyword":%q}`, missingTitleID)); code == 0 {
		t.Fatal("search API ignored the missing snapshot title chunk")
	}
	if spy.calls.Load() != 0 || model.Conf.Sync.Provider != conf.ProviderDisabled {
		t.Fatalf("provider zero used network or changed provider: calls=%d provider=%d", spy.calls.Load(), model.Conf.Sync.Provider)
	}
}
