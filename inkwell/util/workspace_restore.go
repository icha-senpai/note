package util

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"sync"
	"time"

	"github.com/olahol/melody"
)

var (
	ErrWorkspaceRestoreBusy  = errors.New("workspace restore is in progress")
	ErrWorkspaceRestoreVeto  = errors.New("a window could not prepare for workspace restore")
	ErrWorkspaceEpochChanged = errors.New("workspace epoch changed")
)

type WorkspaceRestoreState struct {
	Token          string `json:"token"`
	Phase          string `json:"phase"`
	Reload         bool   `json:"reload"`
	BackupID       string `json:"backupID,omitempty"`
	Failed         bool   `json:"failed,omitempty"`
	WorkspaceEpoch string `json:"workspaceEpoch"`
}

type WorkspaceRestore struct {
	state   WorkspaceRestoreState
	pending map[*melody.Session]bool
	veto    error
	changed bool
	ctx     context.Context
	cancel  context.CancelFunc
}

var workspaceRestore = struct {
	sync.Mutex
	active  *WorkspaceRestore
	last    WorkspaceRestoreState
	writers int
	closed  bool
	epoch   string
	main    map[*melody.Session]bool
	notify  chan struct{}
}{main: map[*melody.Session]bool{}, notify: make(chan struct{}), epoch: newWorkspaceEpoch()}

func newWorkspaceEpoch() string {
	token := make([]byte, 16)
	if _, err := rand.Read(token); err != nil {
		panic(err)
	}
	return hex.EncodeToString(token)
}

func WorkspaceEpoch() string {
	workspaceRestore.Lock()
	defer workspaceRestore.Unlock()
	return workspaceRestore.epoch
}

func workspaceSignalLocked() {
	close(workspaceRestore.notify)
	workspaceRestore.notify = make(chan struct{})
}

func workspaceMainSession(session *melody.Session) bool {
	if session == nil || IsAuthSession(session) {
		return false
	}
	typ, ok := session.Get("type")
	if !ok || typ != "main" {
		return false
	}
	if publish, ok := session.Get("isPublish"); ok && publish == true {
		return false
	}
	_, ok = session.Get("app")
	return ok
}

var sendWorkspaceRestore = func(session *melody.Session, state WorkspaceRestoreState) error {
	message := NewResult()
	message.Cmd = "workspaceRestore"
	message.Data = state
	return session.Write(message.Bytes())
}

func workspaceSessionsLocked() []*melody.Session {
	sessions := make([]*melody.Session, 0, len(workspaceRestore.main))
	for session := range workspaceRestore.main {
		sessions = append(sessions, session)
	}
	return sessions
}

func workspaceSend(run *WorkspaceRestore, state WorkspaceRestoreState, sessions []*melody.Session) {
	for _, session := range sessions {
		if err := sendWorkspaceRestore(session, state); err != nil && run != nil {
			workspaceRestore.Lock()
			if workspaceRestore.active == run && run.state.Token == state.Token && run.state.Phase == "preparing" {
				run.veto = err
				workspaceSignalLocked()
			}
			workspaceRestore.Unlock()
		}
	}
}

func TryWorkspaceWrite() (func(), error) {
	return TryWorkspaceWriteAtEpoch("")
}

func TryWorkspaceWriteAtEpoch(expected string) (func(), error) {
	workspaceRestore.Lock()
	if expected != "" && expected != workspaceRestore.epoch {
		workspaceRestore.Unlock()
		return nil, ErrWorkspaceEpochChanged
	}
	if workspaceRestore.closed {
		workspaceRestore.Unlock()
		return nil, ErrWorkspaceRestoreBusy
	}
	workspaceRestore.writers++
	workspaceRestore.Unlock()
	var once sync.Once
	return func() {
		once.Do(func() {
			workspaceRestore.Lock()
			workspaceRestore.writers--
			workspaceSignalLocked()
			workspaceRestore.Unlock()
		})
	}, nil
}

func BeginWorkspaceRestore(ctx context.Context) (*WorkspaceRestore, error) {
	return BeginWorkspaceRestoreAtEpoch(ctx, "")
}

func BeginWorkspaceRestoreAtEpoch(ctx context.Context, expected string) (*WorkspaceRestore, error) {
	token := make([]byte, 16)
	if _, err := rand.Read(token); err != nil {
		return nil, err
	}
	restoreCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
	run := &WorkspaceRestore{
		state:   WorkspaceRestoreState{Token: hex.EncodeToString(token), Phase: "preparing"},
		pending: map[*melody.Session]bool{},
		ctx:     restoreCtx,
		cancel:  cancel,
	}
	workspaceRestore.Lock()
	if expected != "" && expected != workspaceRestore.epoch {
		workspaceRestore.Unlock()
		cancel()
		return nil, ErrWorkspaceEpochChanged
	}
	if workspaceRestore.active != nil {
		workspaceRestore.Unlock()
		cancel()
		return nil, ErrWorkspaceRestoreBusy
	}
	run.state.WorkspaceEpoch = workspaceRestore.epoch
	for _, session := range SessionsByType("main") {
		if workspaceMainSession(session) {
			workspaceRestore.main[session] = true
		}
	}
	workspaceRestore.active = run
	for session := range workspaceRestore.main {
		run.pending[session] = false
	}
	sessions := workspaceSessionsLocked()
	state := run.state
	workspaceSignalLocked()
	workspaceRestore.Unlock()
	workspaceSend(run, state, sessions)
	if err := run.awaitReady(restoreCtx); err != nil {
		run.Finish(false)
		return nil, err
	}
	return run, nil
}

func (run *WorkspaceRestore) awaitReady(ctx context.Context) error {
	for {
		workspaceRestore.Lock()
		if workspaceRestore.active != run {
			workspaceRestore.Unlock()
			return ErrWorkspaceRestoreBusy
		}
		if run.veto != nil {
			err := run.veto
			workspaceRestore.Unlock()
			return err
		}
		ready := true
		for _, acknowledged := range run.pending {
			if !acknowledged {
				ready = false
				break
			}
		}
		notify := workspaceRestore.notify
		workspaceRestore.Unlock()
		if ready {
			return nil
		}
		select {
		case <-notify:
		case <-ctx.Done():
			return ctx.Err()
		case <-run.ctx.Done():
			return run.ctx.Err()
		}
	}
}

func (run *WorkspaceRestore) LockWrites(ctx context.Context) error {
	for {
		workspaceRestore.Lock()
		if workspaceRestore.active != run || run.veto != nil {
			err := run.veto
			if err == nil {
				err = ErrWorkspaceRestoreBusy
			}
			workspaceRestore.Unlock()
			return err
		}
		if err := ctx.Err(); err != nil {
			workspaceRestore.Unlock()
			return err
		}
		if err := run.ctx.Err(); err != nil {
			workspaceRestore.Unlock()
			return err
		}
		ready := true
		for _, acknowledged := range run.pending {
			if !acknowledged {
				ready = false
				break
			}
		}
		if ready && workspaceRestore.writers == 0 {
			workspaceRestore.closed = true
			run.state.Phase = "applying"
			state := run.state
			sessions := workspaceSessionsLocked()
			workspaceSignalLocked()
			workspaceRestore.Unlock()
			workspaceSend(run, state, sessions)
			return nil
		}
		notify := workspaceRestore.notify
		workspaceRestore.Unlock()
		select {
		case <-notify:
		case <-ctx.Done():
			return ctx.Err()
		case <-run.ctx.Done():
			return run.ctx.Err()
		}
	}
}

func (run *WorkspaceRestore) MarkChanged() {
	workspaceRestore.Lock()
	if workspaceRestore.active == run {
		if !run.changed {
			workspaceRestore.epoch = run.state.Token
			run.state.WorkspaceEpoch = workspaceRestore.epoch
		}
		run.changed = true
	}
	workspaceRestore.Unlock()
}

func (run *WorkspaceRestore) Changed() bool {
	workspaceRestore.Lock()
	defer workspaceRestore.Unlock()
	return run.changed
}

func (run *WorkspaceRestore) SetBackupID(id string) {
	workspaceRestore.Lock()
	if workspaceRestore.active == run {
		run.state.BackupID = id
	}
	workspaceRestore.Unlock()
}

func (run *WorkspaceRestore) MarkFailed() {
	workspaceRestore.Lock()
	if workspaceRestore.active == run {
		run.state.Failed = true
	}
	workspaceRestore.Unlock()
}

func (run *WorkspaceRestore) Finish(reload bool) {
	workspaceRestore.Lock()
	var sessions []*melody.Session
	var state WorkspaceRestoreState
	if workspaceRestore.active == run {
		run.state.Phase = "finished"
		run.state.Reload = reload || run.changed
		workspaceRestore.last = run.state
		workspaceRestore.closed = false
		workspaceRestore.active = nil
		state = run.state
		sessions = workspaceSessionsLocked()
		workspaceSignalLocked()
	}
	workspaceRestore.Unlock()
	workspaceSend(nil, state, sessions)
	run.cancel()
}

func GetWorkspaceRestoreState() WorkspaceRestoreState {
	workspaceRestore.Lock()
	defer workspaceRestore.Unlock()
	if workspaceRestore.active != nil {
		return workspaceRestore.active.state
	}
	state := workspaceRestore.last
	state.WorkspaceEpoch = workspaceRestore.epoch
	return state
}

func WorkspaceRestoreConnected(session *melody.Session) {
	if !workspaceMainSession(session) {
		return
	}
	workspaceRestore.Lock()
	workspaceRestore.main[session] = true
	var run *WorkspaceRestore
	var state WorkspaceRestoreState
	if run := workspaceRestore.active; run != nil {
		if run.state.Phase == "preparing" {
			run.pending[session] = false
		}
		workspaceSignalLocked()
	}
	run = workspaceRestore.active
	if run != nil {
		state = run.state
	}
	workspaceRestore.Unlock()
	if run != nil {
		workspaceSend(run, state, []*melody.Session{session})
	}
}

func WorkspaceRestoreDisconnected(session *melody.Session) {
	workspaceRestore.Lock()
	defer workspaceRestore.Unlock()
	delete(workspaceRestore.main, session)
	if run := workspaceRestore.active; run != nil && run.state.Phase == "preparing" {
		if ready, present := run.pending[session]; present && !ready {
			run.veto = ErrWorkspaceRestoreVeto
		}
		delete(run.pending, session)
		workspaceSignalLocked()
	}
}

func WorkspaceRestoreReady(session *melody.Session, token string, ok bool) bool {
	if !workspaceMainSession(session) {
		return false
	}
	workspaceRestore.Lock()
	defer workspaceRestore.Unlock()
	run := workspaceRestore.active
	if run == nil || run.state.Phase != "preparing" || run.state.Token != token {
		return false
	}
	if _, exists := run.pending[session]; !exists {
		return false
	}
	if !ok {
		run.veto = ErrWorkspaceRestoreVeto
	} else {
		run.pending[session] = true
	}
	workspaceSignalLocked()
	return true
}
