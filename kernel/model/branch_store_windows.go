package model

import (
	"bytes"
	"errors"
	"unsafe"

	"golang.org/x/sys/windows"
)

func init() {
	protectBranchData = func(data, context []byte, seal bool) ([]byte, error) {
		if len(data) == 0 || uint64(len(data)) > 1<<32-1 {
			return nil, errors.New("invalid branch envelope size")
		}
		in := windows.DataBlob{Size: uint32(len(data)), Data: &data[0]}
		entropy := windows.DataBlob{Size: uint32(len(context)), Data: &context[0]}
		var out windows.DataBlob
		var err error
		if seal {
			err = windows.CryptProtectData(&in, nil, &entropy, 0, nil, windows.CRYPTPROTECT_UI_FORBIDDEN, &out)
		} else {
			err = windows.CryptUnprotectData(&in, nil, &entropy, 0, nil, windows.CRYPTPROTECT_UI_FORBIDDEN, &out)
		}
		if err != nil {
			return nil, err
		}
		defer windows.LocalFree(windows.Handle(unsafe.Pointer(out.Data)))
		buffer := unsafe.Slice(out.Data, out.Size)
		defer clear(buffer)
		return bytes.Clone(buffer), nil
	}
}
