//go:build windows

package dejavu

import (
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"

	"github.com/icha-senpai/note/third_party/forks/dejavu/entity"
	"golang.org/x/sys/windows"
)

func TestPhaseACheckoutJunctionBoundary(t *testing.T) {
	repo := phaseARepo(t)
	when := time.Now().Add(-time.Hour).Truncate(time.Second)
	phaseAWrite(t, repo, "inside/doc.sy", "inside", when)
	index := phaseAIndex(t, repo)
	original := phaseAFile(t, repo, index, "/inside/doc.sy")
	outside := t.TempDir()
	for _, test := range []struct {
		name   string
		target string
		allow  bool
	}{
		{"inside-alias", filepath.Join(repo.DataPath, "inside"), true},
		{"outside-alias", outside, false},
	} {
		alias := filepath.Join(repo.DataPath, test.name)
		if output, err := exec.Command("cmd", "/c", "mklink", "/J", alias, test.target).CombinedOutput(); err != nil {
			t.Fatalf("create junction: %v %s", err, output)
		}
		file := entity.NewFile("/"+test.name+"/doc.sy", original.Size, original.Updated)
		file.Chunks = original.Chunks
		if err := repo.store.PutFile(file); err != nil {
			t.Fatal(err)
		}
		err := repo.checkoutBatch(repo.DataPath, []*entity.File{file}, nil, nil)
		if (err == nil) != test.allow {
			t.Fatalf("%s: %v", test.name, err)
		}
	}
	if _, err := os.Stat(filepath.Join(outside, "doc.sy")); !os.IsNotExist(err) {
		t.Fatalf("outside junction was written: %v", err)
	}
	alias := entity.NewFile("/inside-alias/doc.sy", original.Size, original.Updated)
	alias.Chunks = original.Chunks
	if err := repo.checkoutBatch(repo.DataPath, []*entity.File{original, alias}, nil, nil); err == nil {
		t.Fatal("accepted duplicate canonical destinations through junction")
	}
}

func TestPhaseACheckoutLaterSharingViolation(t *testing.T) {
	repo := phaseARepo(t)
	when := time.Now().Add(-time.Hour).Truncate(time.Second)
	a := phaseAWrite(t, repo, "a.txt", "old-a", when)
	b := phaseAWrite(t, repo, "b.txt", "old-b", when)
	index := phaseAIndex(t, repo)
	phaseAWrite(t, repo, "a.txt", "new-a", when)
	phaseAWrite(t, repo, "b.txt", "new-b", when)
	name, err := windows.UTF16PtrFromString(b)
	if err != nil {
		t.Fatal(err)
	}
	handle, err := windows.CreateFile(name, windows.GENERIC_READ, windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE,
		nil, windows.OPEN_EXISTING, windows.FILE_ATTRIBUTE_NORMAL, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer windows.CloseHandle(handle)
	if _, _, err = repo.Checkout(index.ID, nil); err == nil {
		t.Fatal("accepted later target without delete sharing")
	}
	for path, want := range map[string]string{a: "new-a", b: "new-b"} {
		data, readErr := os.ReadFile(path)
		if readErr != nil || string(data) != want {
			t.Fatalf("locked checkout changed %s: %q %v", path, data, readErr)
		}
	}
}
