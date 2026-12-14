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
	"errors"
	"fmt"
	"io"
	"math"
	"mime"
	"net/http"
	"path/filepath"
	"strconv"

	"github.com/gabriel-vasile/mimetype"
	"github.com/gin-gonic/gin"
	"github.com/icha-senpai/note/inkwell/model"
	"github.com/icha-senpai/note/inkwell/util"
	"github.com/icha-senpai/note/third_party/forks/gulu"
)

func getWorkspaceRestoreState(c *gin.Context) {
	ret := gulu.Ret.NewResult()
	ret.Data = util.GetWorkspaceRestoreState()
	c.JSON(http.StatusOK, ret)
}

func setRepoIndexRetentionDays(c *gin.Context) {
	ret := gulu.Ret.NewResult()
	defer c.JSON(http.StatusOK, ret)

	arg, ok := util.JsonArg(c, ret)
	if !ok {
		return
	}

	var days float64
	if !util.ParseJsonArgs(arg, ret, util.BindJsonArg("days", &days, true, false)) {
		return
	}
	daysInt := int(days)
	if 1 > daysInt {
		daysInt = 180
	}

	model.Conf.Repo.IndexRetentionDays = daysInt
	model.Conf.Save()
}

func setRetentionIndexesDaily(c *gin.Context) {
	ret := gulu.Ret.NewResult()
	defer c.JSON(http.StatusOK, ret)

	arg, ok := util.JsonArg(c, ret)
	if !ok {
		return
	}

	var indexes float64
	if !util.ParseJsonArgs(arg, ret, util.BindJsonArg("indexes", &indexes, true, false)) {
		return
	}
	indexesInt := int(indexes)
	if 1 > indexesInt {
		indexesInt = 180
	}

	model.Conf.Repo.RetentionIndexesDaily = indexesInt
	model.Conf.Save()
}

func getRepoFile(c *gin.Context) {
	// Add internal Inkwell API `/api/repo/getRepoFile`

	ret := gulu.Ret.NewResult()
	defer c.JSON(http.StatusOK, ret)

	arg, ok := util.JsonArg(c, ret)
	if !ok {
		return
	}

	var id string
	if !util.ParseJsonArgs(arg, ret, util.BindJsonArg("id", &id, true, true)) {
		return
	}
	data, p, err := model.GetRepoFile(id)
	if err != nil {
		ret.Code = -1
		ret.Msg = err.Error()
		return
	}

	contentType := mime.TypeByExtension(filepath.Ext(p))
	if "" == contentType {
		if m := mimetype.Detect(data); nil != m {
			contentType = m.String()
		}
	}
	if "" == contentType {
		contentType = "application/octet-stream"
	}
	c.Data(http.StatusOK, contentType, data)
}

func rollbackRepoSnapshotFile(c *gin.Context) {
	ret := gulu.Ret.NewResult()
	status := http.StatusOK
	defer func() { c.JSON(status, ret) }()

	arg, ok := util.JsonArg(c, ret)
	if !ok {
		return
	}

	var id string
	if !util.ParseJsonArgs(arg, ret, util.BindJsonArg("id", &id, true, true)) {
		return
	}

	err := model.RollbackRepoSnapshotFileAtEpoch(id, c.GetHeader("X-Scribli-Workspace-Epoch"))
	if nil != err {
		ret.Code = -1
		ret.Msg = err.Error()
		if errors.Is(err, util.ErrWorkspaceEpochChanged) {
			status = http.StatusConflict
			ret.Msg = model.Conf.Language(348)
			ret.Data = map[string]any{"workspaceEpochMismatch": true}
		}
		return
	}
}

func openRepoSnapshotFile(c *gin.Context) {
	ret := gulu.Ret.NewResult()
	defer c.JSON(http.StatusOK, ret)

	arg, ok := util.JsonArg(c, ret)
	if !ok {
		return
	}

	var id string
	if !util.ParseJsonArgs(arg, ret, util.BindJsonArg("id", &id, true, true)) {
		return
	}

	title, content, displayInText, updated, err := model.OpenRepoSnapshotFile(id)
	if err != nil {
		ret.Code = -1
		ret.Msg = err.Error()
		return
	}

	ret.Data = map[string]any{
		"title":         title,
		"content":       content,
		"displayInText": displayInText,
		"updated":       updated,
	}
}

func diffRepoSnapshots(c *gin.Context) {
	ret := gulu.Ret.NewResult()
	defer c.JSON(http.StatusOK, ret)

	arg, ok := util.JsonArg(c, ret)
	if !ok {
		return
	}

	var left, right string
	if !util.ParseJsonArgs(arg, ret,
		util.BindJsonArg("left", &left, true, true),
		util.BindJsonArg("right", &right, true, true),
	) {
		return
	}
	diff, err := model.DiffRepoSnapshots(left, right)
	if err != nil {
		ret.Code = -1
		ret.Msg = err.Error()
		return
	}

	ret.Data = map[string]any{
		"addsLeft":     diff.AddsLeft,
		"updatesLeft":  diff.UpdatesLeft,
		"updatesRight": diff.UpdatesRight,
		"removesRight": diff.RemovesRight,
		"left":         diff.LeftIndex,
		"right":        diff.RightIndex,
	}
}

func checkoutRepo(c *gin.Context) {
	ret := gulu.Ret.NewResult()
	status := http.StatusOK
	defer func() { c.JSON(status, ret) }()

	arg, ok := util.JsonArg(c, ret)
	if !ok {
		return
	}

	var id, sessionID string
	if !util.ParseJsonArgs(arg, ret,
		util.BindJsonArg("id", &id, true, true),
		util.BindJsonArg("sessionID", &sessionID, false, false),
	) {
		return
	}
	if err := model.CheckoutRepoDirectForSessionAtEpoch(id, c.GetHeader("X-Scribli-Workspace-Epoch"), sessionID); err != nil {
		ret.Code = -1
		ret.Msg = err.Error()
		if errors.Is(err, util.ErrWorkspaceEpochChanged) {
			status = http.StatusConflict
			ret.Msg = model.Conf.Language(348)
			ret.Data = map[string]any{"workspaceEpochMismatch": true}
		}
	}
}

func getRepoSnapshots(c *gin.Context) {
	ret := gulu.Ret.NewResult()
	defer c.JSON(http.StatusOK, ret)

	arg, ok := util.JsonArg(c, ret)
	if !ok {
		return
	}

	var page float64
	var startDate, endDate string
	if !util.ParseJsonArgs(arg, ret, util.BindJsonArg("page", &page, true, false)) ||
		!parseRepoDates(arg, ret, &startDate, &endDate) || !validRepoPage(page, ret) {
		return
	}
	snapshots, pageCount, totalCount, err := model.GetRepoSnapshotsByDate(int(page), startDate, endDate)
	if err != nil {
		ret.Code = -1
		ret.Msg = err.Error()
		return
	}
	ret.Data = map[string]any{
		"snapshots":  snapshots,
		"pageCount":  pageCount,
		"totalCount": totalCount,
	}
}

func searchRepoFile(c *gin.Context) {
	ret := gulu.Ret.NewResult()
	defer c.JSON(http.StatusOK, ret)

	arg, ok := util.JsonArg(c, ret)
	if !ok {
		return
	}

	var keyword string
	var page float64
	var startDate, endDate string
	if !util.ParseJsonArgs(arg, ret,
		util.BindJsonArg("keyword", &keyword, true, true),
		util.BindJsonArg("page", &page, true, false),
	) || !parseRepoDates(arg, ret, &startDate, &endDate) || !validRepoPage(page, ret) {
		return
	}
	if 1 > len(keyword) {
		ret.Code = -1
		ret.Msg = "keyword is empty"
		return
	}

	files, pageCount, totalCount, err := model.SearchRepoFileByDate(keyword, int(page), startDate, endDate)
	if err != nil {
		ret.Code = -1
		ret.Msg = err.Error()
		return
	}

	ret.Data = map[string]any{
		"files":      files,
		"pageCount":  pageCount,
		"totalCount": totalCount,
	}
}

func exportRepoFile(c *gin.Context) {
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

	exportPath, err := model.ExportRepoFile(id)
	if err != nil {
		ret.Code = -1
		ret.Msg = err.Error()
		return
	}

	ret.Data = map[string]any{
		"path": exportPath,
	}
}

func getRepoTagSnapshots(c *gin.Context) {
	ret := gulu.Ret.NewResult()
	defer c.JSON(http.StatusOK, ret)

	arg := map[string]any{}
	if err := c.ShouldBindJSON(&arg); err != nil && !errors.Is(err, io.EOF) {
		ret.Code = -1
		ret.Msg = err.Error()
		return
	}
	if arg == nil {
		ret.Code = -1
		ret.Msg = "Request body must be an object"
		return
	}
	var startDate, endDate string
	if !parseRepoDates(arg, ret, &startDate, &endDate) {
		return
	}
	snapshots, err := model.GetTagSnapshotsByDate(startDate, endDate)
	if err != nil {
		ret.Code = -1
		ret.Msg = err.Error()
		return
	}

	ret.Data = map[string]any{
		"snapshots":  snapshots,
		"totalCount": len(snapshots),
	}
}

func parseRepoDates(arg map[string]any, ret *gulu.Result, startDate, endDate *string) bool {
	for _, key := range []string{"startDate", "endDate"} {
		if value, exists := arg[key]; exists && value == nil {
			ret.Code = -1
			ret.Msg = fmt.Sprintf("Field [%s] should be of type [String]", key)
			return false
		}
	}
	return util.ParseJsonArgs(arg, ret,
		util.BindJsonArg("startDate", startDate, false, false),
		util.BindJsonArg("endDate", endDate, false, false),
	)
}

func validRepoPage(page float64, ret *gulu.Result) bool {
	if math.IsNaN(page) || math.IsInf(page, 0) || page < 1 || math.Trunc(page) != page || page >= math.Exp2(float64(strconv.IntSize-1)) {
		ret.Code = -1
		ret.Msg = "page must be a positive integer"
		return false
	}
	return true
}

func removeRepoTagSnapshot(c *gin.Context) {
	ret := gulu.Ret.NewResult()
	defer c.JSON(http.StatusOK, ret)

	arg, ok := util.JsonArg(c, ret)
	if !ok {
		return
	}

	var tag string
	if !util.ParseJsonArgs(arg, ret, util.BindJsonArg("tag", &tag, true, true)) {
		return
	}
	err := model.RemoveTagSnapshot(tag)
	if err != nil {
		ret.Code = -1
		ret.Msg = err.Error()
		return
	}
}

func createSnapshot(c *gin.Context) {
	ret := gulu.Ret.NewResult()
	defer c.JSON(http.StatusOK, ret)

	arg, ok := util.JsonArg(c, ret)
	if !ok {
		return
	}

	var memo string
	if !util.ParseJsonArgs(arg, ret, util.BindJsonArg("memo", &memo, true, false)) {
		return
	}
	if _, err := model.IndexRepo(memo); err != nil {
		ret.Code = -1
		ret.Msg = fmt.Sprintf(model.Conf.Language(140), err)
		ret.Data = map[string]any{"closeTimeout": 5000}
		return
	}
}

func tagSnapshot(c *gin.Context) {
	ret := gulu.Ret.NewResult()
	defer c.JSON(http.StatusOK, ret)

	arg, ok := util.JsonArg(c, ret)
	if !ok {
		return
	}

	var id, name string
	if !util.ParseJsonArgs(arg, ret,
		util.BindJsonArg("id", &id, true, true),
		util.BindJsonArg("name", &name, true, false),
	) {
		return
	}
	if err := model.TagSnapshot(id, name); err != nil {
		ret.Code = -1
		ret.Msg = fmt.Sprintf(model.Conf.Language(140), err)
		ret.Data = map[string]any{"closeTimeout": 5000}
		return
	}
}

func importRepoKey(c *gin.Context) {
	ret := gulu.Ret.NewResult()
	defer c.JSON(http.StatusOK, ret)

	arg, ok := util.JsonArg(c, ret)
	if !ok {
		return
	}

	var base64Key string
	if !util.ParseJsonArgs(arg, ret, util.BindJsonArg("key", &base64Key, true, false)) {
		return
	}
	retKey, err := model.ImportRepoKey(base64Key)
	if err != nil {
		ret.Code = -1
		ret.Msg = fmt.Sprintf(model.Conf.Language(137), err)
		ret.Data = map[string]any{"closeTimeout": 5000}
		return
	}

	ret.Data = map[string]any{
		"key": retKey,
	}
}

func initRepoKeyFromPassphrase(c *gin.Context) {
	ret := gulu.Ret.NewResult()
	defer c.JSON(http.StatusOK, ret)

	arg, ok := util.JsonArg(c, ret)
	if !ok {
		return
	}

	var pass string
	if !util.ParseJsonArgs(arg, ret, util.BindJsonArg("pass", &pass, true, false)) {
		return
	}
	if err := model.InitRepoKeyFromPassphrase(pass); err != nil {
		ret.Code = -1
		ret.Msg = fmt.Sprintf(model.Conf.Language(137), err)
		ret.Data = map[string]any{"closeTimeout": 5000}
		return
	}

	ret.Data = map[string]any{
		"key": model.Conf.Repo.Key,
	}
}

func initRepoKey(c *gin.Context) {
	ret := gulu.Ret.NewResult()
	defer c.JSON(http.StatusOK, ret)

	if err := model.InitRepoKey(); err != nil {
		ret.Code = -1
		ret.Msg = fmt.Sprintf(model.Conf.Language(137), err)
		ret.Data = map[string]any{"closeTimeout": 5000}
		return
	}

	ret.Data = map[string]any{
		"key": model.Conf.Repo.Key,
	}
}

func resetRepo(c *gin.Context) {
	ret := gulu.Ret.NewResult()
	defer c.JSON(http.StatusOK, ret)

	if err := model.ResetRepo(); err != nil {
		ret.Code = -1
		ret.Msg = fmt.Sprintf(model.Conf.Language(146), err.Error())
		ret.Data = map[string]any{"closeTimeout": 5000}
		return
	}
}

func purgeRepo(c *gin.Context) {
	ret := gulu.Ret.NewResult()
	defer c.JSON(http.StatusOK, ret)

	if err := model.PurgeRepo(); err != nil {
		ret.Code = -1
		ret.Msg = fmt.Sprintf(model.Conf.Language(201), err.Error())
		ret.Data = map[string]any{"closeTimeout": 5000}
		return
	}
}
