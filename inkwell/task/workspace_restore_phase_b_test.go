package task

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/icha-senpai/note/inkwell/util"
)

func TestPhaseBQueuedAndTimedOutTasksHoldAdmission(t *testing.T) {
	started := make(chan struct{})
	finish := make(chan struct{})
	AppendTaskWithTimeout(DatabaseIndex, time.Millisecond, func() {
		close(started)
		<-finish
	})
	run, err := util.BeginWorkspaceRestore(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 25*time.Millisecond)
	if err = run.LockWrites(ctx); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("queued task did not drain: %v", err)
	}
	cancel()
	run.Finish(false)
	done := make(chan struct{})
	go func() {
		ExecTaskJob()
		close(done)
	}()
	<-started
	<-done
	run, err = util.BeginWorkspaceRestore(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel = context.WithTimeout(context.Background(), 25*time.Millisecond)
	if err = run.LockWrites(ctx); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("timed-out live task did not hold lease: %v", err)
	}
	cancel()
	run.Finish(false)
	close(finish)
	run, err = util.BeginWorkspaceRestore(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	defer run.Finish(false)
	ctx, cancel = context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	if err = run.LockWrites(ctx); err != nil {
		t.Fatalf("completed task retained admission: %v", err)
	}
}
