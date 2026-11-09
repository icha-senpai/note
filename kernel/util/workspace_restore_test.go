package util

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"

	"github.com/olahol/melody"
)

func restoreTestSession() *melody.Session {
	session := &melody.Session{}
	session.Set("type", "main")
	session.Set("app", "test-app")
	session.Set("id", "test-session")
	return session
}

func TestPhaseBWorkspaceRestoreOpenDrain(t *testing.T) {
	original := sendWorkspaceRestore
	sendWorkspaceRestore = func(*melody.Session, WorkspaceRestoreState) error { return nil }
	t.Cleanup(func() { sendWorkspaceRestore = original })

	outer, err := TryWorkspaceWrite()
	if err != nil {
		t.Fatal(err)
	}
	run, err := BeginWorkspaceRestore(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	defer run.Finish(false)
	done := make(chan error, 1)
	go func() { done <- run.LockWrites(context.Background()) }()

	nested, err := TryWorkspaceWrite()
	if err != nil {
		t.Fatalf("nested writer was rejected during drain: %v", err)
	}
	nested()
	select {
	case err := <-done:
		t.Fatalf("restore acquired exclusivity with a live writer: %v", err)
	default:
	}
	outer()
	if err = <-done; err != nil {
		t.Fatal(err)
	}
	if _, err = TryWorkspaceWrite(); !errors.Is(err, ErrWorkspaceRestoreBusy) {
		t.Fatalf("applying write admission = %v", err)
	}
}

func TestPhaseBWorkspaceRestoreLateMainAndForgedReady(t *testing.T) {
	var mu sync.Mutex
	var states []WorkspaceRestoreState
	original := sendWorkspaceRestore
	sendWorkspaceRestore = func(_ *melody.Session, state WorkspaceRestoreState) error {
		mu.Lock()
		states = append(states, state)
		mu.Unlock()
		return nil
	}
	t.Cleanup(func() { sendWorkspaceRestore = original })

	outer, err := TryWorkspaceWrite()
	if err != nil {
		t.Fatal(err)
	}
	run, err := BeginWorkspaceRestore(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	defer run.Finish(false)
	done := make(chan error, 1)
	go func() { done <- run.LockWrites(context.Background()) }()
	session := restoreTestSession()
	WorkspaceRestoreConnected(session)
	defer WorkspaceRestoreDisconnected(session)
	token := GetWorkspaceRestoreState().Token
	if WorkspaceRestoreReady(restoreTestSession(), token, true) ||
		WorkspaceRestoreReady(session, "forged", true) {
		t.Fatal("forged readiness accepted")
	}
	outer()
	select {
	case err := <-done:
		t.Fatalf("restore applied before late main acknowledged: %v", err)
	default:
	}
	if !WorkspaceRestoreReady(session, token, true) {
		t.Fatal("valid readiness rejected")
	}
	if err = <-done; err != nil {
		t.Fatal(err)
	}
	mu.Lock()
	defer mu.Unlock()
	if len(states) == 0 || states[0].Phase != "preparing" {
		t.Fatalf("missing preparing notification: %#v", states)
	}
}

func TestPhaseBWorkspaceRestoreDrainTimeout(t *testing.T) {
	outer, err := TryWorkspaceWrite()
	if err != nil {
		t.Fatal(err)
	}
	run, err := BeginWorkspaceRestore(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 25*time.Millisecond)
	defer cancel()
	err = run.LockWrites(ctx)
	if !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("drain timeout = %v", err)
	}
	run.Finish(false)
	outer()
	release, err := TryWorkspaceWrite()
	if err != nil {
		t.Fatalf("admission not reopened: %v", err)
	}
	release()
	if state := GetWorkspaceRestoreState(); state.Phase != "finished" || state.Reload {
		t.Fatalf("finished state = %#v", state)
	}
}

func TestPhaseBWorkspaceRestoreAllMainsAndVeto(t *testing.T) {
	original := sendWorkspaceRestore
	sent := make(chan *melody.Session, 8)
	sendWorkspaceRestore = func(session *melody.Session, state WorkspaceRestoreState) error {
		if state.Phase == "preparing" {
			sent <- session
		}
		return nil
	}
	t.Cleanup(func() { sendWorkspaceRestore = original })
	first, second := restoreTestSession(), restoreTestSession()
	WorkspaceRestoreConnected(first)
	WorkspaceRestoreConnected(second)
	defer WorkspaceRestoreDisconnected(first)
	defer WorkspaceRestoreDisconnected(second)
	type outcome struct {
		run *WorkspaceRestore
		err error
	}
	result := make(chan outcome, 1)
	go func() {
		run, err := BeginWorkspaceRestore(context.Background())
		result <- outcome{run, err}
	}()
	<-sent
	<-sent
	token := GetWorkspaceRestoreState().Token
	auth := restoreTestSession()
	auth.Set("authSession", true)
	nonMain := restoreTestSession()
	nonMain.Set("type", "editor")
	if WorkspaceRestoreReady(auth, token, true) || WorkspaceRestoreReady(nonMain, token, true) {
		t.Fatal("non-main session acknowledged readiness")
	}
	if !WorkspaceRestoreReady(first, token, true) {
		t.Fatal("first main acknowledgment rejected")
	}
	select {
	case <-result:
		t.Fatal("one main satisfied both sessions")
	default:
	}
	if !WorkspaceRestoreReady(second, token, true) {
		t.Fatal("second main acknowledgment rejected")
	}
	got := <-result
	if got.err != nil {
		t.Fatal(got.err)
	}
	if err := got.run.LockWrites(context.Background()); err != nil {
		t.Fatal(err)
	}
	got.run.Finish(false)

	go func() {
		run, err := BeginWorkspaceRestore(context.Background())
		result <- outcome{run, err}
	}()
	<-sent
	<-sent
	token = GetWorkspaceRestoreState().Token
	if !WorkspaceRestoreReady(first, token, false) {
		t.Fatal("veto rejected")
	}
	got = <-result
	if !errors.Is(got.err, ErrWorkspaceRestoreVeto) || got.run != nil {
		t.Fatalf("veto returned %+v", got)
	}
	if state := GetWorkspaceRestoreState(); state.Phase != "finished" || state.Reload {
		t.Fatalf("veto state = %+v", state)
	}
}

func TestPhaseBWorkspaceRestoreDisconnectAndTimeout(t *testing.T) {
	original := sendWorkspaceRestore
	sent := make(chan struct{}, 4)
	sendWorkspaceRestore = func(_ *melody.Session, state WorkspaceRestoreState) error {
		if state.Phase == "preparing" {
			sent <- struct{}{}
		}
		return nil
	}
	t.Cleanup(func() { sendWorkspaceRestore = original })
	session := restoreTestSession()
	WorkspaceRestoreConnected(session)
	result := make(chan error, 1)
	go func() {
		_, err := BeginWorkspaceRestore(context.Background())
		result <- err
	}()
	<-sent
	WorkspaceRestoreDisconnected(session)
	if err := <-result; !errors.Is(err, ErrWorkspaceRestoreVeto) {
		t.Fatalf("disconnect = %v", err)
	}
	WorkspaceRestoreConnected(session)
	defer WorkspaceRestoreDisconnected(session)
	ctx, cancel := context.WithTimeout(context.Background(), 25*time.Millisecond)
	defer cancel()
	_, err := BeginWorkspaceRestore(ctx)
	if !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("unready timeout = %v", err)
	}
	if state := GetWorkspaceRestoreState(); state.Phase != "finished" || state.Reload {
		t.Fatalf("timeout state = %+v", state)
	}
	release, err := TryWorkspaceWrite()
	if err != nil {
		t.Fatal(err)
	}
	release()
}

func TestPhaseBWorkspaceEpochAtomicAdmission(t *testing.T) {
	original := WorkspaceEpoch()
	if original == "" || GetWorkspaceRestoreState().WorkspaceEpoch != original {
		t.Fatal("initial epoch unavailable")
	}
	run, err := BeginWorkspaceRestoreAtEpoch(context.Background(), original)
	if err != nil {
		t.Fatal(err)
	}
	if err = run.LockWrites(context.Background()); err != nil {
		t.Fatal(err)
	}
	run.Finish(false)
	if WorkspaceEpoch() != original {
		t.Fatal("no-change restore rotated epoch")
	}
	outer, err := TryWorkspaceWriteAtEpoch(original)
	if err != nil {
		t.Fatal(err)
	}
	run, err = BeginWorkspaceRestoreAtEpoch(context.Background(), original)
	if err != nil {
		t.Fatal(err)
	}
	locked := make(chan error, 1)
	go func() { locked <- run.LockWrites(context.Background()) }()
	nested, err := TryWorkspaceWriteAtEpoch(original)
	if err != nil {
		t.Fatal(err)
	}
	nested()
	select {
	case <-locked:
		t.Fatal("acquired exclusive admission with old-epoch lease")
	default:
	}
	outer()
	if err = <-locked; err != nil {
		t.Fatal(err)
	}
	run.MarkChanged()
	changed := WorkspaceEpoch()
	run.MarkChanged()
	if changed == original || changed != run.state.Token || WorkspaceEpoch() != changed {
		t.Fatal("epoch did not rotate once to the restore token")
	}
	run.Finish(false)
	if _, err = TryWorkspaceWriteAtEpoch(original); !errors.Is(err, ErrWorkspaceEpochChanged) {
		t.Fatalf("stale lease = %v", err)
	}
	if _, err = BeginWorkspaceRestoreAtEpoch(context.Background(), original); !errors.Is(err, ErrWorkspaceEpochChanged) {
		t.Fatalf("stale restore = %v", err)
	}
	for _, epoch := range []string{"", changed} {
		release, err := TryWorkspaceWriteAtEpoch(epoch)
		if err != nil {
			t.Fatalf("current/legacy lease = %v", err)
		}
		release()
	}
}
