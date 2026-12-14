// DejaVu - Data snapshot and sync.
// Copyright (c) 2022-present, Scribli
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

package entity

import (
	"bytes"
	"strconv"
	"strings"

	"github.com/icha-senpai/note/third_party/forks/dejavu/util"
)

type File struct {
	ID      string   `json:"id"` // Hash
	Path    string   `json:"path"`
	Size    int64    `json:"size"`
	Updated int64    `json:"updated"`
	Chunks  []string `json:"chunks"`
}

func NewFile(path string, size int64, updated int64) (ret *File) {
	ret = &File{
		Path:    path,
		Size:    size,
		Updated: updated,
	}
	buf := bytes.Buffer{}
	buf.WriteString(ret.Path)
	buf.WriteString(strconv.FormatInt(ret.Updated/1000, 10))
	ret.ID = util.Hash(buf.Bytes())
	return
}

func (f *File) SecUpdated() int64 {
	return f.Updated / 1000
}

// Independent devices can write the same monthly log in the same second.
// Bind new study objects to their ordered content as well as their path.
func (f *File) StudyID() string {
	if !strings.HasPrefix(f.Path, "/storage/riff/") || len(f.Chunks) == 0 {
		return ""
	}
	return util.Hash([]byte("riff-v2\x00" + f.Path + "\x00" + strconv.FormatInt(f.Updated, 10) + "\x00" +
		strconv.FormatInt(f.Size, 10) + "\x00" + strings.Join(f.Chunks, "\x00")))
}

func (f *File) ValidID() bool {
	return strings.EqualFold(NewFile(f.Path, f.Size, f.Updated).ID, f.ID) ||
		f.ID != "" && strings.EqualFold(f.StudyID(), f.ID)
}
