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
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"

	"github.com/djherbis/times"
	"github.com/gin-gonic/gin"
	"github.com/icha-senpai/note/inkwell/model"
	"github.com/icha-senpai/note/inkwell/sql"
	"github.com/icha-senpai/note/inkwell/util"
	"github.com/icha-senpai/note/third_party/forks/go-humanize"
	"github.com/icha-senpai/note/third_party/forks/gulu"
)

func statAsset(c *gin.Context) {
	ret := gulu.Ret.NewResult()
	defer c.JSON(http.StatusOK, ret)

	arg, ok := util.JsonArg(c, ret)
	if !ok {
		return
	}

	path := arg["path"].(string)
	var p string
	if strings.HasPrefix(path, "assets/") {
		var err error
		p, err = model.GetAssetAbsPathInBox(path, "")
		if err != nil {
			ret.Code = 1
			return
		}

	} else if localPath := util.FileURLToLocalPath(path); localPath != "" {
		p = localPath
	} else {
		ret.Code = 1
		return
	}

	if !util.IsAbsPathInWorkspace(p) {
		ret.Code = 1
		return
	}

	info, err := os.Stat(p)
	if err != nil {
		ret.Code = 1
		return
	}

	t, err := times.Stat(p)
	if err != nil {
		ret.Code = 1
		return
	}

	updated := t.ModTime().UnixMilli()
	hUpdated := t.ModTime().Format("2006-01-02 15:04:05")
	created := updated
	hCreated := hUpdated
	// Check birthtime before use
	if t.HasBirthTime() {
		created = t.BirthTime().UnixMilli()
		hCreated = t.BirthTime().Format("2006-01-02 15:04:05")
	}

	ret.Data = map[string]any{
		"size":     info.Size(),
		"hSize":    humanize.IBytesCustomCeil(uint64(info.Size()), 2),
		"created":  created,
		"hCreated": hCreated,
		"updated":  updated,
		"hUpdated": hUpdated,
	}
}

func fullReindexAssetContent(c *gin.Context) {
	ret := gulu.Ret.NewResult()
	defer c.JSON(http.StatusOK, ret)

	if c.Query("wait") != "true" {
		model.ReindexAssetContent()
		return
	}
	release, err := util.TryWorkspaceWrite()
	if err != nil {
		ret.Code, ret.Msg = -1, err.Error()
		return
	}
	defer release()
	if err = model.RebuildAssetContentIndex(); err != nil {
		ret.Code, ret.Msg = -1, err.Error()
	}
}

func getImageOCRText(c *gin.Context) {
	ret := gulu.Ret.NewResult()
	defer c.JSON(http.StatusOK, ret)

	arg, ok := util.JsonArg(c, ret)
	if !ok {
		return
	}

	var path string
	if nil == arg["path"] {
		ret.Data = map[string]any{
			"text": "",
		}
		return
	}

	path = arg["path"].(string)

	if absPath, absErr := model.GetAssetAbsPathInBox(path, ""); absErr == nil && model.IsEncryptedAssetPath(absPath) {
		ret.Data = map[string]any{
			"text": "",
		}
		return
	}

	ret.Data = map[string]any{
		"text": util.GetAssetText(path),
	}
}

func setImageOCRText(c *gin.Context) {
	ret := gulu.Ret.NewResult()
	defer c.JSON(http.StatusOK, ret)

	arg, ok := util.JsonArg(c, ret)
	if !ok {
		return
	}

	path := arg["path"].(string)
	text := arg["text"].(string)

	if absPath, absErr := model.GetAssetAbsPathInBox(path, ""); absErr == nil && model.IsEncryptedAssetPath(absPath) {
		return
	}
	util.SetAssetText(path, text)

	util.NodeOCRQueueLock.Lock()
	defer util.NodeOCRQueueLock.Unlock()
	for _, id := range util.NodeOCRQueue {
		sql.IndexNodeQueue(id)
	}
	util.NodeOCRQueue = nil
}

func ocr(c *gin.Context) {
	ret := gulu.Ret.NewResult()
	defer c.JSON(http.StatusOK, ret)

	arg, ok := util.JsonArg(c, ret)
	if !ok {
		return
	}

	path := arg["path"].(string)

	if absPath, absErr := model.GetAssetAbsPathInBox(path, ""); absErr == nil && model.IsEncryptedAssetPath(absPath) {
		ret.Code = -1
		ret.Msg = "OCR is not supported for assets in encrypted notebooks"
		ret.Data = map[string]any{"closeTimeout": 3000}
		return
	}

	ocrJSON, err := util.OcrAsset(path)
	if nil != err {
		ret.Code = -1
		ret.Msg = err.Error()
		ret.Data = map[string]any{"closeTimeout": 7000}
		return
	}

	ret.Data = map[string]any{
		"text":    util.GetOcrJsonText(ocrJSON),
		"ocrJSON": ocrJSON,
	}
}

func renameAsset(c *gin.Context) {
	ret := gulu.Ret.NewResult()
	defer c.JSON(http.StatusOK, ret)

	arg, ok := util.JsonArg(c, ret)
	if !ok {
		return
	}

	oldPath := arg["oldPath"].(string)
	newName := arg["newName"].(string)
	newPath, err := model.RenameAsset(oldPath, newName)
	if err != nil {
		ret.Code = -1
		ret.Msg = err.Error()
		ret.Data = map[string]any{"closeTimeout": 5000}
		return
	}
	ret.Data = map[string]any{
		"newPath": newPath,
	}
}

func getDocImageAssets(c *gin.Context) {
	ret := gulu.Ret.NewResult()
	defer c.JSON(http.StatusOK, ret)

	arg, ok := util.JsonArg(c, ret)
	if !ok {
		return
	}

	id := arg["id"].(string)
	assets, err := model.DocImageAssets(id)
	if err != nil {
		ret.Code = -1
		ret.Msg = err.Error()
		return
	}
	if model.IsReadOnlyRoleContext(c) {
		publishAccess := model.GetPublishAccess()
		if !model.CheckBlockIdAccessableByPublishAccess(c, publishAccess, id) {
			ret.Code = -1
			ret.Msg = fmt.Sprintf(model.Conf.Language(15), id)
			return
		}
	}
	ret.Data = assets
}

func getDocAssets(c *gin.Context) {
	ret := gulu.Ret.NewResult()
	defer c.JSON(http.StatusOK, ret)

	arg, ok := util.JsonArg(c, ret)
	if !ok {
		return
	}

	id := arg["id"].(string)
	retainQueryStr := true
	if nil != arg["retainQueryStr"] {
		retainQueryStr = arg["retainQueryStr"].(bool)
	}

	assets, err := model.DocAssets(id, retainQueryStr)
	if err != nil {
		ret.Code = -1
		ret.Msg = err.Error()
		return
	}
	if model.IsReadOnlyRoleContext(c) {
		publishAccess := model.GetPublishAccess()
		if !model.CheckBlockIdAccessableByPublishAccess(c, publishAccess, id) {
			ret.Code = -1
			ret.Msg = fmt.Sprintf(model.Conf.Language(15), id)
			return
		}
	}
	ret.Data = assets
}

func setFileAnnotation(c *gin.Context) {
	ret := gulu.Ret.NewResult()
	defer c.JSON(http.StatusOK, ret)

	arg, ok := util.JsonArg(c, ret)
	if !ok {
		return
	}

	p, pathOK := arg["path"].(string)
	data, dataOK := arg["data"].(string)
	baseValue, hasBase := arg["baseData"]
	baseData, baseOK := baseValue.(string)
	if !pathOK || !dataOK || (hasBase && !baseOK) {
		ret.Code = -1
		ret.Msg = "invalid annotation arguments"
		return
	}
	p = strings.ReplaceAll(p, "%23", "#")
	desired, err := parseFileAnnotations(data)
	if err != nil {
		ret.Code, ret.Msg = -1, err.Error()
		return
	}
	var base map[string]json.RawMessage
	if hasBase {
		base, err = parseFileAnnotations(baseData)
		if err != nil {
			ret.Code, ret.Msg = -1, err.Error()
			return
		}
	}
	fileAnnotationMu.Lock()
	defer fileAnnotationMu.Unlock()
	writePath, err := resolveFileAnnotationAbsPath(p)
	if err != nil {
		ret.Code = -1
		ret.Msg = err.Error()
		return
	}
	boxID := model.ExtractBoxIDFromAssetsPath(writePath)
	if boxID != "" {
		model.HoldBoxReadLock(boxID)
		defer model.ReleaseBoxReadLock(boxID)
	}
	encrypted := boxID != "" && model.IsEncryptedBox(boxID)
	var dek []byte
	if encrypted {
		dek, err = model.GetDEKIfUnlocked(boxID)
		if err != nil {
			ret.Code, ret.Msg = -1, err.Error()
			return
		}
	}
	if hasBase {
		current := map[string]json.RawMessage{}
		stored, readErr := readFileAnnotation(writePath)
		if readErr != nil && !errors.Is(readErr, os.ErrNotExist) {
			ret.Code, ret.Msg = -1, readErr.Error()
			return
		}
		if readErr == nil {
			if encrypted {
				stored, err = model.DecryptAsset(boxID, filepath.Base(writePath), dek, stored)
				if err != nil {
					ret.Code, ret.Msg = -1, err.Error()
					return
				}
			}
			current, err = parseFileAnnotations(string(stored))
			if err != nil {
				ret.Code, ret.Msg = -1, err.Error()
				return
			}
		}
		desired, err = mergeFileAnnotations(base, desired, current)
		if err != nil {
			ret.Code, ret.Msg = -1, err.Error()
			return
		}
	}
	if len(desired) == 0 {
		err = removeFileAnnotation(writePath)
	} else {
		var writeData []byte
		writeData, err = json.Marshal(desired)
		if err == nil && encrypted {
			writeData, err = model.EncryptAsset(boxID, filepath.Base(writePath), dek, writeData)
		}
		if err == nil {
			err = writeFileAnnotation(writePath, writeData)
		}
	}
	if err != nil {
		ret.Code, ret.Msg = -1, err.Error()
		return
	}

	model.IncSync()
}

func getFileAnnotation(c *gin.Context) {
	ret := gulu.Ret.NewResult()
	defer c.JSON(http.StatusOK, ret)

	arg, ok := util.JsonArg(c, ret)
	if !ok {
		return
	}

	p, pathOK := arg["path"].(string)
	if !pathOK {
		ret.Code, ret.Msg = -1, "invalid annotation path"
		return
	}
	p = strings.ReplaceAll(p, "%23", "#")
	fileAnnotationMu.Lock()
	defer fileAnnotationMu.Unlock()
	readPath, err := resolveFileAnnotationAbsPath(p)
	if err != nil {
		ret.Code = -1
		ret.Msg = err.Error()
		ret.Data = map[string]any{"closeTimeout": 5000}
		return
	}
	boxID := model.ExtractBoxIDFromAssetsPath(readPath)
	if boxID != "" {
		model.HoldBoxReadLock(boxID)
		defer model.ReleaseBoxReadLock(boxID)
	}
	data, err := readFileAnnotation(readPath)
	if errors.Is(err, os.ErrNotExist) {
		ret.Code = 1
		return
	}
	if err != nil {
		ret.Code = -1
		ret.Msg = err.Error()
		return
	}

	if boxID != "" && model.IsEncryptedBox(boxID) {
		dek, dekErr := model.GetDEKIfUnlocked(boxID)
		if dekErr != nil {
			ret.Code = -1
			ret.Msg = dekErr.Error()
			return
		}
		plain, decErr := model.DecryptAsset(boxID, filepath.Base(readPath), dek, data)
		if decErr != nil {
			ret.Code = -1
			ret.Msg = decErr.Error()
			return
		}
		data = plain
	}
	ret.Data = map[string]any{
		"data": string(data),
	}
}

func resolveFileAnnotationAbsPath(assetRelPath string) (ret string, err error) {

	filePath, query, hasQuery := strings.Cut(assetRelPath, "?")
	filePath = strings.TrimSuffix(filePath, ".sya")
	if hasQuery {
		filePath += "?" + query
	}
	absPath, err := model.GetAssetAbsPathInBox(filePath, "")
	if err != nil {
		return
	}
	ret = absPath + ".sya"
	return
}

func assetCleanupRules(c *gin.Context) {
	ret := gulu.Ret.NewResult()
	defer c.JSON(http.StatusOK, ret)
	arg, ok := util.JsonArg(c, ret)
	if !ok {
		return
	}
	if text, save := arg["content"].(string); save {
		previous, valid := arg["previous"].(string)
		if !valid {
			ret.Code, ret.Msg = -1, "missing previous rules"
			return
		}
		if err := model.SaveAssetCleanupRules(text, previous); err != nil {
			ret.Code, ret.Msg = -1, err.Error()
			return
		}
	}
	text, err := model.AssetCleanupRules()
	if err != nil {
		ret.Code, ret.Msg = -1, err.Error()
		return
	}
	ret.Data = map[string]string{"content": text}
}

func removeUnusedAsset(c *gin.Context) {
	ret := gulu.Ret.NewResult()
	defer c.JSON(http.StatusOK, ret)

	arg, ok := util.JsonArg(c, ret)
	if !ok {
		return
	}

	p := arg["path"].(string)
	asset := model.RemoveUnusedAsset(p)
	ret.Data = map[string]any{
		"path": asset,
	}
}

func removeUnusedAssets(c *gin.Context) {
	ret := gulu.Ret.NewResult()
	defer c.JSON(http.StatusOK, ret)

	paths := model.RemoveUnusedAssets()
	ret.Data = map[string]any{
		"paths": paths,
	}
}

func getUnusedAssets(c *gin.Context) {
	ret := gulu.Ret.NewResult()
	defer c.JSON(http.StatusOK, ret)

	unusedAssets := model.UnusedAssets(true)
	total := len(unusedAssets)

	// List only 512 unreferenced assets
	const maxUnusedAssets = 512
	if total > maxUnusedAssets {
		unusedAssets = unusedAssets[:maxUnusedAssets]
		util.PushMsg(fmt.Sprintf(model.Conf.Language(251), total, maxUnusedAssets), 5000)
	}

	ret.Data = unusedAssets
}

func getMissingAssets(c *gin.Context) {
	ret := gulu.Ret.NewResult()
	defer c.JSON(http.StatusOK, ret)

	missingAssets := model.MissingAssets()
	ret.Data = missingAssets
}

func resolveAssetPath(c *gin.Context) {
	ret := gulu.Ret.NewResult()
	defer c.JSON(http.StatusOK, ret)

	arg, ok := util.JsonArg(c, ret)
	if !ok {
		return
	}

	path := arg["path"].(string)
	p, err := model.GetAssetAbsPathInBox(path, "")
	if err != nil {
		ret.Code = -1
		ret.Msg = err.Error()
		ret.Data = map[string]any{"closeTimeout": 3000}
		return
	}
	if model.IsEncryptedAssetPath(p) {
		ret.Code = -1
		ret.Msg = model.Conf.Language(314)
		ret.Data = map[string]any{"closeTimeout": 3000}
		return
	}
	ret.Data = p
	return
}

func insertLocalAssets(c *gin.Context) {
	ret := gulu.Ret.NewResult()
	defer c.JSON(http.StatusOK, ret)

	arg, ok := util.JsonArg(c, ret)
	if !ok {
		return
	}

	assetPathsArg := arg["assetPaths"].([]any)
	var assetPaths []string
	for _, pathArg := range assetPathsArg {
		assetPaths = append(assetPaths, pathArg.(string))
	}
	isUpload := true
	isUploadArg := arg["isUpload"]
	if nil != isUploadArg {
		isUpload = isUploadArg.(bool)
	}
	id := arg["id"].(string)
	succMap, err := model.InsertLocalAssets(id, assetPaths, isUpload)
	if err != nil {
		ret.Code = -1
		ret.Msg = err.Error()
		return
	}
	ret.Data = map[string]any{
		"succMap": succMap,
	}
}

func insertCover(c *gin.Context) {
	ret := gulu.Ret.NewResult()
	defer c.JSON(http.StatusOK, ret)

	arg, ok := util.JsonArg(c, ret)
	if !ok {
		return
	}

	name := arg["name"].(string)

	name = filepath.Base(name)
	if "" == name || "." == name || ".." == name {
		ret.Code = -1
		ret.Msg = "invalid name"
		return
	}

	srcPath := filepath.Join(util.AppearancePath, "covers", name)
	if gulu.File.IsDir(srcPath) {
		ret.Code = -1
		ret.Msg = "invalid cover"
		return
	}
	if _, statErr := os.Stat(srcPath); nil != statErr {
		ret.Code = -1
		ret.Msg = "cover not found"
		return
	}

	id := arg["id"].(string)
	succMap, err := model.InsertLocalAssets(id, []string{srcPath}, true)
	if nil != err {
		ret.Code = -1
		ret.Msg = err.Error()
		return
	}

	ret.Data = map[string]any{
		"succMap": succMap,
	}
}
