// DejaVu - Data snapshot and sync.
// Copyright (c) 2022-present, Scribli
//
// This program is free software: you can redistribute it and/or modify
// it under the terms of the GNU Affero General Public License as published by
// the Free Software Foundation, either version 3 of the License, or
// (at your option) any later version.
//
// This program is distributed in the hope that it will be useful,
// but WITHOUT ANY WARRANTY; without even the implied warranty of
// MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
// GNU Affero General Public License for more details.
//
// You should have received a copy of the GNU Affero General Public License
// along with this program.  If not, see <https://www.gnu.org/licenses/>.

package dejavu

import (
	"crypto/rand"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/icha-senpai/note/third_party/forks/dejavu/cloud"
	"github.com/icha-senpai/note/third_party/forks/eventbus"
	"github.com/icha-senpai/note/third_party/forks/gulu"
	"github.com/icha-senpai/note/third_party/forks/logging"
)

var (
	ErrLockCloudFailed = errors.New("lock cloud repo failed")
	ErrCloudLocked     = errors.New("cloud repo is locked")
)

const (
	lockSyncKey = "lock-sync"
)

func (repo *Repo) unlockCloud(context map[string]interface{}) {
	repo.stopRefresh <- struct{}{}
	var err error
	for i := 0; i < 3; i++ {
		if repo.checkCloudLease() != nil {
			return
		}
		eventbus.Publish(eventbus.EvtCloudUnlock, context)
		err = repo.cloud.RemoveObject(lockSyncKey)
		if nil == err {
			return
		}
	}

	if errors.Is(err, cloud.ErrCloudAuthFailed) {
		return
	}

	logging.LogErrorf("unlock cloud repo failed: %s", err)
	return
}

func (repo *Repo) checkCloudLease() error {
	data, err := repo.cloud.DownloadObject(lockSyncKey)
	if err != nil {
		return err
	}
	var lease struct {
		LeaseID string `json:"leaseID"`
	}
	if err = gulu.JSON.UnmarshalJSON(data, &lease); err != nil || lease.LeaseID == "" || lease.LeaseID != repo.leaseID {
		return ErrCloudLocked
	}
	return nil
}

func (repo *Repo) tryLockCloud(currentDeviceID string, context map[string]interface{}) (err error) {
	repo.leaseID = rand.Text()
	for i := 0; i < 3; i++ {
		err = repo.lockCloud(currentDeviceID, context)
		if nil != err {
			if errors.Is(err, ErrCloudLocked) {
				logging.LogInfof("cloud repo is locked, retry after 5s")
				time.Sleep(5 * time.Second)
				continue
			}
			return
		}

		repo.stopRefresh = make(chan struct{})
		go func() {
			ticker := time.NewTicker(30 * time.Second)
			defer ticker.Stop()
			for {
				select {
				case <-repo.stopRefresh:
					return
				case <-ticker.C:
					if repo.checkCloudLease() != nil {
						continue
					}
					if refershErr := repo.lockCloud0(currentDeviceID); nil != refershErr {
						logging.LogErrorf("refresh cloud repo lock failed: %s", refershErr)
					}
				}
			}
		}()

		return
	}
	return
}

func (repo *Repo) lockCloud(currentDeviceID string, context map[string]interface{}) (err error) {
	eventbus.Publish(eventbus.EvtCloudLock, context)
	data, err := repo.cloud.DownloadObject(lockSyncKey)
	if errors.Is(err, cloud.ErrCloudObjectNotFound) {
		err = repo.lockCloud0(currentDeviceID)
		return
	}
	if err != nil {
		return err
	}

	content := map[string]interface{}{}
	err = gulu.JSON.UnmarshalJSON(data, &content)
	if nil != err {
		logging.LogErrorf("unmarshal lock sync failed: %s", err)
		err = repo.cloud.RemoveObject(lockSyncKey)
		if nil != err {
			logging.LogErrorf("remove unmarshalled lock sync failed: %s", err)
		} else {
			err = repo.lockCloud0(currentDeviceID)
		}

		if ok, retErr := parseErr(err); ok {
			return retErr
		}
		return
	}

	deviceID, validDevice := content["deviceID"].(string)
	stamp, validTime := content["time"].(float64)
	if !validDevice || !validTime {
		return ErrLockCloudFailed
	}
	t := int64(stamp)
	now := time.Now()
	lockTime := time.UnixMilli(t)
	if now.After(lockTime.Add(65*time.Second)) || deviceID == currentDeviceID {
		err = repo.lockCloud0(currentDeviceID)
		return
	}

	logging.LogWarnf("cloud repo is locked by device [%s] at [%s], will retry after 30s", content["deviceID"].(string), lockTime.Format("2006-01-02 15:04:05"))
	err = ErrCloudLocked
	return
}

func (repo *Repo) lockCloud0(currentDeviceID string) (err error) {
	if !gulu.File.IsDir(repo.Path) {
		if err = os.MkdirAll(repo.Path, 0755); nil != err {
			logging.LogErrorf("create repo dir failed: %s", err)
			return
		}
	}

	lockSyncPath := filepath.Join(repo.Path, lockSyncKey)
	content := map[string]interface{}{
		"leaseID":  repo.leaseID,
		"deviceID": currentDeviceID,
		"time":     time.Now().UnixMilli(),
	}
	data, err := gulu.JSON.MarshalJSON(content)
	if nil != err {
		logging.LogErrorf("marshal lock sync failed: %s", err)
		err = ErrLockCloudFailed
		return
	}
	err = gulu.File.WriteFileSafer(lockSyncPath, data, 0644)
	if nil != err {
		logging.LogErrorf("write lock sync failed: %s", err)
		err = ErrCloudLocked
		return
	}

	_, err = repo.cloud.UploadObject(lockSyncKey, true)
	if nil != err {
		if errors.Is(err, cloud.ErrSystemTimeIncorrect) || errors.Is(err, cloud.ErrCloudAuthFailed) || errors.Is(err, cloud.ErrDeprecatedVersion) ||
			errors.Is(err, cloud.ErrCloudCheckFailed) {
			return
		}

		logging.LogErrorf("upload lock sync failed: %s", err)
		if ok, retErr := parseErr(err); ok {
			return retErr
		}

		err = ErrLockCloudFailed
		return
	}
	return
}

func parseErr(err error) (bool, error) {
	if nil == err {
		return true, nil
	}

	msg := strings.ToLower(err.Error())
	if strings.Contains(msg, "requesttimetooskewed") || strings.Contains(msg, "request time and the current time is too large") {
		return true, cloud.ErrSystemTimeIncorrect
	} else if strings.Contains(msg, "500") || strings.Contains(msg, "internal server error") || strings.Contains(msg, "503") || strings.Contains(msg, "unavailable") {
		return true, cloud.ErrCloudServiceUnavailable
	} else if strings.Contains(msg, "401") || strings.Contains(msg, "unauthorized") ||
		strings.Contains(msg, "403") || strings.Contains(msg, "forbidden") {
		return true, cloud.ErrCloudForbidden
	} else if strings.Contains(msg, "429") || strings.Contains(msg, "too many requests") {
		return true, cloud.ErrCloudTooManyRequests
	}
	return false, err
}
