package app

import (
	"context"
	"encoding/json"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/console"
	"github.com/cookrew/cookrew-app/native/core/noteline"
)

const liveMachine = "11111111-1111-4111-8111-111111111111"

type fakeLive struct {
	mu      sync.Mutex
	metered bool
	did     []string
}

func (f *fakeLive) say(s string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.did = append(f.did, s)
	return nil
}
func (f *fakeLive) said() string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return strings.Join(f.did, "; ")
}
func (f *fakeLive) Showing(context.Context) bool { return true }
func (f *fakeLive) Start(context.Context) error  { return f.say("start") }
func (f *fakeLive) Stop(context.Context) error   { return f.say("stop") }
func (f *fakeLive) Post(_ context.Context, n LiveNote, again bool) error {
	if again {
		return f.say("again " + n.Title)
	}
	return f.say("post " + n.Title + ": " + n.Text)
}
func (f *fakeLive) Take(_ context.Context, keys []string) error {
	return f.say("take " + strings.Join(keys, ","))
}
func (f *fakeLive) TakeAll(context.Context) error         { return f.say("take all") }
func (f *fakeLive) AskUnrestricted(context.Context) error { return f.say("ask") }
func (f *fakeLive) Metered() bool                         { return f.metered }
func (f *fakeLive) OnBeat(func(bool))                     {}

// liveRig is the app with notifications on and one machine's line, served, its dial never made.
func liveRig(t *testing.T) (*ConsoleApp, *fakeLive, *machineLine, func(func()), func(string)) {
	t.Helper()
	a, on, _ := phoneUpdateRig(t, &fakePhoneUpdater{})
	f := &fakeLive{}
	l := &machineLine{line: &noteline.Line{}, stop: func() {}, served: true}
	on(func() {
		a.PhoneLive, a.C.Relay = f, &console.Relay{}
		a.live.on, a.live.lines, a.inScope = true, map[string]*machineLine{liveMachine: l}, liveMachine
	})
	await := func(want string) {
		t.Helper()
		for range 200 {
			if strings.Contains(f.said(), want) {
				return
			}
			time.Sleep(5 * time.Millisecond)
		}
		t.Fatalf("the phone did %q, want %q", f.said(), want)
	}
	return a, f, l, on, await
}

func TestANoteIsShownInTheAppTooButNotAsItComesUp(t *testing.T) {
	a, f, l, on, await := liveRig(t)
	missed := noteline.Standing{Boot: "x", Notes: []noteline.Note{{Tag: "agent:a", Title: "Atlas replied", At: 5}}}
	on(func() {
		l.book = noteline.Book{Boot: "x", At: 1}
		a.live.frontAt = liveWall()
		a.liveStand(liveMachine, l, missed)
	})
	if f.said() != "" || l.book.At != 5 || len(l.book.Shown) != 0 {
		t.Fatalf("coming up it told %q, book %+v", f.said(), l.book)
	}
	on(func() {
		a.liveHear(liveMachine, l, noteline.Note{Tag: "agent:b", Title: "Pi replied", Text: "Done.", At: 6})
	})
	await("post Pi replied: Done.")
	on(func() {
		a.live.frontAt = liveWall().Add(-time.Hour)
		missed.Notes = append(missed.Notes, noteline.Note{Tag: "item:i", Title: "New note: Plan", ItemID: "i", At: 9})
		a.liveStand(liveMachine, l, missed)
	})
	await("post New note: Plan")
}

func TestOutOfSightANoteIsShownAndTheCanvasCatchesUp(t *testing.T) {
	a, _, l, on, await := liveRig(t)
	on(func() {
		a.liveAway()
		a.liveRest()
		if !a.C.Relay.Resting() {
			t.Error("the canvas goes on out of sight")
		}
		a.liveHear(liveMachine, l, noteline.Note{Tag: "agent:b", Title: "Pi replied", Text: "Done.", WorkspaceID: "w1", At: 6})
		if a.C.Relay.Resting() {
			t.Error("the canvas did not catch up")
		}
	})
	await("post Pi replied: Done.")
	raw, _ := a.C.Kept.Get(liveBookKey + liveMachine)
	var kept noteline.Book
	if json.Unmarshal([]byte(raw), &kept) != nil || kept.At != 6 || len(kept.Shown) != 1 {
		t.Fatalf("kept %q", raw)
	}
	on(a.liveFront)
	await("take all")
	if len(l.book.Shown) != 0 || a.C.Relay.Resting() {
		t.Fatalf("back on the screen: book %+v resting %v", l.book, a.C.Relay.Resting())
	}
}

func TestAMachineWithoutTheLineKeepsItsCanvasUnlessItIsPaidFor(t *testing.T) {
	a, f, l, on, _ := liveRig(t)
	on(func() {
		l.served = false
		a.liveAway()
		a.liveRest()
		if a.C.Relay.Resting() {
			t.Error("an older machine's only news was put to rest")
		}
		f.metered = true
		a.liveRest()
		if !a.C.Relay.Resting() {
			t.Error("it goes on where it is paid for")
		}
	})
}

func TestATappedNotificationSaysWhereItGoes(t *testing.T) {
	r, ok := liveNoteRoute(liveNoteKey(liveMachine, "agent:t-1") + "|w1")
	if !ok || r != (console.Route{Kind: "machine", Machine: liveMachine, Workspace: "w1", Agent: "t-1", Full: true, Side: "agents"}) {
		t.Fatalf("agent: %v %+v", ok, r)
	}
	r, ok = liveNoteRoute(liveNoteKey(liveMachine, "item:n-1") + "|w1")
	if !ok || r.Item != "n-1" || r.Side != "items" || r.Full {
		t.Fatalf("item: %v %+v", ok, r)
	}
	for _, bad := range []string{"", "agent:a", "line:x|agent:a|w", liveNoteKey(liveMachine, "agent:a"), liveNoteKey(liveMachine, "burst") + "|w"} {
		if _, ok := liveNoteRoute(bad); ok {
			t.Fatalf("%q was taken", bad)
		}
	}
}

func TestAReleaseGoesInByItselfOnceOutOfSight(t *testing.T) {
	up := &fakePhoneUpdater{}
	a, f, _, on, _ := liveRig(t)
	_ = f
	on(func() {
		a.PhoneUpdater = up
		a.upd.can = PhoneInstall{Installs: true, Allowed: true, Alone: true}
		a.upd.found, a.upd.held = &PhoneRelease{Version: "1.2.3", URL: "x"}, "/held.apk"
		a.phoneUpdateSchedule()
		a.liveAway()
		a.phoneUpdateQuietly()
	})
	time.Sleep(20 * time.Millisecond)
	if up.said() != "" {
		t.Fatalf("looked at, or just left: %q", up.said())
	}
	on(func() {
		a.live.awayAt = liveWall().Add(-2 * phoneUpdateAway)
		a.phoneUpdateQuietly()
		a.phoneUpdateQuietly()
	})
	for range 100 {
		if up.said() == "quietly" {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatalf("did %q, want quietly, once", up.said())
}
