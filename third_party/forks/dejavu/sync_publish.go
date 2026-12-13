package dejavu

import (
	"errors"
	"fmt"
	"strings"

	"github.com/icha-senpai/note/third_party/forks/dejavu/cloud"
	"github.com/icha-senpai/note/third_party/forks/logging"
)

var ErrSyncChanged = errors.New("sync snapshot changed; preview again before retrying")

type syncBase struct {
	id, etag, sequenceID string
	sequence             int
	refs                 []string
}

func (repo *Repo) readSyncBase() (base syncBase, err error) {
	var data []byte
	if s3, ok := repo.cloud.(*cloud.S3); ok {
		base.sequenceID, base.sequence, base.refs, err = repo.getSeqNumLatest()
		if err != nil {
			return
		}
		data, base.etag, err = s3.DownloadWithETag("refs/latest")
	} else {
		data, err = repo.cloud.DownloadObject("refs/latest")
	}
	if errors.Is(err, cloud.ErrCloudObjectNotFound) {
		if base.sequenceID != "" {
			return base, ErrSyncChanged
		}
		return base, nil
	}
	if err != nil {
		return
	}
	base.id = strings.ToLower(strings.TrimSpace(string(data)))
	if !validObjectID(base.id) {
		return base, fmt.Errorf("%w: invalid cloud latest reference", ErrRepoFatal)
	}
	return
}

func (repo *Repo) checkSyncBase(base syncBase) error {
	current, err := repo.readSyncBase()
	if err != nil {
		return err
	}
	if current.id != base.id || current.etag != base.etag || current.sequence != base.sequence || current.sequenceID != base.sequenceID {
		return ErrSyncChanged
	}
	return repo.checkCloudLease()
}

func (repo *Repo) publishLatest(base syncBase, id string) (int64, error) {
	if err := repo.checkSyncBase(base); err != nil {
		return 0, err
	}
	data := []byte(id)
	var n int64
	var err error
	s3, conditional := repo.cloud.(*cloud.S3)
	if conditional {
		n, err = s3.UploadBytesIfUnchanged("refs/latest", data, base.etag, base.id != "")
		if errors.Is(err, cloud.ErrCloudObjectChanged) {
			return 0, ErrSyncChanged
		}
		if errors.Is(err, cloud.ErrCloudConditionalWriteUnsupported) {
			if err = repo.checkSyncBase(base); err != nil {
				return 0, err
			}
			conditional = false
		}
	}
	if !conditional {
		n, err = repo.cloud.UploadBytes("refs/latest", data, true)
	}
	if err != nil {
		return 0, err
	}
	current, err := repo.readSyncBase()
	if err != nil {
		return 0, err
	}
	if current.id != id || current.sequence != base.sequence || current.sequenceID != base.sequenceID {
		return 0, ErrSyncChanged
	}
	if s3 != nil {
		if err = repo.checkCloudLease(); err != nil {
			return 0, err
		}
		key := fmt.Sprintf("refs/latest-%d-%s", base.sequence+1, id)
		if _, err = s3.UploadBytes(key, data, true); err != nil {
			return 0, err
		}
		for _, old := range base.refs {
			if err = s3.RemoveObject(old); err != nil {
				logging.LogWarnf("remove old sequence reference failed: %s", err)
			}
		}
	}
	return n, nil
}
