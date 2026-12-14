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

package model

import (
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"

	"github.com/icha-senpai/note/inkwell/extensions"
	"github.com/icha-senpai/note/inkwell/util"
	"github.com/icha-senpai/note/third_party/forks/filelock"
	"github.com/icha-senpai/note/third_party/forks/gulu"
	"github.com/icha-senpai/note/third_party/forks/logging"
	"golang.org/x/sync/singleflight"
)

// Petal represents a plugin's management status.
type Petal struct {
	Name              string `json:"name"`              // Plugin name
	DisplayName       string `json:"displayName"`       // Plugin display name
	Version           string `json:"version"`           // Plugin version
	Enabled           bool   `json:"enabled"`           // Whether enabled
	Incompatible      bool   `json:"incompatible"`      // Whether incompatible
	DisabledInPublish bool   `json:"disabledInPublish"` // Whether disabled in publish mode
	DisallowInstall   bool   `json:"disallowInstall"`   // Whether disallow install

	JS      string         `json:"js"`     // JS code
	CSS     string         `json:"css"`    // CSS code
	I18n    map[string]any `json:"i18n"`   // i18n text
	Inkwell InkwellPetal   `json:"kernel"` // Inkwell plugin info
}

type InkwellPetal struct {
	Entry        string `json:"-"`
	JS           string `json:"js"`           // Inkwell JS code
	Existed      bool   `json:"existed"`      // Whether inkwell.js is exist
	Incompatible bool   `json:"incompatible"` // Whether incompatible
}

var (
	OnInkwellPluginStart  func(petal *Petal) // Called when a plugin is enabled (after loading and starting the plugin)
	OnInkwellPluginStop   func(petal *Petal) // Called when a plugin is disabled (before stopping and unloading the plugin)
	OnInkwellPluginsStart func()             // Called to start all valid plugins
	OnInkwellPluginsStop  func()             // Called to stopping all valid plugins
)

func SetPetalEnabled(name string, enabled bool) (ret *Petal, err error) {
	petals := getPetals()

	found, version, displayName, incompatible, disabledInPublish, disallowInstall, inkwellIncompatible := extensions.ParseInstalledPlugin(name, "")
	if !found {
		err = fmt.Errorf("plugin [%s] not found", name)
		logging.LogErrorf("%s", err)
		return
	}

	ret = getPetalByName(name, petals)
	if nil == ret {
		ret = &Petal{
			Name: name,
		}
		petals = append(petals, ret)
	}
	ret.Version = version
	ret.DisplayName = displayName
	ret.Enabled = enabled
	ret.Incompatible = incompatible
	ret.DisabledInPublish = disabledInPublish
	ret.DisallowInstall = disallowInstall
	ret.Inkwell = InkwellPetal{
		Incompatible: inkwellIncompatible,
	}

	if enabled && disallowInstall {
		err = fmt.Errorf("require upgrade Scribli to use this plugin [%s]", name)
		logging.LogInfof("%s", err)
		return
	}

	savePetals(petals)

	loadCode(ret)

	// Hook Inkwell plugin lifecycle (callbacks avoid circular import with plugin package)
	if enabled {
		if OnInkwellPluginStart != nil {
			OnInkwellPluginStart(ret)
		}
	} else {
		if OnInkwellPluginStop != nil {
			OnInkwellPluginStop(ret)
		}
	}
	return
}

func getPetalByName(name string, petals []*Petal) (ret *Petal) {
	for _, p := range petals {
		if name == p.Name {
			ret = p
			break
		}
	}
	return
}

func GetPetalByName(name string) (ret *Petal) {
	petals := getPetals()
	return getPetalByName(name, petals)
}

var loadPetalsFlight singleflight.Group

// IsPetalsEnabled returns whether petals are enabled and trusted to be loaded
func IsPetalsEnabled() bool {
	if nil == Conf.Extensions || Conf.Extensions.PetalDisabled {
		return false
	}

	return Conf.Extensions.Trust
}

func LoadPetals(frontend string, isPublish bool) (ret []*Petal) {

	key := "loadPetals:" + frontend + ":" + strconv.FormatBool(isPublish)
	v, err, _ := loadPetalsFlight.Do(key, func() (any, error) {
		return loadPetals(frontend, isPublish, false), nil
	})
	if err != nil {
		return []*Petal{}
	}
	return v.([]*Petal)
}

func LoadInkwellPetals() (ret []*Petal) {
	v, err, _ := loadPetalsFlight.Do("loadInkwellPetals", func() (any, error) {
		return loadPetals("", false, true), nil
	})
	if err != nil {
		return []*Petal{}
	}
	return v.([]*Petal)
}

func loadPetals(frontend string, isPublish, isInkwell bool) (ret []*Petal) {
	ret = []*Petal{}

	if !IsPetalsEnabled() {
		return
	}

	var petalNames []string
	petals := getPetals()
	for _, petal := range petals {
		_, petal.Version, petal.DisplayName, petal.Incompatible, petal.DisabledInPublish, petal.DisallowInstall, petal.Inkwell.Incompatible = extensions.ParseInstalledPlugin(petal.Name, frontend)
		if !petal.Enabled {
			// disabled plugin
			continue
		}

		if isInkwell {
			// Inkwell plugin
			if petal.Inkwell.Incompatible {
				// incompatible Inkwell plugin
				continue
			}
		} else {
			// client plugin
			if petal.Incompatible {
				// incompatible client plugin
				continue
			}

			if isPublish && petal.DisabledInPublish {
				// disabled plugin in publish mode
				continue
			}
		}

		if petal.DisallowInstall {
			// disallow install plugin (require upgrade Scribli), auto disable it to avoid potential issues, and skip loading
			SetPetalEnabled(petal.Name, false)
			logging.LogInfof("plugin [%s] disallowed install, auto disabled", petal.Name)
			continue
		}

		loadCode(petal)
		if isInkwell {
			if !petal.Inkwell.Existed {
				logging.LogWarnf("plugin [%s] inkwell.js not found, skip loading as Inkwell plugin", petal.Name)
				continue
			}
		}

		ret = append(ret, petal)
		petalNames = append(petalNames, petal.Name)
	}

	logging.LogInfof("loaded petals [frontend=%s, isPublish=%v, isInkwell=%v, petals=[%s]]", frontend, isPublish, isInkwell, strings.Join(petalNames, ","))
	return
}

func loadCode(petal *Petal) {
	pluginDir := filepath.Join(util.DataDir, "plugins", petal.Name)
	jsPath := filepath.Join(pluginDir, "index.js")
	if !filelock.IsExist(jsPath) {
		logging.LogErrorf("plugin [%s] index.js not found", petal.Name)
		return
	}

	data, err := filelock.ReadFile(jsPath)
	if err != nil {
		logging.LogErrorf("read plugin [%s] index.js failed: %s", petal.Name, err)
		return
	}
	petal.JS = string(data)

	inkwellJsPath := filepath.Join(pluginDir, "inkwell.js")
	if !filelock.IsExist(inkwellJsPath) {
		inkwellJsPath = filepath.Join(pluginDir, "kernel.js")
	}
	if filelock.IsExist(inkwellJsPath) {
		data, err = filelock.ReadFile(inkwellJsPath)
		if err != nil {
			logging.LogErrorf("read plugin [%s] %s failed: %s", petal.Name, filepath.Base(inkwellJsPath), err)
		} else {
			petal.Inkwell.Entry = filepath.Base(inkwellJsPath)
			petal.Inkwell.JS = string(data)
			petal.Inkwell.Existed = true
		}
	}

	cssPath := filepath.Join(pluginDir, "index.css")
	if filelock.IsExist(cssPath) {
		data, err = filelock.ReadFile(cssPath)
		if err != nil {
			logging.LogErrorf("read plugin [%s] index.css failed: %s", petal.Name, err)
		} else {
			petal.CSS = string(data)
		}
	}

	i18nDir := filepath.Join(pluginDir, "i18n")
	if gulu.File.IsDir(i18nDir) {
		langJSONs, readErr := os.ReadDir(i18nDir)
		if nil != readErr {
			logging.LogErrorf("read plugin [%s] i18n failed: %s", petal.Name, readErr)
		} else {
			var langFiles []string
			found := make(map[string]bool)
			for _, langJSON := range langJSONs {
				name := langJSON.Name()
				if langJSON.IsDir() || !strings.HasSuffix(name, ".json") {
					continue
				}
				langFiles = append(langFiles, name)
				found[name] = true
			}
			if 0 < len(langFiles) {

				candidates := make([]string, 0, 6)
				candidateSeen := make(map[string]bool, 6)
				for _, lang := range []string{Conf.Lang, "en"} {
					for _, name := range []string{lang, util.LangToLegacy(lang)} {
						fileName := name + ".json"
						if candidateSeen[fileName] {
							continue
						}
						candidateSeen[fileName] = true
						candidates = append(candidates, fileName)
					}
				}
				preferredLang := ""
				for _, c := range candidates {
					if found[c] {
						preferredLang = c
						break
					}
				}
				if "" == preferredLang {
					preferredLang = langFiles[0]
				}

				langFilePath := filepath.Join(i18nDir, preferredLang)
				if gulu.File.IsExist(langFilePath) {
					data, err = filelock.ReadFile(langFilePath)
					if err != nil {
						logging.LogErrorf("read plugin [%s] i18n failed: %s", petal.Name, err)
					} else {
						petal.I18n = map[string]any{}
						if err = gulu.JSON.UnmarshalJSON(data, &petal.I18n); err != nil {
							logging.LogErrorf("unmarshal plugin [%s] i18n failed: %s", petal.Name, err)
						}
					}
				}
			}
		}
	}
}

var petalsStoreLock = sync.Mutex{}

func savePetals(petals []*Petal) {
	petalsStoreLock.Lock()
	defer petalsStoreLock.Unlock()
	savePetals0(petals)
}

func savePetals0(petals []*Petal) {
	if 1 > len(petals) {
		petals = []*Petal{}
	}

	petalDir := filepath.Join(util.DataDir, "storage", "petal")
	confPath := filepath.Join(petalDir, "petals.json")
	data, err := gulu.JSON.MarshalIndentJSON(petals, "", "\t")
	if err != nil {
		logging.LogErrorf("marshal petals failed: %s", err)
		return
	}
	if err = filelock.WriteFile(confPath, data); err != nil {
		logging.LogErrorf("write petals [%s] failed: %s", confPath, err)
		return
	}
}

func getPetals() (ret []*Petal) {
	petalsStoreLock.Lock()
	defer petalsStoreLock.Unlock()

	ret = []*Petal{}
	petalDir := filepath.Join(util.DataDir, "storage", "petal")
	if err := os.MkdirAll(petalDir, 0755); err != nil {
		logging.LogErrorf("create petal dir [%s] failed: %s", petalDir, err)
		return
	}

	confPath := filepath.Join(petalDir, "petals.json")
	if !filelock.IsExist(confPath) {
		data, err := gulu.JSON.MarshalIndentJSON(ret, "", "\t")
		if err != nil {
			logging.LogErrorf("marshal petals failed: %s", err)
			return
		}
		if err = filelock.WriteFile(confPath, data); err != nil {
			logging.LogErrorf("write petals [%s] failed: %s", confPath, err)
			return
		}
		return
	}

	data, err := filelock.ReadFile(confPath)
	if err != nil {
		logging.LogErrorf("read petal file [%s] failed: %s", confPath, err)
		return
	}

	if err = gulu.JSON.UnmarshalJSON(data, &ret); err != nil {
		logging.LogErrorf("unmarshal petals failed: %s", err)
		return
	}

	var tmp []*Petal
	pluginsDir := filepath.Join(util.DataDir, "plugins")
	for _, petal := range ret {
		pluginJSONPath := filepath.Join(pluginsDir, petal.Name, "plugin.json")
		if filelock.IsExist(pluginJSONPath) {
			tmp = append(tmp, petal)
		} else {

			extensions.RemovePackageInfo("plugins", petal.Name)
		}
	}
	if len(tmp) != len(ret) {
		savePetals0(tmp)
		ret = tmp
	}
	if 1 > len(ret) {
		ret = []*Petal{}
	}
	return
}
