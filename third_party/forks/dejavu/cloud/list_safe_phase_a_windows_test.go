package cloud

import (
	"os"
	"os/exec"
	"path/filepath"
	"testing"
)

func TestPhaseALocalListingRejectsJunction(t *testing.T) {
	root := t.TempDir()
	repo := filepath.Join(root, "main")
	refs := filepath.Join(repo, "refs")
	outside := filepath.Join(root, "outside")
	for _, dir := range []string{refs, outside} {
		if err := os.MkdirAll(dir, 0755); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(outside, "secret"), []byte("outside"), 0644); err != nil {
		t.Fatal(err)
	}
	link := filepath.Join(refs, "tags")
	if output, err := exec.Command("cmd", "/c", "mklink", "/J", link, outside).CombinedOutput(); err != nil {
		t.Fatalf("create fixture junction: %v %s", err, output)
	}
	client := NewLocal(&BaseCloud{Conf: &Conf{Dir: "main", Local: &ConfLocal{Endpoint: root}}})
	if got, err := client.ListObjects("refs/"); err == nil || got != nil {
		t.Fatalf("followed child junction: %+v %v", got, err)
	}
	alias := filepath.Join(root, "alias")
	if output, err := exec.Command("cmd", "/c", "mklink", "/J", alias, repo).CombinedOutput(); err != nil {
		t.Fatalf("create configured-root junction: %v %s", err, output)
	}
	aliasClient := NewLocal(&BaseCloud{Conf: &Conf{Dir: "alias", Local: &ConfLocal{Endpoint: root}}})
	if got, err := aliasClient.ListObjects("missing/"); err != nil || len(got) != 0 {
		t.Fatalf("configured root alias rejected: %+v %v", got, err)
	}
}
