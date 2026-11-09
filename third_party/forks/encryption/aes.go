// Copyright (c) 2021-present, Scribli

package encryption

import (
	"crypto/aes"
	"crypto/cipher"
	"errors"
)

func AesEncrypt(data, key []byte) (ret []byte, err error) {
	block, err := aes.NewCipher(key)
	if nil != err {
		return
	}

	aesgcm, err := cipher.NewGCM(block)
	if nil != err {
		return
	}

	nonce, err := getRandomData(12)
	if nil != err {
		return
	}

	data = aesgcm.Seal(nil, nonce, data, nil)
	ret = append(nonce, data...)
	return
}

func AesDecrypt(cryptData, key []byte) (ret []byte, err error) {
	block, err := aes.NewCipher(key)
	if nil != err {
		return
	}

	aesgcm, err := cipher.NewGCM(block)
	if nil != err {
		return
	}

	nonceSize := aesgcm.NonceSize()
	if len(cryptData) < nonceSize+aesgcm.Overhead() {
		return nil, errors.New("ciphertext is too short")
	}
	nonce := cryptData[:nonceSize]
	ret = cryptData[nonceSize:]
	ret, err = aesgcm.Open(nil, nonce, ret, nil)
	return
}
