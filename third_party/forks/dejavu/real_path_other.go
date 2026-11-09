// SiYuan - https://github.com/siyuan-note/siyuan
// Copyright (c) 2020-present, b3log.org
// SPDX-License-Identifier: AGPL-3.0-or-later

//go:build !windows

package dejavu

import "path/filepath"

func resolveRealPath(path string) (string, error) {
	return filepath.EvalSymlinks(path)
}

func checkoutRenameWritable(path string) error {
	return nil
}
