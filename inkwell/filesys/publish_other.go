//go:build !windows

// Scribli - Refactor your thinking
// SPDX-License-Identifier: AGPL-3.0-or-later

package filesys

import "os"

func publishNewFile(staged, destination string) error {
	return os.Link(staged, destination)
}
