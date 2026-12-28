package app

import (
	"context"
	"errors"
	"fmt"
	"math"
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// gatedPages answers an agent's first page when the test lets it, and keeps who was asked, in order.
type gatedPages struct {
	mu    sync.Mutex
	asked []string
	gates map[string]chan error
	over  chan struct{} // closed when the test ends: a page still held is let go
}

func newGatedPages(t *testing.T) *gatedPages {
	g := &gatedPages{gates: map[string]chan error{}, over: make(chan struct{})}
	t.Cleanup(func() { close(g.over) })
	return g
}

func (g *gatedPages) gate(id string) chan error {
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.gates[id] == nil {
		g.gates[id] = make(chan error, 8)
	}
	return g.gates[id]
}

func (g *gatedPages) RevalidateTurnTail(ctx context.Context, id string, _ int, _ string) (source.ValidatedTurnTail, error) {
	gate := g.gate(id)
	g.mu.Lock()
	g.asked = append(g.asked, id)
	g.mu.Unlock()
	for {
		select {
		case err := <-gate:
			return source.ValidatedTurnTail{TurnTail: source.TurnTail{Turns: ledgerOf(3), Total: 3}}, err
		case <-g.over:
			return source.ValidatedTurnTail{}, context.Canceled
		case <-ctx.Done():
			if !errors.Is(ctx.Err(), context.DeadlineExceeded) {
				return source.ValidatedTurnTail{}, ctx.Err()
			}
			// The request's own 15 s ran out, on a slow run: the test still holds the page, and
			// a page that failed would hold no other back.
			ctx = context.Background()
		}
	}
}

func (g *gatedPages) WholeTurn(context.Context, string, int) (source.TurnRecord, error) {
	return source.TurnRecord{}, errors.New("not asked here")
}

// ids is who was asked, each once, in the order of the alphabet.
func (g *gatedPages) ids() []string {
	g.mu.Lock()
	defer g.mu.Unlock()
	out := slices.Clone(g.asked)
	slices.Sort(out)
	return slices.Compact(out)
}

type gatedAnywhere struct {
	failingAnywhere
	*gatedPages
}

func (p gatedAnywhere) RevalidateTurnTail(ctx context.Context, id string, n int, tag string) (source.ValidatedTurnTail, error) {
	return p.gatedPages.RevalidateTurnTail(ctx, id, n, tag)
}

func (p gatedAnywhere) WholeTurn(ctx context.Context, id string, i int) (source.TurnRecord, error) {
	return p.gatedPages.WholeTurn(ctx, id, i)
}

// coldFeed is sw's feed of twelve finished agents and no page held, opened: zz-00 stands at its head,
// zz-11 at its foot, where a feed opens.
func coldFeed(t *testing.T, sw *sourceWorld) (*gatedPages, []string) {
	t.Helper()
	s := sw.s
	pages := newGatedPages(t)
	s.src = gatedAnywhere{failingAnywhere{remoteLike{&accountSource{fx: loadFixture(t)}}, nil}, pages}
	like := chatAgentNamed(t, s, "Checker")
	ws := s.openWorkspace()
	ws.Agents = nil
	all := []string{"ds-editor"} // of another workspace, asked for the capsule: never in sight
	for i := range 12 {
		a := like
		at, reply := float64(1_700_000_000_000+i*60_000), "Read the notes, checked each link in them, and wrote what was missing."
		a.ID, a.Name, a.Phase, a.PhaseSince, a.Reply, a.Attachments = fmt.Sprintf("zz-%02d", i), fmt.Sprintf("Agent %02d", i), "replied", &at, &reply, nil
		ws.Agents = append(ws.Agents, a)
		all = append(all, a.ID)
	}
	s.slips = crewSlips{}
	s.chatRowH, s.chatRowNew = nil, nil // no row measured yet
	s.chatScroll.Y = math.MaxFloat32
	return pages, all
}

// inSight is the agents whose names stand in the feed's part of the window, read off the page.
func inSight(sw *sourceWorld) (out []string) {
	for _, n := range sw.tt.AccessAll() {
		var i int
		if _, err := fmt.Sscanf(n.Name, "Agent %02d", &i); err != nil || n.Name != fmt.Sprintf("Agent %02d", i) {
			continue
		}
		if n.Bounds.X > float32(sw.w)/3 && sw.w > 390 || sw.w == 390 { // not the Bench's
			if n.Bounds.H > 0 && n.Bounds.Y > 60 && n.Bounds.Y+n.Bounds.H < float32(sw.h)-90 && !slices.Contains(out, fmt.Sprintf("zz-%02d", i)) {
				out = append(out, fmt.Sprintf("zz-%02d", i))
			}
		}
	}
	slices.Sort(out)
	return out
}

func holdFirstPages(t *testing.T, d time.Duration) {
	was := slipViewWait
	slipViewWait = d
	t.Cleanup(func() { slipViewWait = was })
}

// overALine runs check on each way in that reads over a line, its cold feed open.
func overALine(t *testing.T, check func(t *testing.T, sw *sourceWorld, pages *gatedPages, all []string)) {
	asShipped(t)
	onEverySource(t, 390, func(t *testing.T, sw *sourceWorld) {
		pages, all := coldFeed(t, sw)
		sw.settle()
		sw.settle()
		if sw.kind == sourceOwn {
			if got := pages.ids(); !slices.Equal(got, all) {
				t.Fatalf("this machine's own agents: asked for %v at once, want all", got)
			}
			return
		}
		check(t, sw, pages, all)
	})
}

func TestTheFirstPagesInSightGoFirstOnEverySource(t *testing.T) {
	holdFirstPages(t, time.Hour)
	overALine(t, func(t *testing.T, sw *sourceWorld, pages *gatedPages, all []string) {
		asked := pages.ids()
		seen := inSight(sw)
		if len(asked) == 0 || len(asked) > 6 || !slices.Contains(asked, "zz-11") || len(seen) == 0 {
			t.Fatalf("asked first for %v, in sight %v", asked, seen)
		}
		for _, id := range seen {
			if !slices.Contains(asked, id) {
				t.Fatalf("%s is in sight and waits: asked %v", id, asked)
			}
		}
		if !slices.Equal(asked, all[len(all)-len(asked):]) {
			t.Fatalf("asked for %v, not the feed's foot", asked)
		}
		// All but one of them come: only what comes into sight as they do is asked for.
		for _, id := range asked[1:] {
			pages.gate(id) <- nil
		}
		sw.settle()
		got := pages.ids()
		if !sw.s.slips.view.on[asked[0]] {
			t.Fatalf("%s left the screen: this checks nothing", asked[0])
		}
		for _, id := range got {
			if !slices.Contains(asked, id) && !sw.s.slips.view.on[id] {
				t.Fatalf("%s has not come, and %s, out of sight, is asked for: %v", asked[0], id, got)
			}
		}
		for _, id := range all { // the last, and whatever is asked for from here on
			pages.gate(id) <- nil
		}
		sw.settle()
		sw.settle()
		if got := pages.ids(); !slices.Equal(got, all) {
			t.Fatalf("those in sight came: asked %v, want all", got)
		}
	})
}

// One in sight that failed holds nobody.
func TestAFirstPageInSightThatFailedHoldsNoOther(t *testing.T) {
	holdFirstPages(t, time.Hour)
	overALine(t, func(t *testing.T, sw *sourceWorld, pages *gatedPages, all []string) {
		for _, id := range all[len(all)-8:] { // those in sight, and any that comes into it meanwhile
			pages.gate(id) <- errLine
		}
		sw.settle()
		sw.settle()
		if got := pages.ids(); !slices.Equal(got, all) {
			t.Fatalf("those in sight failed: asked %v, want all", got)
		}
		// Asked again, it holds nobody either (slip_again.go).
		if h := (&slipHist{got: slipTailNone, asking: true, fails: 1}); h.slipFirstDue() {
			t.Fatal("a page asked for again keeps the others waiting")
		}
	})
}

// One in sight that never comes holds the others for the bound and no longer.
func TestTheOtherFirstPagesGoAtTheBoundOnEverySource(t *testing.T) {
	holdFirstPages(t, time.Hour)
	overALine(t, func(t *testing.T, sw *sourceWorld, pages *gatedPages, all []string) {
		if got := pages.ids(); len(got) == len(all) {
			t.Fatal("nothing waits before the bound")
		}
		for _, h := range sw.s.slips.hist {
			h.held = h.held.Add(-slipViewWait)
		}
		sw.settle()
		if got := pages.ids(); !slices.Equal(got, all) {
			t.Fatalf("past the bound: asked %v, want all", got)
		}
	})
}

// A block scrolled into sight is asked for at once; those still out of it go on waiting.
func TestABlockScrolledIntoSightIsAskedForAtOnce(t *testing.T) {
	holdFirstPages(t, time.Hour)
	overALine(t, func(t *testing.T, sw *sourceWorld, pages *gatedPages, all []string) {
		if slices.Contains(pages.ids(), "zz-00") {
			t.Fatal("the feed's head is asked for before it is in sight")
		}
		sw.s.chatScroll.Y = 0
		sw.settle()
		got := pages.ids()
		if !slices.Contains(got, "zz-00") {
			t.Fatalf("the feed's head is in sight and waits: asked %v", got)
		}
		if len(got) == len(all) {
			t.Fatalf("those between are not in sight, and were asked for: %v", got)
		}
	})
}

// Nothing else need happen for the bound to be kept: the page that waits asks for the frame itself.
func TestAPageThatWaitsWakesTheFeedAtTheBound(t *testing.T) {
	holdFirstPages(t, 30*time.Millisecond)
	src := &pagedTails{gate: make(chan struct{}, 1)}
	src.has("one", ledgerOf(3)...)
	s, desk := tailStore(t, pagedSource{&tailSource{accountSource: &accountSource{}}, src})
	s.PathRelayed, s.stop = true, StopAgents
	s.Machines = []Machine{{Local: true, Online: true, Snapshot: &FleetSnapshot{Workspaces: []FleetWorkspace{{ID: "w", State: "focused"}}}}}
	a := FleetAgent{ID: "a", Phase: "replied"}
	s.slipTurns(a)
	if len(src.asked()) != 0 {
		t.Fatal("asked before the feed was laid out")
	}
	desk.land() // the wake, and nothing before it
	s.slipTurns(a)
	waitFor(t, func() bool { return len(src.asked()) == 1 })
}

// The first frame measures the rows, and what is in sight is known only then: the feed wants one more
// frame for the pages that wait, and none when nothing waits or nothing moved.
func TestAFeedJustMeasuredWantsAnotherFrame(t *testing.T) {
	holdFirstPages(t, time.Hour)
	waits := &slipHist{at: "-", got: slipTailNone, held: time.Now()}
	s := &Store{PathRelayed: true}
	s.slips.hist = map[string]*slipHist{"a": waits}
	if !s.slipViewLaid("w", nil) || s.slips.view.on != nil {
		t.Fatal("a row not measured yet: the next frame is not asked for, or something is said to be in sight")
	}
	if !s.slipViewLaid("w", map[string]bool{"a": true}) || s.slipViewLaid("w", map[string]bool{"a": true}) {
		t.Fatal("wants a frame when what is in sight is first known, and not again")
	}
	if !s.slipViewLaid("other", map[string]bool{"a": true}) {
		t.Fatal("another workspace's feed is not the one laid before")
	}
	waits.at = "asked"
	if s.slipViewLaid("w", map[string]bool{}) {
		t.Fatal("nothing waits, and a frame is asked for")
	}
}

// A missing layout must not delay reads that are outside the visible feed's
// first-page ordering. The same store with a feed in view would wait.
func TestFirstPageOrderingDoesNotHoldReadsOutsideTheFeed(t *testing.T) {
	holdFirstPages(t, time.Hour)
	for _, tc := range []struct {
		name  string
		stop  Stop
		sheet string
		rest  bool
		wait  bool
	}{
		{name: "feed without layout", stop: StopAgents, wait: true},
		{name: "no feed", stop: StopWorkspaces},
		{name: "phone bench", stop: StopAgents, sheet: "bench"},
		{name: "phone shelf", stop: StopAgents, sheet: "shelf"},
		{name: "rest read", stop: StopAgents, rest: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			pages := newGatedPages(t)
			s, _ := tailStore(t, gatedAnywhere{failingAnywhere{remoteLike{&accountSource{}}, nil}, pages})
			s.PathRelayed, s.stop, s.chatSheet = true, tc.stop, tc.sheet
			s.Machines = []Machine{{Local: true, Online: true, Snapshot: &FleetSnapshot{Workspaces: []FleetWorkspace{{ID: "w", State: "focused"}}}}}
			a := FleetAgent{ID: "a", Phase: "replied"}
			want := slipTailRound
			if tc.rest {
				a.Phase, want = "offline", slipTailRest
				s.slipLastTurns(a)
			} else {
				s.slipTurns(a)
			}
			h := s.slips.hist[a.ID]
			if h.asking == tc.wait {
				t.Fatalf("asking = %v, want %v", h.asking, !tc.wait)
			}
			if !tc.wait {
				if h.tail != want {
					t.Fatalf("asked for %d turns, want %d", h.tail, want)
				}
				waitFor(t, func() bool { return slices.Contains(pages.ids(), a.ID) })
			}
		})
	}
}

// A workspace that is left cannot lend its finished view to a new workspace
// whose feed has not laid out yet.
func TestAWorkspaceSwitchWaitsForItsOwnLayoutOnEverySource(t *testing.T) {
	holdFirstPages(t, time.Hour)
	asShipped(t)
	onEverySource(t, 390, func(t *testing.T, sw *sourceWorld) {
		pages, _ := coldFeed(t, sw)
		s := sw.s
		s.slipViewLaid(s.openWorkspace().ID, map[string]bool{"zz-11": true})
		m := s.localMachine()
		a := s.openWorkspace().Agents[0]
		a.ID, a.Name = "zz-other", "Other workspace agent"
		ws := FleetWorkspace{ID: "zz-other-workspace", Agents: []FleetAgent{a}}
		fleet := *m.Snapshot
		fleet.Workspaces = append(slices.Clone(fleet.Workspaces), ws)
		m.Snapshot = &fleet
		s.open = ws.ID
		// Call before drawing the new workspace's feed.
		s.slipTurns(a)
		h := s.slips.hist[a.ID]
		if h.asking == s.PathRelayed {
			t.Fatalf("after a switch before layout: asking=%v, reads over a line=%v", h.asking, s.PathRelayed)
		}
		sw.settle() // let the new workspace lay out its own feed
		waitFor(t, func() bool { return slices.Contains(pages.ids(), a.ID) })
	})
}

// A retry is already scheduled by slipAgain; it must not join the queue for
// first pages, even when the feed has not been laid out.
func TestAPageAlreadyAskedForDoesNotWaitLikeAFirstPage(t *testing.T) {
	holdFirstPages(t, time.Hour)
	pages := newGatedPages(t)
	s, _ := tailStore(t, gatedAnywhere{failingAnywhere{remoteLike{&accountSource{}}, nil}, pages})
	s.PathRelayed, s.stop = true, StopAgents
	s.Machines = []Machine{{Local: true, Online: true, Snapshot: &FleetSnapshot{Workspaces: []FleetWorkspace{{ID: "w", State: "focused"}}}}}
	a := FleetAgent{ID: "a", Phase: "replied"}
	h := &slipHist{at: s.slipAt(a), got: slipTailNone, tail: slipTailRound, fails: 1}
	s.slips.hist = map[string]*slipHist{a.ID: h}
	s.slips.again = slipAgain{next: h, named: true, until: time.Now().Add(time.Hour)}
	s.slipTurns(a)
	if !h.asking || s.slips.again.out != h {
		t.Fatal("the scheduled retry waits for the first-page layout")
	}
	waitFor(t, func() bool { return slices.Contains(pages.ids(), a.ID) })
}
