package app

import (
	"context"
	"slices"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/app/zoom"
	"github.com/egoist/mygo/ui"
)

// SwapCrew is the machine's swap (POST /api/workspaces/<id>/crew-swap): noted, and answered as the daemon would.
func (f *m17Fake) SwapCrew(_ context.Context, ws, a, b string) (map[string]string, error) {
	f.note("swap " + ws + " " + a + " " + b)
	f.mu.Lock()
	defer f.mu.Unlock()
	for i := range f.fx.Machines {
		if f.fx.Machines[i].Snapshot == nil {
			continue
		}
		for j := range f.fx.Machines[i].Snapshot.Workspaces {
			w := &f.fx.Machines[i].Snapshot.Workspaces[j]
			if w.ID == ws {
				w.Slots = zoom.Swapped(w.Slots, a, b)
				return w.Slots, nil
			}
		}
	}
	return nil, nil
}

// A face dragged onto another with the mouse: the two swap places at once, the
// machine is asked to keep it, the release opens no card, and the keys walk the
// crew as it now stands. Before (0.7.7): no face could be moved in the Go app,
// and the arrangement made on the web lived only in that page.
func TestCrewDragSwapsTwoFaces(t *testing.T) {
	src := newM17Fake(t)
	crowdLocal(src, 4)
	s, tt, cancel := runStop(t, src, StopAgents)
	defer cancel()
	ring := append([]dvSpot(nil), s.ak.ring...)
	if len(ring) < 3 {
		t.Fatalf("ring %+v", ring)
	}
	a, b := ring[0], ring[len(ring)-1]
	fa, fb := s.ak.at[a.key()], s.ak.at[b.key()]
	ax, ay := float32(fa.X+fa.W/2), float32(fa.Y+fa.H/2+HeaderH)
	bx, by := float32(fb.X+fb.W/2), float32(fb.Y+fb.H/2+HeaderH)
	tt.UsePointer(ui.PointerMouse, 0)
	tt.Press(ax, ay)
	tt.Frame()
	for i := 1; i <= 10; i++ {
		tt.Move(ax+(bx-ax)*float32(i)/10, ay+(by-ay)*float32(i)/10)
		tt.Frame()
	}
	if s.crewDropOn() != b.Agent {
		t.Fatalf("over %s the drop would swap with %q", b.Agent, s.crewDropOn())
	}
	tt.Release(bx, by)
	tt.Frame()
	tt.Frame()
	if s.card != "" {
		t.Fatalf("the drag's release opened a card: %q", s.card)
	}
	// crewSwap asks the machine from a goroutine: wait for the call itself, not for
	// two frames, which under load (12-05 release gates) came before it.
	want := "swap " + a.Workspace + " " + a.Agent + " " + b.Agent
	for deadline := time.Now().Add(5 * time.Second * testSlow); !slices.Contains(src.seen(), want); time.Sleep(10 * time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatalf("the machine was not asked to swap: %v", src.seen())
		}
	}
	// The two stand in each other's places now, and the keys walk them there.
	na, nb := s.ak.at[a.key()], s.ak.at[b.key()]
	if na.X != fb.X || na.Y != fb.Y || nb.X != fa.X || nb.Y != fa.Y {
		t.Fatalf("not swapped: a %+v (was %+v), b %+v (was %+v)", na, fa, nb, fb)
	}
	if s.ak.ring[0].Agent != b.Agent || s.ak.ring[len(s.ak.ring)-1].Agent != a.Agent {
		t.Fatalf("the keys' order did not follow the swap: first %s last %s", s.ak.ring[0].Agent, s.ak.ring[len(s.ak.ring)-1].Agent)
	}
}

// A press that does not move is still a press: it opens the face's card.
func TestCrewPressIsNotADrag(t *testing.T) {
	src := newM17Fake(t)
	s, tt, cancel := runStop(t, src, StopAgents)
	defer cancel()
	p := s.ak.ring[0]
	f := s.ak.at[p.key()]
	tt.UsePointer(ui.PointerMouse, 0)
	tt.ClickAt(float32(f.X+f.W/2), float32(f.Y+f.H/2+HeaderH))
	tt.Frame()
	if s.card != p.Agent {
		t.Fatalf("card %q, want %s", s.card, p.Agent)
	}
	for _, call := range src.seen() {
		if len(call) > 5 && call[:5] == "swap " {
			t.Fatalf("a press swapped: %v", src.seen())
		}
	}
}

// The machine's swaps lay the crew out, whatever this view did: another view's swap shows here.
func TestCrewFollowsTheMachinesSlots(t *testing.T) {
	src := newM17Fake(t)
	crowdLocal(src, 2)
	s, tt, cancel := runStop(t, src, StopAgents)
	defer cancel()
	ring := append([]dvSpot(nil), s.ak.ring...)
	a, b := ring[0], ring[1]
	fa, fb := s.ak.at[a.key()], s.ak.at[b.key()]
	ws := s.openWorkspace()
	ws.Slots = map[string]string{a.Agent: b.Agent, b.Agent: a.Agent}
	tt.Frame()
	if na := s.ak.at[a.key()]; na.X != fb.X || na.Y != fb.Y {
		t.Fatalf("a stands at %+v, want b's place %+v", na, fb)
	}
	if nb := s.ak.at[b.key()]; nb.X != fa.X || nb.Y != fa.Y {
		t.Fatalf("b stands at %+v, want a's place %+v", nb, fa)
	}
}
