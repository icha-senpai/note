package dejavu

import (
	"os"
	"testing"
	"time"
)

func TestPhaseBShortEncryptedChunk(t *testing.T) {
	repo := phaseARepo(t)
	phaseAWrite(t, repo, "doc.sy", "first", time.Now().Add(-time.Hour))
	index := phaseAIndex(t, repo)
	file := phaseAFile(t, repo, index, "/doc.sy")
	_, object := repo.store.AbsPath(file.Chunks[0])
	for length := 0; length < 28; length++ {
		if err := os.WriteFile(object, make([]byte, length), 0644); err != nil {
			t.Fatal(err)
		}
		if _, err := repo.store.GetChunk(file.Chunks[0]); err == nil {
			t.Fatalf("accepted truncated ciphertext of length %d", length)
		}
	}
}
