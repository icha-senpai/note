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

package extensions

import (
	"os"
	"path/filepath"
	"runtime"

	"github.com/icha-senpai/note/inkwell/util"
	"github.com/icha-senpai/note/third_party/forks/logging"
)

func ParseInstalledPlugin(name, frontend string) (found bool, version, displayName string, incompatible, disabledInPublish, disallowInstall, inkwellIncompatible bool) {
	pluginsPath := filepath.Join(util.DataDir, "plugins")
	if !util.IsPathRegularDirOrSymlinkDir(pluginsPath) {
		return
	}

	pluginDirs, err := os.ReadDir(pluginsPath)
	if err != nil {
		logging.LogWarnf("read plugins folder failed: %s", err)
		return
	}

	for _, pluginDir := range pluginDirs {
		if !util.IsDirRegularOrSymlink(pluginDir) {
			continue
		}
		dirName := pluginDir.Name()
		if name != dirName {
			continue
		}

		plugin, parseErr := ParsePackageJSON(filepath.Join(util.DataDir, "plugins", dirName, "plugin.json"))
		if nil != parseErr || nil == plugin {
			return
		}

		found = true
		version = plugin.Version
		displayName = GetPreferredLocaleString(plugin.DisplayName, plugin.Name)
		incompatible = IsIncompatiblePlugin(plugin, frontend)
		disabledInPublish = plugin.DisabledInPublish
		disallowInstall = isBelowRequiredAppVersion(plugin)
		inkwellIncompatible = IsIncompatibleInkwellPlugin(plugin)
	}
	return
}

func IsIncompatiblePlugin(plugin *Package, frontend string) bool {
	backend := GetCurrentBackend()
	if !IsTargetSupported(plugin.Backends, backend) {
		return true
	}

	if "" == frontend {
		return false
	}

	if !IsTargetSupported(plugin.Frontends, frontend) {
		return true
	}

	return false
}

func IsIncompatibleInkwellPlugin(plugin *Package) bool {

	targets := plugin.Inkwells
	if targets == nil {
		targets = plugin.LegacyTargets
	}
	return len(targets) == 0 || !IsTargetSupported(targets, GetCurrentBackend())
}

var cachedBackend string

func GetCurrentBackend() string {
	if cachedBackend == "" {
		if util.Container == util.ContainerStd {
			cachedBackend = runtime.GOOS
		} else {
			cachedBackend = util.Container
		}
	}
	return cachedBackend
}

func IsTargetSupported(platforms []string, target string) bool {

	if len(platforms) == 0 {
		return true
	}
	for _, v := range platforms {
		if v == target || v == "all" {
			return true
		}
	}
	return false
}
