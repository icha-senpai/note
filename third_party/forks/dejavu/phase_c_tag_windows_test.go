package dejavu

import (
	"path/filepath"
	"testing"
	"time"

	"golang.org/x/sys/windows"
)

func TestPhaseCTagDeniedReadReturnsError(t *testing.T) {
	repo := phaseARepo(t)
	index := phaseCIndex(t, repo, 1, time.Now())
	if err := repo.AddTag(index.ID, "locked"); err != nil {
		t.Fatal(err)
	}
	name, err := windows.UTF16PtrFromString(filepath.Join(repo.Path, "refs", "tags", "locked"))
	if err != nil {
		t.Fatal(err)
	}
	handle, err := windows.CreateFile(name, windows.GENERIC_READ, 0, nil, windows.OPEN_EXISTING, windows.FILE_ATTRIBUTE_NORMAL, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer windows.CloseHandle(handle)
	if _, err = repo.GetTagLogs(); err == nil {
		t.Fatal("locked tag read succeeded")
	}
}
