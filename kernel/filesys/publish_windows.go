// Scribli - Refactor your thinking
// SPDX-License-Identifier: AGPL-3.0-or-later

package filesys

import "golang.org/x/sys/windows"

// Move without MOVEFILE_REPLACE_EXISTING, including on volumes without hard links.
func publishNewFile(staged, destination string) error {
	from, err := windows.UTF16PtrFromString(staged)
	if err != nil {
		return err
	}
	to, err := windows.UTF16PtrFromString(destination)
	if err != nil {
		return err
	}
	return windows.MoveFileEx(from, to, 0)
}
