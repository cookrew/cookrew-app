package app

import (
	"context"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// remoteGranting is the first run's remote source where the person turns
// Accessibility on in System Settings some time after Allow opened it: no
// system question is raised, the grant is a field this test flips.
type remoteGranting struct {
	*remoteFirst
	granted bool
}

func (r *remoteGranting) RemoteAccess(ctx context.Context) (*source.RemoteAccess, error) {
	a, err := r.remoteFirst.RemoteAccess(ctx)
	r.mu.Lock()
	defer r.mu.Unlock()
	a.State.ID = "ready"
	a.Control.Accessibility = r.granted
	return a, err
}

func (r *remoteGranting) grant() {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.granted = true
}

func TestRemoteRowsSeeAGrantWithoutCheckAgain(t *testing.T) {
	every, until := remoteWaitEvery, remoteWaitFor
	remoteWaitEvery, remoteWaitFor = 30*time.Millisecond, 5*time.Second
	defer func() { remoteWaitEvery, remoteWaitFor = every, until }()

	src := &remoteGranting{remoteFirst: &remoteFirst{firstSource: &firstSource{accountSource: &accountSource{fx: loadFixture(t)}, stage: "preflight"}}}
	ctx, cancel := context.WithTimeout(context.Background(), testSlow*8*time.Second)
	defer cancel()
	updates := make(chan func(), 64)
	s := &Store{stop: StopWorkspaces}
	s.Run(ctx, src, func(fn func()) { updates <- fn })
	tt := ui.NewTester(s.View, 1180, 1600)
	poll := func(what string, ready func() bool) {
		t.Helper()
		for {
			tt.Frame()
			if ready() {
				return
			}
			select {
			case fn := <-updates:
				fn()
			case <-time.After(20 * time.Millisecond):
			case <-ctx.Done():
				t.Fatalf("%s: %q", what, tt.Texts())
			}
		}
	}
	poll("the rows", func() bool { return tt.HasText("Use this computer from your phone?") })
	// Before Allow, a first-timer is told what Allow does, not how to fix a stale entry.
	if !tt.HasText(remoteOffNote("Cookrew", false)) || tt.HasText(remoteOffNote("Cookrew", true)) {
		t.Fatalf("first words %q", tt.Texts())
	}
	if err := tt.Click("Allow: Accessibility"); err != nil {
		t.Fatal(err)
	}
	poll("settings opened", func() bool { return !s.remote.busy && tt.HasText(remoteOpened("Cookrew")) })
	// Still off after Allow: now the stale-entry way round is said.
	if !tt.HasText(remoteOffNote("Cookrew", true)) {
		t.Fatalf("after Allow %q", tt.Texts())
	}
	// Turned on in System Settings; nothing is pressed here.
	src.grant()
	poll("the row on by itself", func() bool { return s.remote.access != nil && s.remote.access.Control.Accessibility })
	poll("the watch ends", func() bool { return !s.remote.watching })
	if tt.HasText(remoteOffNote("Cookrew", true)) {
		t.Fatalf("still says off %q", tt.Texts())
	}
}

func TestRemoteRowsReadAgainWhenTheWindowComesBack(t *testing.T) {
	src := &remoteGranting{remoteFirst: &remoteFirst{firstSource: &firstSource{accountSource: &accountSource{fx: loadFixture(t)}, stage: "preflight"}}}
	ctx, cancel := context.WithTimeout(context.Background(), testSlow*8*time.Second)
	defer cancel()
	updates := make(chan func(), 64)
	s := &Store{stop: StopWorkspaces}
	s.Run(ctx, src, func(fn func()) { updates <- fn })
	tt := ui.NewTester(s.View, 1180, 1600)
	poll := func(what string, ready func() bool) {
		t.Helper()
		for {
			tt.Frame()
			if ready() {
				return
			}
			select {
			case fn := <-updates:
				fn()
			case <-time.After(20 * time.Millisecond):
			case <-ctx.Done():
				t.Fatalf("%s: %q", what, tt.Texts())
			}
		}
	}
	poll("the rows", func() bool { return s.remote != nil && s.remote.read && s.remote.access != nil })
	src.grant()
	s.SetWindowFocused(false)
	s.SetWindowFocused(true)
	poll("read on focus", func() bool { return s.remote.access.Control.Accessibility })
}

func TestRemoteSettled(t *testing.T) {
	a := &source.RemoteAccess{State: source.RemoteState{ID: "needs-screen-recording"}}
	a.Control.Accessibility = true
	if remoteSettled(a) || remoteSettled(nil) {
		t.Fatal("settled with Screen Recording off")
	}
	a.State.ID = "ready"
	if !remoteSettled(a) {
		t.Fatal("not settled with both on")
	}
}
