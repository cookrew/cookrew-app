package app

import (
	"fmt"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// crowdLocal gives this machine's first workspace n more resting agents, as the
// owner's Mac has (25 in one workspace, 29 in another, 8 workspaces).
func crowdLocal(src *m17Fake, n int) {
	ws := &src.fx.Machines[0].Snapshot.Workspaces[0]
	for i := 0; i < n; i++ {
		ws.Agents = append(ws.Agents, FleetAgent{ID: fmt.Sprintf("crowd-%02d", i), Name: fmt.Sprintf("Crowd %02d", i), Harness: "claude", Phase: "offline"})
	}
}

func runDevices(t *testing.T, src *m17Fake) (*Store, *ui.Tester, func()) {
	t.Helper()
	s, tt, updates, cancel := runM17(t, src, StopDevices)
	for i := 0; i < 4; i++ {
		tt.Frame()
		for len(updates) > 0 {
			(<-updates)()
		}
	}
	return s, tt, cancel
}

// Every agent of every workspace is on this machine's screen, faces wrapped
// inside the frame, and the screen scrolls to the ones below its fold — by the
// wheel and by a finger. Before: one unwrapped row per workspace, clipped at
// the bezel, and no scrolling: the owner's Mac showed 12 of 25.
func TestDevicesScreenHoldsEveryAgent(t *testing.T) {
	src := newM17Fake(t)
	crowdLocal(src, 40)
	s, tt, cancel := runDevices(t, src)
	defer cancel()
	local := s.Machines[0].ID
	first, last := s.dv.face[local+"|rr-planner"], dvKey(local, "crowd-39")
	lastAt, ok := s.dv.face[last]
	if !ok {
		t.Fatalf("the 40th crowd agent has no face on the screen: %v", len(s.dv.face))
	}
	// Wrapped: no face runs past the first one's right by more than the screen is wide.
	scr, ok := tt.Access(s.Machines[0].nameOf() + "'s agents")
	if !ok {
		t.Fatalf("no scrolling screen")
	}
	right := float64(scr.Bounds.X + scr.Bounds.W)
	for key, f := range s.dv.face {
		if f.X+f.W > right+1 && key[:len(local)] == local {
			t.Fatalf("face %s at %.0f runs past the screen's right %.0f (not wrapped)", key, f.X+f.W, right)
		}
	}
	if lastAt.Y <= first.Y {
		t.Fatalf("the crowd did not wrap to rows below: first %.0f last %.0f", first.Y, lastAt.Y)
	}
	st := s.dv.scrollOf(local)
	if st.MaxY <= 0 {
		t.Fatalf("the screen does not scroll though its faces overflow: MaxY %v", st.MaxY)
	}
	// A touchpad over the screen scrolls it at once; a mouse wheel's notch glides there.
	cx, cy := scr.Bounds.X+scr.Bounds.W/2, scr.Bounds.Y+scr.Bounds.H/2
	tt.Scroll(cx, cy, 0, 120)
	tt.Frame()
	if st.Y <= 0 {
		t.Fatalf("the touchpad did not scroll the screen: Y %v", st.Y)
	}
	pad := st.Y
	tt.Wheel(cx, cy, 0, 120)
	for i := 0; i < 20; i++ {
		tt.Advance(30 * time.Millisecond)
		tt.Frame()
	}
	if st.Y <= pad {
		t.Fatalf("the wheel did not scroll the screen: %v → %v", pad, st.Y)
	}
	// A finger drags it back up.
	before := st.Y
	top := scr.Bounds.Y + 8
	tt.FingerDown(cx, top)
	for i := 1; i <= 10; i++ {
		tt.FingerMove(cx, top+float32(i*12))
		tt.Advance(16 * time.Millisecond)
		tt.Frame()
	}
	tt.FingerUp(cx, top+120)
	tt.Frame()
	if st.Y >= before {
		t.Fatalf("a finger did not scroll the screen: %v → %v", before, st.Y)
	}
}

func dvKey(machine, agent string) string { return machine + "|" + agent }

// This machine's face pops its agent's card; the same face again opens that
// agent in full (its workspace switched to); a press on the paper beside the
// machines, or on a frame, only closes the card. Before: this machine's faces
// took no press at all.
func TestDevicesLocalFacePopsItsCard(t *testing.T) {
	src := newM17Fake(t)
	s, tt, cancel := runDevices(t, src)
	defer cancel()
	if err := tt.Click("Editor, done, in Docs Site"); err != nil {
		t.Fatalf("no face to press: %v · %q", err, tt.Texts())
	}
	tt.Frame()
	if s.dv.pick == nil || s.dv.pick.Agent != "ds-editor" {
		t.Fatalf("no card picked: %+v", s.dv.pick)
	}
	if _, ok := tt.Access("Editor's card"); !ok {
		t.Fatalf("the card did not pop")
	}
	// Another workspace's agent: no × on its card (pickCard passes no onDelete).
	if _, ok := tt.Access("Remove Editor"); ok {
		t.Fatalf("a × on another workspace's agent's card")
	}
	// Another face (here on the other machine): its card, at once.
	if err := tt.Click("Builder, working, on Build Server"); err != nil {
		t.Fatal(err)
	}
	tt.Frame()
	if s.dv.pick != nil || s.m17.remote == nil || s.m17.remote.AgentID != "nb-builder" {
		t.Fatalf("a second face did not switch the card: local %+v remote %+v", s.dv.pick, s.m17.remote)
	}
	// A press on the paper beside the machines: the card closes, the stop stays.
	tt.ClickAt(700, HeaderH+30)
	tt.Frame()
	if s.dv.pick != nil || s.stop != StopDevices {
		t.Fatalf("paper press: pick %+v stop %v", s.dv.pick, s.stop)
	}
	// The same face twice opens it in full, in its workspace.
	for i := 0; i < 2; i++ {
		if err := tt.Click("Editor, done, in Docs Site"); err != nil {
			t.Fatalf("press %d on the face: %v", i+1, err)
		}
		tt.Frame()
	}
	tt.Frame()
	if s.full != "ds-editor" || s.open != "demo-ws-1796031256500-1" {
		t.Fatalf("second press: full %q open %q", s.full, s.open)
	}
}

// With a card up the dock still takes its press and the screen still scrolls
// (the review of 7725217b: a stage-wide veil ate both).
func TestDevicesCardLeavesTheDockAndTheScroll(t *testing.T) {
	src := newM17Fake(t)
	crowdLocal(src, 40)
	s, tt, cancel := runDevices(t, src)
	defer cancel()
	if err := tt.Click("Planner, needs you, in Release Room"); err != nil {
		t.Fatal(err)
	}
	tt.Frame()
	scr, ok := tt.Access(s.Machines[0].nameOf() + "'s agents")
	if !ok {
		t.Fatal("no screen")
	}
	tt.Scroll(scr.Bounds.X+scr.Bounds.W/2, scr.Bounds.Y+scr.Bounds.H/2, 0, 120)
	tt.Frame()
	if st := s.dv.scrollOf(s.Machines[0].ID); st.Y <= 0 {
		t.Fatalf("the screen did not scroll with a card up: %v", st.Y)
	}
	if err := tt.Click("WORKSPACES"); err != nil {
		t.Fatalf("the dock did not take its press with a card up: %v", err)
	}
	tt.Frame()
	if s.stop != StopWorkspaces || s.dv.pick != nil {
		t.Fatalf("dock: stop %v pick %+v", s.stop, s.dv.pick)
	}
}

// Another machine's card with words typed stays when the stop is pressed beside it.
func TestDevicesRemoteDraftKeepsItsCard(t *testing.T) {
	src := newM17Fake(t)
	s, tt, cancel := runDevices(t, src)
	defer cancel()
	if err := tt.Click("Builder, working, on Build Server"); err != nil {
		t.Fatal(err)
	}
	tt.Frame()
	if s.m17.remote == nil {
		t.Fatal("no remote card")
	}
	s.m17.remote.draft = "half a reply"
	tt.ClickAt(700, HeaderH+30)
	tt.Frame()
	if s.m17.remote == nil {
		t.Fatal("a press beside it dropped a typed reply")
	}
	s.m17.remote.draft = ""
	tt.ClickAt(700, HeaderH+30)
	tt.Frame()
	if s.m17.remote != nil {
		t.Fatal("an empty card stayed")
	}
}

// The arrows stay with a reply box that holds words (use-agent-keys.ts · ownsKey 'box': Tab
// always, the arrows only while it is empty), and with every other field.
func TestDevicesKeysLeaveATextField(t *testing.T) {
	src := newM17Fake(t)
	s, tt, cancel := runDevices(t, src)
	defer cancel()
	if err := tt.Click("Planner, needs you, in Release Room"); err != nil {
		t.Fatal(err)
	}
	tt.Frame()
	if err := tt.Click("Quick reply to Planner"); err != nil {
		t.Fatalf("no reply box: %v", err)
	}
	tt.Frame()
	tt.Type("ok")
	tt.Frame()
	tt.Key(0, ui.KeyDown)
	tt.Key(0, ui.KeyRight)
	tt.Frame()
	if s.dv.pick == nil || s.dv.pick.Agent != "rr-planner" {
		t.Fatalf("keys in the reply box walked the faces: %+v", s.dv.pick)
	}
}

// No canvas read yet (s.Workspace nil): a face's card still draws, without pages.
func TestDevicesCardWithNoCanvas(t *testing.T) {
	src := newM17Fake(t)
	s, tt, cancel := runDevices(t, src)
	defer cancel()
	s.Workspace = nil
	if err := tt.Click("Editor, done, in Docs Site"); err != nil {
		t.Fatal(err)
	}
	tt.Frame()
	if s.shell.crash != nil {
		t.Fatalf("the card crashed the window: %+v", s.shell.crash)
	}
	if _, ok := tt.Access("Editor's card"); !ok {
		t.Fatal("no card")
	}
}

// The console's canvas draws machines on a store that never drew the devices
// stop: its faces' maps are made where they are filled, and the ring is listed once.
func TestDevicesConsoleCanvasFreshStore(t *testing.T) {
	fx := loadFixture(t)
	st := &Store{}
	m := fx.Machines[1]
	k := InkOf("ink", false)
	tt := ui.NewTester(func(c *ui.Context) {
		st.dv.newPass()
		st.machineFrame(c, k, &m, 400, 260, 1, 1, true)
	}, 600, 400)
	for i := 0; i < 5; i++ {
		tt.Frame()
	}
	if n := len(st.dv.ring); n != 2 {
		t.Fatalf("ring of %d after 5 frames, want the machine's 2 agents", n)
	}
}

// A workspace's name on the screen goes into it. Before: no press.
func TestDevicesWorkspaceNameOpensIt(t *testing.T) {
	src := newM17Fake(t)
	s, tt, cancel := runDevices(t, src)
	defer cancel()
	if err := tt.Click("Open Docs Site"); err != nil {
		t.Fatalf("no name to press: %v", err)
	}
	tt.Frame()
	if s.stop != StopAgents || s.open != "demo-ws-1796031256500-1" {
		t.Fatalf("name press: stop %v open %q", s.stop, s.open)
	}
}

// Tab and the arrows walk the faces at the devices stop, across workspaces and
// machines, each popping its card; Esc closes it. Before: no key did anything.
func TestDevicesKeysWalkTheFaces(t *testing.T) {
	src := newM17Fake(t)
	crowdLocal(src, 20)
	s, tt, cancel := runDevices(t, src)
	defer cancel()
	ring := append([]dvSpot(nil), s.dv.ring...)
	if len(ring) < 3 {
		t.Fatalf("ring: %+v", ring)
	}
	tt.Key(0, ui.KeyTab)
	tt.Frame()
	if p := s.dvPicked(); p == nil || p.key() != ring[0].key() {
		t.Fatalf("Tab from nowhere: %+v, want %s", p, ring[0].key())
	}
	tt.Key(0, ui.KeyRight)
	tt.Frame()
	if p := s.dvPicked(); p == nil || p.key() != ring[1].key() {
		t.Fatalf("→: %+v, want %s", p, ring[1].key())
	}
	tt.Key(ui.Shift, ui.KeyTab)
	tt.Frame()
	if p := s.dvPicked(); p == nil || p.key() != ring[0].key() {
		t.Fatalf("⇧Tab: %+v", p)
	}
	// ← from the first goes round to the last: another machine's agent, its card read from it.
	tt.Key(0, ui.KeyLeft)
	tt.Frame()
	if p := s.dvPicked(); p == nil || p.key() != ring[len(ring)-1].key() || s.m17.remote == nil {
		t.Fatalf("← round: %+v remote %+v", p, s.m17.remote)
	}
	tt.Key(0, ui.KeyEscape)
	tt.Frame()
	if s.dvPicked() != nil {
		t.Fatalf("Esc left a card up")
	}
	// ↓ from the first face goes to a face on a lower row of the same screen.
	tt.Key(0, ui.KeyTab)
	tt.Frame()
	from := s.dv.face[s.dvPicked().key()]
	tt.Key(0, ui.KeyDown)
	tt.Frame()
	p := s.dvPicked()
	if p == nil || !p.Local {
		t.Fatalf("↓: %+v", p)
	}
	if to := s.dv.face[p.key()]; to.Y <= from.Y+dvRowSlack {
		t.Fatalf("↓ did not go down a row: %.0f → %.0f", from.Y, to.Y)
	}
}
