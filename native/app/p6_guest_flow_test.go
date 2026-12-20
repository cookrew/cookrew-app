package app

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// guestDesk is the desktop's source with main's guest door: the key it holds
// for the machine, and the door answered by a fake machine (the relay and the
// session being main's, core/source/guest.go has their test).
type guestDesk struct {
	p2DeskSource
	key   string
	srv   *httptest.Server
	mu    sync.Mutex
	asked []string
	// keyAfter: the key is held only from this boot on (main's key round landing late).
	keyAfter, boots int
}

func (g *guestDesk) GuestBoot(context.Context, string) (string, error) {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.boots++
	if g.boots <= g.keyAfter {
		return "", nil
	}
	return g.key, nil
}
func (g *guestDesk) GuestDoor() http.RoundTripper { return guestRewrite{g} }

// guestRewrite carries a call on the guest's door to the fake machine: the
// relay's path form on the guest's origin, as main's door reads it.
type guestRewrite struct{ g *guestDesk }

func (r guestRewrite) RoundTrip(req *http.Request) (*http.Response, error) {
	if req.URL.Scheme != source.GuestScheme {
		return nil, fmt.Errorf("off the door: %s", req.URL)
	}
	_, route, _ := strings.Cut(req.URL.Path, "/api/m/"+req.URL.Host)
	r.g.mu.Lock()
	r.g.asked = append(r.g.asked, req.Header.Get("Authorization")+" "+route)
	r.g.mu.Unlock()
	out := req.Clone(req.Context())
	u := r.g.srv.URL + route
	if req.URL.RawQuery != "" {
		u += "?" + req.URL.RawQuery
	}
	out.URL, _ = out.URL.Parse(u)
	out.Host, out.RequestURI = "", ""
	return http.DefaultTransport.RoundTrip(out)
}

// guestMachine is that machine's API (the fixture's Studio Mac, as the console flow serves it).
func guestMachine(t *testing.T, fx Fixture, refuse *bool) *httptest.Server {
	snap := fx.Machines[0].Snapshot
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if refuse != nil && *refuse && r.URL.Path == "/api/workspaces" {
			w.WriteHeader(http.StatusUnauthorized)
			fmt.Fprint(w, `{"error":"bad token"}`)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api/workspace":
			w.Write(fx.Canvas)
		case "/api/workspaces":
			fmt.Fprintf(w, `{"activeId":%q,"workspaces":[{"id":%q,"name":"Release Room"},{"id":%q,"name":"Docs Site"}]}`,
				snap.Workspaces[0].ID, snap.Workspaces[0].ID, snap.Workspaces[1].ID)
		case "/api/skin":
			fmt.Fprint(w, `{"skin":"ink"}`)
		case "/api/fleet/gauges":
			json.NewEncoder(w).Encode(fx.Machines[0].Gauges)
		case "/api/fleet/stream":
			w.Header().Set("Content-Type", "text/event-stream")
			b, _ := json.Marshal(map[string]any{"type": "snapshot", "snapshot": snap})
			fmt.Fprintf(w, "data: %s\n\n", b)
			w.(http.Flusher).Flush()
			<-r.Context().Done()
		case "/api/events":
			w.Header().Set("Content-Type", "text/event-stream")
			fmt.Fprint(w, ": ready\n\n")
			w.(http.Flusher).Flush()
			<-r.Context().Done()
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(srv.Close)
	return srv
}

// guestFlow is the desktop on its devices stop with a guest door to another machine of the account.
func guestFlow(t *testing.T, key string, refuse *bool) (*Store, *guestDesk, *ui.Tester, func(string, func() bool), *Machine) {
	t.Helper()
	fx := loadFixture(t)
	updates := make(chan func(), 256)
	desk := &guestDesk{p2DeskSource: p2DeskSource{accountSource: &accountSource{fx: fx}}, key: key, srv: guestMachine(t, fx, refuse)}
	// After the machine's server: cleanups run last first, and its open streams end with the app.
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	s := &Store{Machines: fx.Machines, Skin: "ink", stop: StopDevices, src: desk, ctx: ctx, update: func(fn func()) { updates <- fn }}
	s.p6.faceAt = func() float64 { return 0 }
	var canvas Workspace
	json.Unmarshal(fx.Canvas, &canvas)
	s.Workspace = &canvas
	var other *Machine
	for i := range s.Machines {
		if !s.Machines[i].Local && s.Machines[i].Online {
			other = &s.Machines[i]
		}
	}
	if other == nil {
		t.Skip("the fixture has no other machine online")
	}
	view := ui.NewTester(s.View, 1180, 760)
	wait := func(what string, ready func() bool) {
		t.Helper()
		deadline := time.After(8 * testSlow * time.Second)
		for !ready() {
			select {
			case fn := <-updates:
				fn()
				view.Frame()
			case <-time.After(20 * time.Millisecond):
				view.Frame()
			case <-deadline:
				t.Fatalf("waiting for %s: %q", what, view.Texts())
			}
		}
	}
	return s, desk, view, wait, other
}

// Into another machine from its frame on the devices stop: that machine's app
// drawn here on the guest's door with its key, its own stops under this
// window's title line (no second one), the title line naming where it stands,
// and its outermost stop the way out.
func TestP6GuestOpensTheMachinesApp(t *testing.T) {
	s, desk, view, wait, other := guestFlow(t, "K-other", nil)
	if err := view.Click(other.nameOf()); err != nil {
		// The frame's label is its machine's; pressing it is enterMachine.
		s.enterMachine(other.ID)
	}
	if s.p6.guest == nil {
		t.Fatal("not inside the machine")
	}
	wait("the machine's app", func() bool { return s.p6.guest != nil && s.p6.guest.state == "open" && view.HasText("Docs Site") })
	g := s.p6.guest
	wait("its fleet", func() bool { st := g.st; return st.localMachine() != nil && st.localMachine().Snapshot != nil })
	view.Frame()
	if g.st.stop != StopWorkspaces || g.st.headH() != 0 {
		t.Fatalf("the guest at %v with a title line %v", g.st.stop, g.st.headH())
	}
	// The guest's list of workspaces is its own read, beside the fleet's: it may land a beat later.
	askedNow := func() string {
		desk.mu.Lock()
		defer desk.mu.Unlock()
		return strings.Join(desk.asked, "\n")
	}
	wait("the machine asked with its key", func() bool { return strings.Contains(askedNow(), "Bearer K-other /api/workspaces") })
	wait("its list", func() bool { return len(g.st.List.Workspaces) > 1 })
	if in := s.p7Inside; in == nil || in.device != other.nameOf() || in.workspace != "" {
		t.Fatalf("title line %+v", in)
	}
	// Into a workspace of it: the title line names it.
	if err := view.Click("Open Docs Site agents"); err != nil {
		g.st.openCrew(g.st.List.Workspaces[1].ID)
	}
	wait("its workspace", func() bool { return g.st.stop == StopAgents && s.p7Inside != nil && s.p7Inside.workspace != "" })
	// The title line's device step goes to its workspaces, and from there out of it.
	s.p7GuestCommand("device")
	view.Frame()
	if g.st.stop != StopWorkspaces || s.p6.guest != g {
		t.Fatalf("device step: %v (inside %v)", g.st.stop, s.p6.guest != nil)
	}
	s.p7GuestCommand("device")
	view.Frame()
	if s.p6.guest != nil || s.p7Inside != nil || s.stop != StopDevices {
		t.Fatalf("not out of the machine: %v %+v %v", s.p6.guest != nil, s.p7Inside, s.stop)
	}
	if g.st.ctx.Err() == nil {
		t.Fatal("the machine's app kept running after the visit")
	}

	// Again, and its own devices stop is leaving it.
	s.enterMachine(other.ID)
	wait("the machine's app again", func() bool { return s.p6.guest != nil && s.p6.guest.state == "open" })
	s.p6.guest.st.goStop(StopDevices)
	view.Frame()
	if s.p6.guest != nil || s.stop != StopDevices || s.p6.left != "" {
		t.Fatalf("its devices stop did not leave it quietly: %v %q", s.p6.guest != nil, s.p6.left)
	}
}

// shortKeyWait makes the press's wait for a key test-sized.
func shortKeyWait(t *testing.T) {
	wait, every := guestKeyWait, guestKeyEvery
	guestKeyWait, guestKeyEvery = 300*time.Millisecond, 20*time.Millisecond
	t.Cleanup(func() { guestKeyWait, guestKeyEvery = wait, every })
}

// A sandbox just Ready has no key here until main's round lands: the press waits
// for it, opening, and goes in, with no "can't be opened yet" (owner 12-20).
func TestP6GuestWaitsForItsKey(t *testing.T) {
	shortKeyWait(t)
	s, desk, view, wait, other := guestFlow(t, "K-late", nil)
	desk.keyAfter = 3
	s.enterMachine(other.ID)
	wait("the machine's app", func() bool { return s.p6.guest != nil && s.p6.guest.state == "open" })
	if s.p6.left != "" || view.HasText("can’t be opened yet") {
		t.Fatalf("left with %q", s.p6.left)
	}
	desk.mu.Lock()
	boots := desk.boots
	desk.mu.Unlock()
	if boots != 4 {
		t.Fatalf("asked for the key %d times, want 4", boots)
	}
}

// No key held for it, however long it waits: the window leaves it and says why (machine-guest-words.ts · no-key).
func TestP6GuestWithNoKey(t *testing.T) {
	shortKeyWait(t)
	s, _, view, wait, other := guestFlow(t, "", nil)
	s.enterMachine(other.ID)
	wait("the leave", func() bool { return s.p6.guest == nil })
	want := other.nameOf() + " can’t be opened yet: this Mac is still fetching its key there. Try again in a moment."
	wait("why", func() bool { return view.HasText(want) })
	if err := view.Click("Dismiss"); err != nil {
		t.Fatal(err)
	}
	view.Frame()
	if view.HasText(want) {
		t.Fatal("Dismiss left the line")
	}
}

// That machine refusing the key: out, with the sentence (key-refused).
func TestP6GuestKeyRefused(t *testing.T) {
	refuse := true
	s, _, view, wait, other := guestFlow(t, "K-old", &refuse)
	s.enterMachine(other.ID)
	want := other.nameOf() + " no longer takes this Mac’s key. A new one is fetched on its own; open it again in a moment."
	wait("the refusal", func() bool { return s.p6.guest == nil && view.HasText(want) })
}

// Entering a machine draws its crew from the fleet this window already read of it: its own
// feed's first snapshot (here never sent) is not waited for. The copy is the guest's own.
func TestP6GuestStandsOnTheFleetAlreadyRead(t *testing.T) {
	s, desk, _, wait, other := guestFlow(t, "K-other", nil)
	if other.Snapshot == nil {
		t.Skip("the fixture's other machine was never read")
	}
	inner := desk.srv
	silent := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/fleet/stream" {
			w.Header().Set("Content-Type", "text/event-stream")
			w.(http.Flusher).Flush()
			<-r.Context().Done()
			return
		}
		inner.Config.Handler.ServeHTTP(w, r)
	}))
	t.Cleanup(func() { silent.CloseClientConnections(); silent.Close() })
	desk.srv = silent
	s.enterMachine(other.ID)
	wait("the machine's crew", func() bool {
		g := s.p6.guest
		return g != nil && g.st != nil && g.st.localMachine() != nil && g.st.localMachine().Snapshot != nil
	})
	got := s.p6.guest.st.localMachine().Snapshot
	if got == other.Snapshot || len(got.Workspaces) != len(other.Snapshot.Workspaces) {
		t.Fatalf("the guest's fleet is not a copy of the one read: same %v, %d workspaces", got == other.Snapshot, len(got.Workspaces))
	}
}
