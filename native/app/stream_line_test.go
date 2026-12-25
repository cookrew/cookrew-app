package app

import (
	"context"
	"encoding/json"
	"reflect"
	"sync"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// askedUpdates is an update that keeps what it was asked, for a test to run as the window would.
type askedUpdates struct {
	mu    sync.Mutex
	asked []func()
}

func (a *askedUpdates) update(fn func()) {
	a.mu.Lock()
	a.asked = append(a.asked, fn)
	a.mu.Unlock()
}

// take hands over what was asked since the last take.
func (a *askedUpdates) take() []func() {
	a.mu.Lock()
	defer a.mu.Unlock()
	fns := a.asked
	a.asked = nil
	return fns
}

// soon waits for the next asks, for as long as a timer of the line may take.
func (a *askedUpdates) soon() []func() {
	for wait := time.Now().Add(5 * time.Second); time.Now().Before(wait); time.Sleep(5 * time.Millisecond) {
		if fns := a.take(); len(fns) > 0 {
			return fns
		}
	}
	return nil
}

// A burst off the stream is two updates, not one for each change: the first is folded at
// once, the rest together a moment later, in the order they came.
func TestStreamLineFoldsABurstTogether(t *testing.T) {
	var l streamLine
	var asks askedUpdates
	var got []int
	hear := func(n int) { l.hear(asks.update, func() { got = append(got, n) }, true) }

	hear(1)
	first := asks.take()
	if len(first) != 1 {
		t.Fatalf("the first change after a quiet stretch asked for %d updates, want 1 at once", len(first))
	}
	first[0]()
	folded := time.Now()
	for n := 2; n <= 30; n++ {
		hear(n)
	}
	if now := asks.take(); len(now) != 0 {
		t.Fatalf("a burst inside %v asked for %d updates at once, want none", streamEvery, len(now))
	}
	later := asks.soon()
	if len(later) != 1 {
		t.Fatalf("the burst asked for %d updates, want 1", len(later))
	}
	// No sooner than streamEvery after the fold before it (a timer is never early by more than its tick).
	if waited := time.Since(folded); waited < streamEvery-20*time.Millisecond {
		t.Fatalf("the burst was asked for %v after the last fold, want %v", waited, streamEvery)
	}
	later[0]()
	want := make([]int, 30)
	for i := range want {
		want[i] = i + 1
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("folded %v, want every change once, in the order it came", got)
	}
	time.Sleep(streamEvery + 50*time.Millisecond)
	if more := asks.take(); len(more) != 0 {
		t.Fatalf("%d updates asked with nothing heard", len(more))
	}
}

// A change somebody is looking for folds the line at once, after what waited before it; the
// timer that was armed for the waiting ones then asks for nothing.
func TestStreamLineFoldsAtOnceForAChangeThatCannotWait(t *testing.T) {
	var l streamLine
	var asks askedUpdates
	var got []string
	hear := func(name string, waits bool) { l.hear(asks.update, func() { got = append(got, name) }, waits) }

	hear("row", true)
	for _, fn := range asks.take() {
		fn()
	}
	hear("cursor", true)
	hear("route", true)
	if now := asks.take(); len(now) != 0 {
		t.Fatalf("changes that can wait asked for %d updates at once, want none", len(now))
	}
	hear("canvas", false)
	now := asks.take()
	if len(now) != 1 {
		t.Fatalf("a change that cannot wait asked for %d updates, want 1 at once", len(now))
	}
	now[0]()
	if want := []string{"row", "cursor", "route", "canvas"}; !reflect.DeepEqual(got, want) {
		t.Fatalf("folded %v, want %v: what waited goes first", got, want)
	}
	time.Sleep(streamEvery + 100*time.Millisecond)
	if more := asks.take(); len(more) != 0 {
		t.Fatalf("the timer armed before the fold asked for %d updates with nothing left to fold", len(more))
	}
	// And the line goes on: the next change after that quiet stretch is at once again.
	hear("row again", true)
	if next := asks.take(); len(next) != 1 {
		t.Fatalf("the first change after a quiet stretch asked for %d updates, want 1", len(next))
	}
}

// What is heard while a fold is on its way rides with it, whether it could wait or not.
func TestStreamLineRidesWithAFoldOnItsWay(t *testing.T) {
	var l streamLine
	var asks askedUpdates
	var got []int
	hear := func(n int, waits bool) { l.hear(asks.update, func() { got = append(got, n) }, waits) }

	hear(1, true)
	hear(2, true)
	hear(3, false)
	hear(4, true)
	asked := asks.take()
	if len(asked) != 1 {
		t.Fatalf("four changes before the window answered asked for %d updates, want 1", len(asked))
	}
	asked[0]()
	if want := []int{1, 2, 3, 4}; !reflect.DeepEqual(got, want) {
		t.Fatalf("folded %v, want %v", got, want)
	}
}

// An update the window never ran must not hold the line for good: after streamStall the next
// change asks again, and nothing heard in between is lost.
func TestStreamLineAsksAgainWhenAnUpdateStaysAway(t *testing.T) {
	var l streamLine
	var asks askedUpdates
	var got []int
	fold := func(n int) func() { return func() { got = append(got, n) } }

	l.hear(func(func()) {}, fold(1), true) // the window drops this one
	l.hear(asks.update, fold(2), true)
	l.hear(asks.update, fold(3), false)
	if now := asks.take(); len(now) != 0 {
		t.Fatalf("%d updates asked while one was thought to be on its way", len(now))
	}
	l.mu.Lock()
	l.askedAt = l.askedAt.Add(-streamStall)
	l.mu.Unlock()
	l.hear(asks.update, fold(4), true)
	again := asks.take()
	if len(again) != 1 {
		t.Fatalf("after %v with no fold the line asked for %d updates, want 1", streamStall, len(again))
	}
	again[0]()
	if want := []int{1, 2, 3, 4}; !reflect.DeepEqual(got, want) {
		t.Fatalf("folded %v, want %v", got, want)
	}
}

// What waits is what only moves the page; what a person asked for does not.
func TestStreamWaitsOnlyForWhatMovesThePage(t *testing.T) {
	for _, kind := range []source.Kind{source.FleetChanged, source.ActivityChanged, source.UseSignalChanged,
		source.CardRouteChanged, source.RouteChanged, source.CableSignalChanged, source.SubagentsChanged, source.MonitorsChanged} {
		if !streamWaits(kind) {
			t.Errorf("%q does not wait: it would build a frame of its own", kind)
		}
	}
	for _, kind := range []source.Kind{source.WorkspaceChanged, source.WorkspacesChanged, source.NoteOpened,
		source.NativeRunAsked, source.HandoffsChanged, source.ChatEventChanged, source.TuningChanged,
		source.ListenChanged, source.SkinChanged, source.AccountChanged, source.EventLogged, source.Kind("a kind made later")} {
		if streamWaits(kind) {
			t.Errorf("%q waits: someone may be looking for it", kind)
		}
	}
}

// saidSource is the fixture's source whose stream says what a test gives it.
type saidSource struct {
	*accountSource
	say chan source.Change
}

func (s *saidSource) Follow(ctx context.Context, fn func(source.Change)) {
	for {
		select {
		case c := <-s.say:
			fn(c)
		case <-ctx.Done():
			return
		}
	}
}

// The page as it runs: sixty changes of an agent's cursor in one burst are folded twice, not
// sixty times, and the canvas that comes after them lands at once, after them.
func TestStreamChangesOfARunningPageAreFoldedTogether(t *testing.T) {
	src := &saidSource{accountSource: &accountSource{fx: loadFixture(t)}, say: make(chan source.Change)}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	updates := make(chan func(), 4096)
	s := &Store{stop: StopAgents}
	s.Run(ctx, src, func(fn func()) { updates <- fn })
	// run answers the asked updates on this goroutine, as the window's thread would, for d.
	run := func(d time.Duration) {
		until := time.After(d)
		for {
			select {
			case fn := <-updates:
				fn()
			case <-until:
				return
			}
		}
	}
	folds := func() int {
		s.stream.mu.Lock()
		defer s.stream.mu.Unlock()
		return s.stream.round
	}
	run(streamEvery + 300*time.Millisecond) // what the page reads at its start has landed; the stream is quiet
	before := folds()
	for i := 0; i < 60; i++ {
		src.say <- source.Change{Kind: source.UseSignalChanged, Payload: json.RawMessage(signalJSON("atlas", "click", float64(100+i), 160, ""))}
	}
	run(streamEvery + 300*time.Millisecond)
	if n := folds() - before; n < 1 || n > 2 {
		t.Fatalf("60 changes in one burst were folded %d times, want the first at once and the rest together", n)
	}
	cursors := s.use.cursors["c1"]
	if len(cursors) != 1 || cursors[0].Agent != "atlas" {
		t.Fatalf("cursors on the card: %+v, want the one agent's", cursors)
	}
	if want := float64(100+59) / 1180; cursors[0].X != want {
		t.Fatalf("the cursor stands at %v, want the last signal's %v", cursors[0].X, want)
	}

	// A browser step's keyframe is shown by no view: it asks for no fold and no frame.
	before = folds()
	for i := 0; i < 5; i++ {
		src.say <- source.Change{Kind: source.BrowserStepFrame, Payload: json.RawMessage(`{"card":"c1"}`)}
	}
	run(streamEvery + 100*time.Millisecond)
	if n := folds() - before; n != 0 {
		t.Fatalf("five keyframes were folded %d times, want none", n)
	}

	// A canvas cannot wait: it is folded at once, after a cursor change that was still waiting.
	before = folds()
	src.say <- source.Change{Kind: source.UseSignalChanged, Payload: json.RawMessage(signalJSON("atlas", "click", 700, 160, ""))}
	src.say <- source.Change{Kind: source.UseSignalChanged, Payload: json.RawMessage(signalJSON("atlas", "click", 800, 160, ""))}
	src.say <- source.Change{Kind: source.WorkspacesChanged, Payload: json.RawMessage(`{"activeId":"demo-ws","workspaces":[{"id":"demo-ws","name":"Renamed"}]}`)}
	run(50 * time.Millisecond)
	if got := s.use.cursors["c1"][0].X; got != float64(800)/1180 {
		t.Fatalf("the cursor stands at %v with the list folded, want the change before the list folded first", got)
	}
	if len(s.List.Workspaces) != 1 || s.List.Workspaces[0].Name != "Renamed" {
		t.Fatalf("the list was not folded at once: %+v", s.List.Workspaces)
	}
	if n := folds() - before; n < 1 || n > 2 {
		t.Fatalf("two waiting changes and one that cannot wait were folded %d times, want at most 2", n)
	}
}
