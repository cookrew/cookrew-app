package app

import (
	"context"
	"encoding/json"
	"errors"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// lateSource answers the workspace and the list only after `late` tries of each have
// run out of time, as a daemon still booting does; every other read is unused here.
type lateSource struct {
	source.Source
	late              int32
	err               error // a failure that is not "not answering yet", when set
	stateTry, listTry atomic.Int32
}

func (l *lateSource) Workspace(ctx context.Context) (json.RawMessage, error) {
	if l.err != nil {
		l.stateTry.Add(1)
		return nil, l.err
	}
	if l.stateTry.Add(1) <= l.late {
		<-ctx.Done() // the daemon does not answer within the try's limit
		return nil, ctx.Err()
	}
	return json.RawMessage(`{"workspace":"My Workspace","nodes":[]}`), nil
}

func (l *lateSource) Workspaces(ctx context.Context) (json.RawMessage, error) {
	if l.listTry.Add(1) <= l.late {
		<-ctx.Done()
		return nil, ctx.Err()
	}
	return json.RawMessage(`{}`), nil
}

func shortFirstLoad(t *testing.T) {
	t.Helper()
	limit, retry, most := firstLoadLimit, firstLoadRetry, firstLoadMaxWait
	firstLoadLimit, firstLoadRetry, firstLoadMaxWait = 20*time.Millisecond, time.Millisecond, 5*time.Millisecond
	t.Cleanup(func() { firstLoadLimit, firstLoadRetry, firstLoadMaxWait = limit, retry, most })
}

func serialUpdates() Updater {
	var mu sync.Mutex
	return func(fn func()) {
		mu.Lock()
		defer mu.Unlock()
		fn()
	}
}

type stalledFirstCanvas struct {
	source.Source
	release <-chan struct{}
}

func (s stalledFirstCanvas) Workspace(ctx context.Context) (json.RawMessage, error) {
	select {
	case <-s.release:
		return json.RawMessage(`{"workspace":"My Workspace","nodes":[]}`), nil
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

func (stalledFirstCanvas) Workspaces(context.Context) (json.RawMessage, error) {
	return json.RawMessage(`{"activeId":"w1"}`), nil
}

func TestFirstLoadShowsListWhileCanvasWaits(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	release := make(chan struct{})
	updates := make(chan func(), 2)
	s := &Store{}
	done := make(chan struct{})
	go func() {
		s.firstLoad(ctx, stalledFirstCanvas{release: release}, func(fn func()) { updates <- fn }, 0, 0)
		close(done)
	}()
	apply := func() {
		t.Helper()
		select {
		case fn := <-updates:
			fn()
		case <-ctx.Done():
			t.Fatal("timed out waiting for a first-load update")
		}
	}
	apply()
	if s.List.ActiveID != "w1" || s.Workspace != nil {
		t.Fatalf("first update: active workspace %q, canvas %v", s.List.ActiveID, s.Workspace)
	}
	close(release)
	apply()
	if s.Workspace == nil {
		t.Fatal("canvas never landed")
	}
	select {
	case <-done:
	case <-ctx.Done():
		t.Fatal("first load did not finish")
	}
}

// 2026-12-04, a Linux sandbox: the daemon took 23 s to answer, the first read's 15 s
// ran out, and the screen kept "context deadline exceeded" with no workspace. Now the
// reads are made again until they land, and the error goes with them.
func TestFirstLoadOutlastsADaemonThatAnswersLate(t *testing.T) {
	shortFirstLoad(t)
	src := &lateSource{late: 2}
	s := &Store{}
	done := make(chan struct{})
	go func() {
		s.firstLoad(context.Background(), src, serialUpdates(), s.stateRev, s.listRev)
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("the first load never finished")
	}
	if s.Workspace == nil || s.Err != "" {
		t.Fatalf("after a late daemon: workspace %v, error %q", s.Workspace, s.Err)
	}
	if got := src.stateTry.Load(); got != 3 {
		t.Fatalf("%d workspace reads, want 3 (two ran out of time)", got)
	}
}

// An answer another try would not change is said once, and not asked again.
func TestFirstLoadDoesNotRepeatAnAnswer(t *testing.T) {
	shortFirstLoad(t)
	src := &lateSource{err: errors.New("no such workspace")}
	s := &Store{}
	s.firstLoad(context.Background(), src, serialUpdates(), s.stateRev, s.listRev)
	if s.Err != "no such workspace" || src.stateTry.Load() != 1 {
		t.Fatalf("error %q after %d reads", s.Err, src.stateTry.Load())
	}
}

// A push that brought the workspace first ends the tries: it is newer than any read.
func TestFirstLoadYieldsToAPush(t *testing.T) {
	shortFirstLoad(t)
	src := &lateSource{late: 1}
	s := &Store{}
	stateRev, listRev := s.stateRev, s.listRev
	s.stateRev++ // a WorkspaceChanged push landed while the first read was out
	s.listRev++
	s.firstLoad(context.Background(), src, serialUpdates(), stateRev, listRev)
	if src.stateTry.Load() != 1 || src.listTry.Load() != 1 || s.Workspace != nil {
		t.Fatalf("%d/%d reads after a push, workspace %v", src.stateTry.Load(), src.listTry.Load(), s.Workspace)
	}
}

// The app going away ends the tries.
func TestFirstLoadEndsWithTheStore(t *testing.T) {
	shortFirstLoad(t)
	src := &lateSource{late: 1 << 30}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		(&Store{}).firstLoad(ctx, src, serialUpdates(), 0, 0)
		close(done)
	}()
	time.Sleep(50 * time.Millisecond)
	cancel()
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("the first load outlived its store")
	}
}

func TestNotAnsweringYet(t *testing.T) {
	if !notAnsweringYet(context.DeadlineExceeded) || !notAnsweringYet(errors.Join(errors.New("workspace:get"), context.DeadlineExceeded)) {
		t.Fatal("a limit reached is a try to make again")
	}
	if notAnsweringYet(errors.New("no handler")) || notAnsweringYet(context.Canceled) {
		t.Fatal("an answer, or the store going, is not")
	}
}
