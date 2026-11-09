package dejavu

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"

	"golang.org/x/sys/windows"
)

func TestPhaseBCheckoutReportsRealPartialRename(t *testing.T) {
	repo := phaseARepo(t)
	when := time.Now().Add(-time.Hour)
	first := phaseAWrite(t, repo, "a.sy", "snapshot-a", when)
	second := phaseAWrite(t, repo, "b.sy", "snapshot-b", when)
	snapshot := phaseAIndex(t, repo)
	phaseAWrite(t, repo, "a.sy", "working-a", when.Add(time.Minute))
	phaseAWrite(t, repo, "b.sy", "working-b", when.Add(time.Minute))
	backup := phaseAIndex(t, repo)

	originalRename := renameCheckoutFile
	var calls int
	var observations int
	var observedBeforeSecond bool
	renameCheckoutFile = func(from, to string) error {
		calls++
		if calls != 2 {
			return originalRename(from, to)
		}
		observedBeforeSecond = observations > 0
		name, err := windows.UTF16PtrFromString(to)
		if err != nil {
			return err
		}
		handle, err := windows.CreateFile(name, windows.GENERIC_READ, windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE,
			nil, windows.OPEN_EXISTING, windows.FILE_ATTRIBUTE_NORMAL, 0)
		if err != nil {
			return err
		}
		defer windows.CloseHandle(handle)
		return originalRename(from, to)
	}
	defer func() { renameCheckoutFile = originalRename }()
	_, _, changed, err := repo.CheckoutWithChanges(snapshot.ID, map[string]interface{}{}, func() { observations++ })
	var linkErr *os.LinkError
	if calls != 2 || !changed || !observedBeforeSecond || !errors.As(err, &linkErr) || linkErr.Op != "rename" {
		t.Fatalf("changed=%v calls=%d observed=%v err=%v", changed, calls, observedBeforeSecond, err)
	}
	firstData, firstErr := os.ReadFile(first)
	secondData, secondErr := os.ReadFile(second)
	if firstErr != nil || secondErr != nil || string(firstData) != "snapshot-a" || string(secondData) != "working-b" {
		t.Fatalf("actual disk state: %q (%v), %q (%v)", firstData, firstErr, secondData, secondErr)
	}
	for _, name := range []string{"/a.sy", "/b.sy"} {
		file := phaseAFile(t, repo, backup, name)
		if _, err = repo.OpenFile(file); err != nil {
			t.Fatalf("backup %s invalid: %v", name, err)
		}
	}
}

func TestPhaseBCheckoutObservesRootCreation(t *testing.T) {
	repo := phaseARepo(t)
	phaseAWrite(t, repo, "a.sy", "snapshot", time.Now().Add(-time.Hour))
	snapshot := phaseAIndex(t, repo)
	repo.DataPath = filepath.Join(t.TempDir(), "new-data")
	var observations int
	var rootFirst bool
	_, _, changed, err := repo.CheckoutWithChanges(snapshot.ID, map[string]interface{}{}, nil, func() {
		observations++
		if observations == 1 {
			_, rootErr := os.Stat(repo.DataPath)
			_, fileErr := os.Stat(filepath.Join(repo.DataPath, "a.sy"))
			rootFirst = rootErr == nil && errors.Is(fileErr, os.ErrNotExist)
		}
	})
	if err != nil || !changed || !rootFirst || observations < 2 {
		t.Fatalf("root observation: changed=%v rootFirst=%v count=%d err=%v", changed, rootFirst, observations, err)
	}
}

func TestPhaseBCheckoutNoChangePreflightFailure(t *testing.T) {
	repo := phaseARepo(t)
	_, _, changed, err := repo.CheckoutWithChanges("invalid", map[string]interface{}{})
	if err == nil || changed {
		t.Fatalf("invalid checkout changed=%v err=%v", changed, err)
	}
}
