package encryption

import (
	"bytes"
	"testing"
)

func TestAesDecryptShortCiphertext(t *testing.T) {
	key := bytes.Repeat([]byte{1}, 32)
	for length := 0; length < 28; length++ {
		if _, err := AesDecrypt(make([]byte, length), key); err == nil {
			t.Fatalf("ciphertext length %d accepted", length)
		}
	}
}

func TestAesRoundTripAndTampering(t *testing.T) {
	key := bytes.Repeat([]byte{2}, 32)
	for _, plain := range [][]byte{nil, []byte("snapshot data")} {
		ciphertext, err := AesEncrypt(plain, key)
		if err != nil {
			t.Fatal(err)
		}
		got, err := AesDecrypt(ciphertext, key)
		if err != nil || !bytes.Equal(got, plain) {
			t.Fatalf("round trip = %q, %v", got, err)
		}
		for _, index := range []int{0, len(ciphertext) - 1} {
			tampered := append([]byte(nil), ciphertext...)
			tampered[index] ^= 1
			if _, err = AesDecrypt(tampered, key); err == nil {
				t.Fatalf("tampering at %d accepted", index)
			}
		}
	}
	if _, err := AesDecrypt(make([]byte, 28), []byte("invalid")); err == nil {
		t.Fatal("invalid AES key accepted")
	}
}
