package model

import (
	"path/filepath"
	"testing"

	appconf "github.com/icha-senpai/note/inkwell/conf"
	"github.com/icha-senpai/note/inkwell/util"
)

func TestSyncIndexWaitsForDataPutFileOnly(t *testing.T) {
	old := util.DataDir
	t.Cleanup(func() { util.DataDir = old })
	root := t.TempDir()
	util.DataDir = filepath.Join(root, "data")
	defer HoldPutFileForSync(filepath.Join(root, "data-other", "ignore"))()
	release := HoldPutFileForSync(filepath.Join(util.DataDir, "assets", "image.png"))
	if syncFileBarrier.TryLock() {
		syncFileBarrier.Unlock()
		t.Fatal("sync could index a partially written file")
	}
	release()
	if !syncFileBarrier.TryLock() {
		t.Fatal("unrelated putFile blocked sync")
	}
	syncFileBarrier.Unlock()
}

func TestDisabledSyncProviderIsNeverOnline(t *testing.T) {
	originalConf := Conf
	t.Cleanup(func() { Conf = originalConf })

	Conf = NewAppConf()
	Conf.Sync = &appconf.Sync{Provider: appconf.ProviderDisabled}

	if isProviderOnline(true) {
		t.Fatal("disabled sync provider reported online")
	}
}
