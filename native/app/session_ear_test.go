package app

import (
	"context"
	"encoding/json"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// macEar is a desk's own machine as the window's source has its ear (source.Ear): it records its calls.
type macEar struct {
	source.Source
	mu    sync.Mutex
	calls []string
}

func (m *macEar) note(call string) {
	m.mu.Lock()
	m.calls = append(m.calls, call)
	m.mu.Unlock()
}
func (m *macEar) ListenAvailable(context.Context) (bool, error) { return true, nil }
func (m *macEar) ListenStart(context.Context) (bool, error)     { m.note("start"); return true, nil }
func (m *macEar) ListenStop(context.Context) error              { m.note("stop"); return nil }
func (m *macEar) said() string {
	m.mu.Lock()
	defer m.mu.Unlock()
	return strings.Join(m.calls, " ")
}

// earWorld is a desk's window on its own machine, and another machine entered in it.
func earWorld(t *testing.T) (win, inside *Store, ear *macEar, ui func(func()), wait func(string, func() bool)) {
	t.Helper()
	var mu sync.Mutex
	ui = func(fn func()) { mu.Lock(); defer mu.Unlock(); fn() }
	wait = func(what string, ready func() bool) {
		t.Helper()
		for deadline := time.Now().Add(5 * time.Second * testSlow); ; time.Sleep(2 * time.Millisecond) {
			ok := false
			ui(func() { ok = ready() })
			if ok {
				return
			}
			if time.Now().After(deadline) {
				t.Fatalf("waiting for %s", what)
			}
		}
	}
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	// A store's update hands fn to the window's goroutine and returns, as a window's does: it
	// never runs fn in the caller's own turn.
	later := func(fn func()) { go ui(fn) }
	ear = &macEar{}
	win = (&Host{}).Stand(Door{Kind: DoorOwn})
	win.ctx, win.update, win.src = ctx, later, ear
	inside = win.hostOf().Stand(Door{Kind: DoorMachine, MachineID: "m1", Name: "Studio", Inside: win})
	inside.ctx, inside.update = ctx, later
	return win, inside, ear, ui, wait
}

// THE MIC IN A MACHINE ENTERED ON THE DESKTOP. The prompt box of this machine's own agents
// has a mic (the machine's ear, the desk's microphone); the same box under another machine of
// the account, or a sandbox, had none: that machine's source has no ear, and it is not at this
// desk. It hears with the window's ear now: the words said here land in that machine's draft.
func TestSessionMicInAMachineEnteredOnTheDesktop(t *testing.T) {
	win, inside, ear, ui, wait := earWorld(t)
	ui(func() { inside.askEar() })
	wait("the mic to be offered inside", func() bool { return inside.pr.ear.avail })

	ui(func() { inside.toggleEar("agent-1") })
	wait("the window's ear to open", func() bool { return ear.said() == "start" && win.pr.ear.lent != nil })
	ui(func() {
		if !inside.listening() || win.listening() {
			t.Fatalf("listening: the machine inside %v, the window %v", inside.listening(), win.listening())
		}
		// The ear speaks to the window's store, as its link's events do (store.go · ListenChanged).
		win.onListen(json.RawMessage(`{"kind":"partial","text":"ship"}`))
	})
	wait("the partial words inside", func() bool { return inside.pr.ear.heard == "ship" })
	ui(func() { win.onListen(json.RawMessage(`{"kind":"final","text":"ship it"}`)) })
	wait("the words in that machine's draft", func() bool { return *inside.promptDraft("agent-1") == "ship it" })
	ui(func() {
		if inside.listening() || win.pr.ear.lent != nil {
			t.Fatalf("after the final words: inside listening %v, the ear still lent %v", inside.listening(), win.pr.ear.lent != nil)
		}
		if own := *win.promptDraft("agent-1"); own != "" || win.pr.ear.heard != "" {
			t.Fatalf("the window's own box took the words: draft %q, heard %q", own, win.pr.ear.heard)
		}
	})

	// A second tap closes it: the window's ear is told to stop, and its last words still land.
	ui(func() { inside.toggleEar("agent-1") })
	wait("the second hearing", func() bool { return ear.said() == "start start" })
	ui(func() { inside.toggleEar("agent-1") })
	wait("the stop", func() bool { return ear.said() == "start start stop" })
	ui(func() { win.onListen(json.RawMessage(`{"kind":"final","text":"now"}`)) })
	wait("the words after the draft's", func() bool { return *inside.promptDraft("agent-1") == "ship it now" })
}

// One ear, one box: while the window's own box listens, the machine inside is told so and
// takes nothing of it.
func TestSessionMicIsOneBoxsAtATime(t *testing.T) {
	win, inside, ear, ui, wait := earWorld(t)
	ui(func() {
		win.pr.ear.phase, win.pr.ear.aim, win.pr.ear.aimSet = "hearing", "here", true
		inside.toggleEar("agent-1")
	})
	wait("the refusal", func() bool { return !inside.listening() && strings.Contains(inside.pr.err, "already listening") })
	ui(func() {
		if ear.said() != "" || win.pr.ear.lent != nil {
			t.Fatalf("the ear was opened a second time: %q, lent %v", ear.said(), win.pr.ear.lent != nil)
		}
		win.onListen(json.RawMessage(`{"kind":"final","text":"mine"}`))
		if got := *win.promptDraft("here"); got != "mine" {
			t.Fatalf("the window's own words went astray: %q", got)
		}
		if got := *inside.promptDraft("agent-1"); got != "" {
			t.Fatalf("the machine inside took the window's words: %q", got)
		}
	})
}

// A machine let go of while it listens: the ear is closed, and what it says after is nobody's.
func TestSessionMicIsTakenBackWithTheMachine(t *testing.T) {
	win, inside, ear, ui, wait := earWorld(t)
	ui(func() { inside.toggleEar("agent-1") })
	wait("the window's ear to open", func() bool { return ear.said() == "start" && win.pr.ear.lent != nil })
	ui(func() {
		win.p6.guest = &p6Guest{id: "m1", name: "Studio", state: "open", st: inside}
		win.leaveGuest()
	})
	wait("the ear to be closed", func() bool { return ear.said() == "start stop" && win.pr.ear.lent == nil })
	ui(func() {
		win.onListen(json.RawMessage(`{"kind":"final","text":"too late"}`))
		if got := *inside.promptDraft("agent-1") + *win.promptDraft("agent-1"); got != "" {
			t.Fatalf("words said after the machine was let go of landed: %q", got)
		}
	})
}
