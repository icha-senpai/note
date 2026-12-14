// Scribli - Refactor your thinking
// Copyright (c) 2020-present, Scribli
//
// This program is free software: you can redistribute it and/or modify
// it under the terms of the GNU Affero General Public License as published by
// the Free Software Foundation, either version 3 of the License, or
// (at your option) any later version.
//
// This program is distributed in the hope that it will be useful,
// but WITHOUT ANY WARRANTY; without even the implied warranty of
// MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
// GNU Affero General Public License for more details.
//
// You should have received a copy of the GNU Affero General Public License
// along with this program.  If not, see <https://www.gnu.org/licenses/>.

package api

import (
	"crypto/subtle"
	"net/http"
	"os"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/icha-senpai/note/inkwell/model"
	"github.com/icha-senpai/note/inkwell/util"
	"github.com/icha-senpai/note/third_party/forks/gulu"
)

func searchHistory(c *gin.Context) {
	ret := gulu.Ret.NewResult()
	defer c.JSON(http.StatusOK, ret)

	arg, ok := util.JsonArg(c, ret)
	if !ok {
		return
	}

	var notebook, query, op string
	if !util.ParseJsonArgs(arg, ret,
		util.BindJsonArg("notebook", &notebook, false, false),
		util.BindJsonArg("query", &query, false, false),
		util.BindJsonArg("op", &op, false, false),
	) {
		return
	}
	typ := model.HistoryTypeDoc
	if nil != arg["type"] {
		typeVal, ok := util.ParseJsonArg[float64]("type", arg, ret, true, false)
		if !ok {
			return
		}
		typ = int(typeVal)
	}
	page := 1
	if nil != arg["page"] {
		pageVal, ok := util.ParseJsonArg[float64]("page", arg, ret, true, false)
		if !ok {
			return
		}
		page = int(pageVal)
	}
	histories, pageCount, totalCount := model.FullTextSearchHistory(query, notebook, op, typ, page)
	ret.Data = map[string]any{
		"histories":  histories,
		"pageCount":  pageCount,
		"totalCount": totalCount,
	}
}

func getHistoryItems(c *gin.Context) {
	ret := gulu.Ret.NewResult()
	defer c.JSON(http.StatusOK, ret)

	arg, ok := util.JsonArg(c, ret)
	if !ok {
		return
	}

	var created, notebook, query, op string
	if !util.ParseJsonArgs(arg, ret,
		util.BindJsonArg("created", &created, true, true),
		util.BindJsonArg("notebook", &notebook, false, false),
		util.BindJsonArg("query", &query, false, false),
		util.BindJsonArg("op", &op, false, false),
	) {
		return
	}
	typ := model.HistoryTypeDoc
	if nil != arg["type"] {
		typeVal, ok := util.ParseJsonArg[float64]("type", arg, ret, true, false)
		if !ok {
			return
		}
		typ = int(typeVal)
	}
	histories := model.FullTextSearchHistoryItems(created, query, notebook, op, typ)
	ret.Data = map[string]any{
		"items": histories,
	}
}

func reindexHistory(c *gin.Context) {
	ret := gulu.Ret.NewResult()
	defer c.JSON(http.StatusOK, ret)

	model.ReindexHistory()
}

func getNotebookHistory(c *gin.Context) {
	ret := gulu.Ret.NewResult()
	defer c.JSON(http.StatusOK, ret)

	histories, err := model.GetNotebookHistory()
	if err != nil {
		ret.Code = -1
		ret.Msg = err.Error()
		return
	}

	ret.Data = map[string]any{
		"histories": histories,
	}
}

func clearWorkspaceHistory(c *gin.Context) {
	ret := gulu.Ret.NewResult()
	defer c.JSON(http.StatusOK, ret)

	msgId := util.PushMsg(model.Conf.Language(100), 1000*60*15)
	time.Sleep(3 * time.Second)
	err := model.ClearWorkspaceHistory()
	if err != nil {
		ret.Code = -1
		ret.Msg = err.Error()
		return
	}
	util.PushUpdateMsg(msgId, model.Conf.Language(99), 1000*5)
}

var desktopBranchKey = func() string {
	key := os.Getenv("SCRIBLI_BRANCH_APPROVAL")
	_ = os.Unsetenv("SCRIBLI_BRANCH_APPROVAL")
	return key
}()

func localBranchApproval(c *gin.Context, key string) bool {
	if !model.IsLocalRequest(c) || c.GetHeader("Authorization") != "" || c.Query("token") != "" {
		return false
	}
	return key != "" && subtle.ConstantTimeCompare([]byte(key), []byte(c.GetHeader("X-Scribli-Branch-Approval"))) == 1
}

func documentBranches(action string) gin.HandlerFunc {
	return func(c *gin.Context) {
		ret := gulu.Ret.NewResult()
		defer c.JSON(http.StatusOK, ret)
		if action == "merge" && !localBranchApproval(c, desktopBranchKey) {
			ret.Code, ret.Msg = -1, "Review and accept the selection in the local Scribli window"
			return
		}
		var req model.BranchRequest
		if err := c.ShouldBindJSON(&req); err != nil {
			ret.Code, ret.Msg = -1, err.Error()
			return
		}
		req.Source = "http"
		if localBranchApproval(c, desktopBranchKey) {
			req.Source = "local-ui"
		}
		result, err := model.DocumentBranches(action, req)
		if err != nil {
			ret.Code, ret.Msg = -1, err.Error()
			return
		}
		ret.Data = result
	}
}

func diffDocVersions(c *gin.Context) {
	ret := gulu.Ret.NewResult()
	defer c.JSON(http.StatusOK, ret)
	arg, ok := util.JsonArg(c, ret)
	if !ok {
		return
	}
	var refs [2]model.DocVersionRef
	for i, side := range []string{"left", "right"} {
		fields, valid := util.ParseJsonArg[map[string]any](side, arg, ret, true, false)
		ref := &refs[i]
		if !valid || !util.ParseJsonArgs(fields, ret,
			util.BindJsonArg("type", &ref.Type, true, true),
			util.BindJsonArg("id", &ref.ID, false, false),
			util.BindJsonArg("path", &ref.Path, false, false),
			util.BindJsonArg("snapshot", &ref.Snapshot, false, false),
			util.BindJsonArg("notebook", &ref.Notebook, false, false),
		) {
			return
		}
	}
	result, err := model.DiffDocVersions(&refs[0], &refs[1])
	if err != nil {
		ret.Code = -1
		ret.Msg = err.Error()
		return
	}
	ret.Data = result
}

func getDocHistoryContent(c *gin.Context) {
	ret := gulu.Ret.NewResult()
	defer c.JSON(http.StatusOK, ret)

	arg, ok := util.JsonArg(c, ret)
	if !ok {
		return
	}

	var historyPath, keyword string
	if !util.ParseJsonArgs(arg, ret,
		util.BindJsonArg("historyPath", &historyPath, true, true),
		util.BindJsonArg("k", &keyword, false, false),
	) {
		return
	}
	highlight := true
	if nil != arg["highlight"] {
		highlightVal, ok := util.ParseJsonArg[bool]("highlight", arg, ret, true, false)
		if !ok {
			return
		}
		highlight = highlightVal
	}
	id, rootID, content, isLargeDoc, err := model.GetDocHistoryContent(historyPath, keyword, highlight)
	if err != nil {
		ret.Code = -1
		ret.Msg = err.Error()
		return
	}

	ret.Data = map[string]any{
		"id":         id,
		"rootID":     rootID,
		"content":    content,
		"isLargeDoc": isLargeDoc,
	}
}

func rollbackDocHistory(c *gin.Context) {
	ret := gulu.Ret.NewResult()
	defer c.JSON(http.StatusOK, ret)

	arg, ok := util.JsonArg(c, ret)
	if !ok {
		return
	}

	var historyPath string
	if !util.ParseJsonArgs(arg, ret,
		util.BindJsonArg("historyPath", &historyPath, true, true),
	) {
		return
	}
	err := model.RollbackDocHistory(historyPath)
	if err != nil {
		ret.Code = -1
		ret.Msg = err.Error()
		return
	}
}

func rollbackAssetsHistory(c *gin.Context) {
	ret := gulu.Ret.NewResult()
	defer c.JSON(http.StatusOK, ret)

	arg, ok := util.JsonArg(c, ret)
	if !ok {
		return
	}

	var historyPath string
	if !util.ParseJsonArgs(arg, ret, util.BindJsonArg("historyPath", &historyPath, true, true)) {
		return
	}
	err := model.RollbackAssetsHistory(historyPath)
	if err != nil {
		ret.Code = -1
		ret.Msg = err.Error()
		return
	}
}

func rollbackNotebookHistory(c *gin.Context) {
	ret := gulu.Ret.NewResult()
	defer c.JSON(http.StatusOK, ret)

	arg, ok := util.JsonArg(c, ret)
	if !ok {
		return
	}

	var historyPath string
	if !util.ParseJsonArgs(arg, ret, util.BindJsonArg("historyPath", &historyPath, true, true)) {
		return
	}
	var err error
	if c.FullPath() == "/api/history/previewNotebookRestore" {
		ret.Data, err = model.PreviewNotebookRestore(historyPath)
	} else {
		plan, _ := arg["plan"].(string)
		ret.Data, err = model.RestoreNotebookHistory(historyPath, plan)
	}
	if err != nil {
		ret.Code = -1
		ret.Msg = err.Error()
		return
	}
}

func rollbackAttributeViewHistory(c *gin.Context) {
	ret := gulu.Ret.NewResult()
	defer c.JSON(http.StatusOK, ret)

	arg, ok := util.JsonArg(c, ret)
	if !ok {
		return
	}

	var historyPath string
	if !util.ParseJsonArgs(arg, ret, util.BindJsonArg("historyPath", &historyPath, true, true)) {
		return
	}
	err := model.RollbackAttributeViewHistory(historyPath)
	if err != nil {
		ret.Code = -1
		ret.Msg = err.Error()
		return
	}
}

func createDocHistory(c *gin.Context) {
	ret := gulu.Ret.NewResult()
	defer c.JSON(http.StatusOK, ret)

	arg, ok := util.JsonArg(c, ret)
	if !ok {
		return
	}

	var id string
	if !util.ParseJsonArgs(arg, ret,
		util.BindJsonArg("id", &id, true, true),
	) {
		return
	}

	err := model.CreateDocHistory(id)
	if err != nil {
		ret.Code = -1
		ret.Msg = err.Error()
		return
	}
}
