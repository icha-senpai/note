package util

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func TestWindowsPathBoundary(t *testing.T) {
	home, workspace := t.TempDir(), t.TempDir()
	oldHome, oldWorkspace := HomeDir, WorkspaceDir
	HomeDir, WorkspaceDir = home, workspace
	t.Cleanup(func() { HomeDir, WorkspaceDir = oldHome, oldWorkspace })
	sensitive := filepath.Join(home, ".ssh", "key")
	for _, p := range []string{
		`\\?\` + sensitive,
		`\\.\` + sensitive,
		`\??\` + sensitive,
		`\\?\GLOBALROOT\Device\HarddiskVolume1\secret`,
		`\\.\PhysicalDrive0`,
		`\\?\C:relative`,
		`\\?\UNC\localhost`,
	} {
		if !IsSensitivePath(p) {
			t.Errorf("sensitive alias admitted: %q", p)
		}
	}
	if IsSensitivePath(`\\?\` + filepath.Join(workspace, "data", "assets", "image.png")) {
		t.Error("workspace asset alias denied")
	}
}

func TestWindowsPathBoundaryJunction(t *testing.T) {
	root := t.TempDir()
	target := filepath.Join(root, "workspace")
	link := filepath.Join(root, "junction")
	if err := os.MkdirAll(filepath.Join(target, "data"), 0700); err != nil {
		t.Fatal(err)
	}
	if output, err := exec.Command("cmd", "/c", "mklink", "/J", link, target).CombinedOutput(); err != nil {
		t.Fatalf("create junction: %v: %s", err, output)
	}
	got := ResolveLongestExistingParent(filepath.Join(link, "data", "new", "file"))
	want := filepath.Join(target, "data", "new", "file")
	if !strings.EqualFold(got, want) {
		t.Fatalf("resolved %q, want %q", got, want)
	}
	oldWorkspace := WorkspaceDir
	WorkspaceDir = target
	t.Cleanup(func() { WorkspaceDir = oldWorkspace })
	if !IsAbsPathInWorkspace(filepath.Join(link, "data", "new", "file")) {
		t.Fatal("workspace junction was not recognized")
	}
	if IsAbsPathInWorkspace(filepath.Join(root, "workspace-sibling", "file")) {
		t.Fatal("workspace prefix sibling was admitted")
	}
}
