package dejavu

import (
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/icha-senpai/note/third_party/forks/dejavu/cloud"
)

func TestManualSyncPreviewAndStaleConfirmation(t *testing.T) {
	remote := t.TempDir()
	device := func(id string) *Repo {
		r := phaseARepo(t)
		r.DeviceID = id
		r.cloud = cloud.NewLocal(&cloud.BaseCloud{Conf: &cloud.Conf{
			RepoPath: r.Path, Dir: "main", Local: &cloud.ConfLocal{Endpoint: remote},
		}})
		return r
	}
	a, b := device("a"), device("b")
	now := time.Now()
	phaseAWrite(t, a, "assets/a.txt", "first", now)
	first := phaseAIndex(t, a)
	ctx := map[string]any{}
	preview, err := a.PreviewSync(ctx)
	if err != nil || preview.Local != 1 || preview.CloudID != "" {
		t.Fatalf("new remote: %+v, %v", preview, err)
	}
	if _, err = a.SyncUploadChecked(ctx, preview); err != nil {
		t.Fatal(err)
	}
	phaseAWrite(t, b, "assets/b.txt", "second", now)
	phaseAIndex(t, b)
	preview, err = b.PreviewSync(ctx)
	if err != nil || preview.CloudID != first.ID || preview.Remote != 1 || preview.Local != 1 {
		t.Fatalf("two devices: %+v, %v", preview, err)
	}
	phaseAWrite(t, a, "assets/a.txt", "changed", now.Add(5*time.Second))
	second := phaseAIndex(t, a)
	if _, err = a.SyncUpload(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err = b.SyncUploadChecked(ctx, preview); !errors.Is(err, ErrSyncChanged) {
		t.Fatalf("stale upload: %v", err)
	}
	if _, _, err = b.SyncDownloadChecked(ctx, preview); !errors.Is(err, ErrSyncChanged) {
		t.Fatalf("stale download: %v", err)
	}
	preview, err = b.PreviewSync(ctx)
	if err != nil || preview.CloudID != second.ID {
		t.Fatalf("newer snapshot lost: %+v, %v", preview, err)
	}
	phaseAWrite(t, b, "assets/b.txt", "local edit", now.Add(10*time.Second))
	phaseAIndex(t, b)
	if _, _, err = b.SyncDownloadChecked(ctx, preview); !errors.Is(err, ErrSyncChanged) {
		t.Fatalf("unpreviewed local changes: %v", err)
	}
}

func TestPublishRejectsConcurrentChangeAndLostLease(t *testing.T) {
	r := phaseARepo(t)
	r.cloud = cloud.NewLocal(&cloud.BaseCloud{Conf: &cloud.Conf{
		RepoPath: r.Path, Dir: "main", Local: &cloud.ConfLocal{Endpoint: t.TempDir()},
	}})
	if err := r.tryLockCloud(r.DeviceID, nil); err != nil {
		t.Fatal(err)
	}
	defer r.unlockCloud(nil)
	base, err := r.readSyncBase()
	if err != nil {
		t.Fatal(err)
	}
	id := strings.Repeat("a", 40)
	if _, err = r.cloud.UploadBytes("refs/latest", []byte(id), true); err != nil {
		t.Fatal(err)
	}
	if _, err = r.publishLatest(base, strings.Repeat("b", 40)); !errors.Is(err, ErrSyncChanged) {
		t.Fatalf("stale publication: %v", err)
	}
	base, err = r.readSyncBase()
	if err != nil {
		t.Fatal(err)
	}
	if _, err = r.cloud.UploadBytes(lockSyncKey, []byte(`{"leaseID":"another"}`), true); err != nil {
		t.Fatal(err)
	}
	if _, err = r.publishLatest(base, strings.Repeat("b", 40)); !errors.Is(err, ErrCloudLocked) {
		t.Fatalf("lost lease: %v", err)
	}
	if data, err := r.cloud.DownloadObject("refs/latest"); err != nil || string(data) != id {
		t.Fatalf("reference overwritten: %s, %v", data, err)
	}
}

func TestSyncRefusesIncompleteStoredChunk(t *testing.T) {
	r := phaseARepo(t)
	r.cloud = cloud.NewLocal(&cloud.BaseCloud{Conf: &cloud.Conf{
		RepoPath: r.Path, Dir: "main", Local: &cloud.ConfLocal{Endpoint: t.TempDir()},
	}})
	phaseAWrite(t, r, "assets/a.txt", "first", time.Now())
	idx := phaseAIndex(t, r)
	id := phaseAFile(t, r, idx, "/assets/a.txt").Chunks[0]
	if _, err := r.cloud.UploadBytes("objects/"+id[:2]+"/"+id[2:], []byte("partial"), true); err != nil {
		t.Fatal(err)
	}
	if _, err := r.SyncUpload(map[string]any{}); err == nil {
		t.Fatal("incomplete chunk accepted")
	}
	if _, err := r.cloud.DownloadObject("refs/latest"); !errors.Is(err, cloud.ErrCloudObjectNotFound) {
		t.Fatalf("published incomplete snapshot: %v", err)
	}
}
