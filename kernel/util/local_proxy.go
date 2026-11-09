// SiYuan - https://github.com/siyuan-note/siyuan
// Copyright (c) 2020-present, b3log.org
// SPDX-License-Identifier: AGPL-3.0-or-later

package util

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"net/http"
)

const LocalProxyHeader = "X-Scribli-Local-Proxy"

var LocalProxyToken = newLocalProxyToken()

func newLocalProxyToken() string {
	buf := make([]byte, 32)
	if _, err := rand.Read(buf); err != nil {
		panic(err)
	}
	return hex.EncodeToString(buf)
}

func IsLocalProxyRequest(request *http.Request) bool {
	return request != nil && subtle.ConstantTimeCompare([]byte(LocalProxyToken), []byte(request.Header.Get(LocalProxyHeader))) == 1
}

func HasForwardedHeaders(request *http.Request) bool {
	if request == nil {
		return false
	}
	for _, name := range []string{"X-Forwarded-For", "X-Forwarded-Host", "X-Forwarded-Proto", "X-Real-IP", "Forwarded"} {
		if len(request.Header.Values(name)) != 0 {
			return true
		}
	}
	return false
}
