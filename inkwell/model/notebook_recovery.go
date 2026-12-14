// Scribli - Refactor your thinking
// SPDX-License-Identifier: AGPL-3.0-or-later

package model

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"

	"github.com/icha-senpai/note/inkwell/conf"
	"github.com/icha-senpai/note/inkwell/util"
	"github.com/icha-senpai/note/third_party/forks/lute/ast"
)

// Do not call ListNotebooks here: discovery may reconstruct missing config.
// A recovery inspection must leave the evidence intact, even on a locked box.
func recoveryMetadata(path string, target any) string {
	if util.IsSymlinkPath(filepath.Dir(path)) || util.IsSymlinkPath(path) {
		return "unreadable"
	}
	data, err := os.ReadFile(path)
	if os.IsNotExist(err) {
		return "missing"
	}
	if err != nil {
		return "unreadable"
	}
	if json.Unmarshal(data, target) != nil || bytes.Equal(bytes.TrimSpace(data), []byte("null")) {
		return "invalid"
	}
	return "present"
}

func envelopeStatus(state string, enc *conf.BoxEncryption) string {
	if state != "present" {
		return state
	}
	if enc == nil {
		return "missing"
	}
	if enc.Spec < 0 || enc.Spec > boxEncryptionSpec || !util.ValidEncryptionFrame(enc.WrappedDEK, enc.WrapNonce, 32) {
		return "invalid"
	}
	return "present"
}

func inspectRecoveryBoxes() (boxes []map[string]any, complete bool) {
	boxes = []map[string]any{}
	dirs, err := os.ReadDir(util.DataDir)
	if err != nil {
		return boxes, false
	}
	complete = true
	for _, dir := range dirs {
		id := dir.Name()
		if !ast.IsNodeIDPattern(id) {
			continue
		}
		root := filepath.Join(util.DataDir, id)
		meta := filepath.Join(root, ".scribli")
		if util.IsSymlinkPath(root) || util.IsSymlinkPath(meta) {
			complete = false
			continue
		}
		if !dir.IsDir() {
			continue
		}
		var cfg conf.BoxConf
		var backup conf.BoxEncryption
		primary := recoveryMetadata(filepath.Join(meta, "conf.json"), &cfg)
		copyState := recoveryMetadata(notebookCryptBackupPath(id), &backup)
		if primary != "present" || copyState == "unreadable" {
			complete = false
		}
		if !cfg.Encrypted && cfg.BoxCrypt == nil && copyState == "missing" {
			continue
		}
		if !cfg.Encrypted && primary == "present" {
			primary = "invalid"
		}
		primary = envelopeStatus(primary, cfg.BoxCrypt)
		copyState = envelopeStatus(copyState, &backup)
		matched := primary == "present" && copyState == "present" && bytes.Equal(cfg.BoxCrypt.WrappedDEK, backup.WrappedDEK) && cfg.BoxCrypt.Spec == backup.Spec
		boxes = append(boxes, map[string]any{"id": id, "name": cfg.Name, "unlocked": IsBoxUnlocked(id), "primary": primary, "backup": copyState, "matched": matched})
	}
	return
}

func recoveryBackupStatus(current conf.NotebookCrypto) string {
	var backup conf.NotebookCrypto
	if state := recoveryMetadata(notebookCryptoBackupPath(), &backup); state != "present" {
		return state
	}
	conf.UpgradeSpec(&backup)
	_, err := util.ValidateArgon2Params(backup.KDFParams)
	if err != nil || !backup.Enabled || backup.Spec != conf.CurrentNotebookCryptoSpec || backup.Checksum != computeBackupChecksum(&backup) ||
		len(backup.KEKMAC) != sha256.Size || len(backup.MasterSalt) != 16 || !util.ValidEncryptionFrame(backup.KEKVerifier, backup.VerifierNonce, len(kekVerifierMagic)) {
		return "invalid"
	}
	if !current.Enabled {
		return "available"
	}
	if !bytes.Equal(current.MasterSalt, backup.MasterSalt) || !bytes.Equal(current.KEKVerifier, backup.KEKVerifier) || current.KDFParams != backup.KDFParams {
		return "different"
	}
	return "consistent"
}

func recoveryMigration() (state string, ids []string) {
	var migration masterPasswordMigration
	state = recoveryMetadata(masterPasswordMigrationPath(), &migration)
	if state != "present" {
		return state, nil
	}
	if !migration.valid() {
		return "invalid", nil
	}
	for _, entry := range migration.Boxes {
		ids = append(ids, entry.BoxID)
	}
	return state, ids
}

func (m *masterPasswordMigration) valid() bool {
	var params util.Argon2Params
	if len(m.OldVerifier) == 0 || !util.ValidEncryptionFrame(m.NewVerifier, m.NewVerifierNonce, len(kekVerifierMagic)) ||
		json.Unmarshal(m.NewKDFParams, &params) != nil || params.KeyLength == 0 {
		return false
	}
	if _, err := util.ValidateArgon2Params(params); err != nil {
		return false
	}
	seen := map[string]bool{}
	for _, entry := range m.Boxes {
		if !ast.IsNodeIDPattern(entry.BoxID) || seen[entry.BoxID] || entry.NewSpec != boxEncryptionSpec ||
			!util.ValidEncryptionFrame(entry.NewWrappedDEK, entry.NewWrapNonce, 32) {
			return false
		}
		seen[entry.BoxID] = true
	}
	return true
}

// Validate every replacement before changing either copy of any envelope.
func (m *masterPasswordMigration) preflight(kek []byte) error {
	if !m.valid() {
		return errMasterPasswordMigrationPending
	}
	covered := map[string]bool{}
	for _, entry := range m.Boxes {
		covered[entry.BoxID] = true
		raw, err := util.DecryptWithAAD(kek, entry.NewWrappedDEK, wrappedDEKAAD(entry.BoxID))
		clear(raw)
		if err != nil || len(raw) != 32 {
			return errMasterPasswordMigrationPending
		}
		root := filepath.Join(util.DataDir, entry.BoxID)
		info, err := os.Stat(root)
		if err != nil || !info.IsDir() || util.IsSymlinkPath(root) || util.IsSymlinkPath(notebookCryptBackupPath(entry.BoxID)) {
			return errMasterPasswordMigrationPending
		}
		var cfg conf.BoxConf
		state := recoveryMetadata(filepath.Join(root, ".scribli", "conf.json"), &cfg)
		if state != "missing" && (state != "present" || !cfg.Encrypted) {
			return errMasterPasswordMigrationPending
		}
	}
	dirs, err := os.ReadDir(util.DataDir)
	if err != nil {
		return errMasterPasswordMigrationPending
	}
	for _, dir := range dirs {
		id := dir.Name()
		if !ast.IsNodeIDPattern(id) || covered[id] {
			continue
		}
		root := filepath.Join(util.DataDir, id)
		if util.IsSymlinkPath(root) {
			return errMasterPasswordMigrationPending
		}
		if !dir.IsDir() {
			continue
		}
		var cfg conf.BoxConf
		if recoveryMetadata(filepath.Join(root, ".scribli", "conf.json"), &cfg) != "present" || cfg.Encrypted || cfg.BoxCrypt != nil {
			return errMasterPasswordMigrationPending
		}
		if _, err = os.Lstat(notebookCryptBackupPath(id)); !os.IsNotExist(err) {
			return errMasterPasswordMigrationPending
		}
	}
	return nil
}

func EncryptedNotebookStatus() map[string]any {
	notebookCryptoMu.Lock()
	defer notebookCryptoMu.Unlock()
	Conf.m.RLock()
	current := *Conf.NotebookCrypto
	Conf.m.RUnlock()
	boxes, complete := inspectRecoveryBoxes()
	backup := recoveryBackupStatus(current)
	migration, ids := recoveryMigration()
	history, err := scanEncryptedNotebookHistory()
	complete = complete && err == nil && migration != "invalid" && migration != "unreadable" && backup != "unreadable"
	return map[string]any{"enabled": current.Enabled, "boxes": boxes, "count": len(boxes), "scanComplete": complete,
		"backupStatus": backup, "migrationStatus": migration, "migrationPending": migration != "missing", "migrationBoxes": ids,
		"hasHistoryDependency": history || err != nil, "historyChecked": err == nil}
}

func checkRecoveryBeforeDisable() error {
	if state, _ := recoveryMigration(); state != "missing" {
		return errors.New("resolve the master password migration before disabling encryption")
	}
	boxes, complete := inspectRecoveryBoxes()
	if !complete {
		return errors.New("cannot verify notebook recovery metadata")
	}
	if len(boxes) > 0 {
		return errors.New("cannot disable encryption while notebook recovery material exists")
	}
	return nil
}
