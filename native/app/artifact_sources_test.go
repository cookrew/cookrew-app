package app

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/api"
	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// THE THREE KINDS OF MACHINE A WINDOW SHOWS (owner 12-25: every UI and UX test covers a sandbox,
// this machine's own agents and another machine's agents; the three had drifted apart).
//
// One view code draws all three, but each is a differently wired store, and the wiring is where
// they drifted apart: a store nested in the window is drawn in a box of the window's, reads a
// machine over the network, has no prefs file and no window of its own to take full screen, and
// Esc and ⌘W reach the window's store before it. onEverySource runs one check on each of the
// three, so a check of an artifact's UI written with it covers them by construction:
//
//   - own agents: this Mac's own, the window's store;
//   - another machine: a machine of the account entered in the window (p6_machine_guest.go · openGuest);
//   - a sandbox: a room's sandbox where the person is a member (p6_room_app.go · p6RoomAppOpen).

const (
	sourceOwn     = "own agents"
	sourceRemote  = "another machine"
	sourceSandbox = "a sandbox"
)

var sourceKinds = []string{sourceOwn, sourceRemote, sourceSandbox}

// remoteLike is the fixture's source as a machine reached from another reads it (source.Remote):
// its artifacts are fetched from it, not read off this disk (source.Artifacts).
type remoteLike struct{ *accountSource }

var errNotHere = errors.New("not here")

func (remoteLike) ArtifactView(context.Context, string) (*api.Answer, error) { return nil, errNotHere }
func (remoteLike) FilesRoots(context.Context) (*api.Answer, error)           { return nil, errNotHere }
func (remoteLike) FilesList(context.Context, string, string) (*api.Answer, error) {
	return nil, errNotHere
}
func (remoteLike) FilesRaw(context.Context, string, string) (*api.Answer, error) {
	return nil, errNotHere
}

// sourceWorld is the shipped Agents page of one kind of machine, in a window w by h.
type sourceWorld struct {
	kind   string
	win    *Store // the window's store
	s      *Store // the store the page reads: the window's own, or the one nested in it
	tt     *ui.Tester
	settle func()
	asked  []bool // what the window was asked of its own full screen, in order
	w, h   int
}

// scope is the name the nested store's panes are kept under in the window's prefs, "" for the window's own.
func (sw *sourceWorld) scope() string { return sw.s.pane.scope }

// inside is whether the window still shows the machine the world was made for.
func (sw *sourceWorld) inside() bool {
	switch sw.kind {
	case sourceRemote:
		return sw.win.p6.guest != nil
	case sourceSandbox:
		return sw.win.p7MemberPlace() != nil && sw.win.p6.roomApp != nil
	}
	return true
}

func newSourceWorld(t *testing.T, kind string, w int) *sourceWorld {
	t.Helper()
	win, tt, settle := chatFullWorld(t, w)
	sw := &sourceWorld{kind: kind, win: win, s: win, tt: tt, settle: settle, w: w, h: 760}
	win.WinFull = &WindowFull{Set: func(on bool) { sw.asked = append(sw.asked, on) }}
	if kind == sourceOwn {
		return sw
	}
	// The machine entered: the same fixture, read as a far machine is, in a store nested in the window.
	fx := loadFixture(t)
	src := remoteLike{&accountSource{fx: fx}}
	st := &Store{Machines: fx.Machines, Skin: "ink", stop: StopAgents, src: src, ctx: win.ctx, update: win.update, dockHost: win}
	st.shell.chatTour = "done"
	st.p6.guestIn = true
	for _, a := range fx.Activity {
		st.putActivity(a)
	}
	raw, err := src.Workspace(win.ctx)
	if err != nil {
		t.Fatal(err)
	}
	st.applyWorkspace(raw)
	switch kind {
	case sourceRemote:
		st.pane.scope = "studio"
		st.PathRelayed, st.PathMachines, st.PathDesktop = true, true, "Studio"
		win.p6.guest = &p6Guest{id: "studio", name: "Studio", state: "open", st: st}
	case sourceSandbox:
		st.pane.scope = "sbx-1"
		st.PathRelayed, st.PathMachines, st.PathDesktop = true, true, "@anvztor’s sandbox"
		st.member = &roomMember{owner: "anvztor", say: func(string, func(string)) {}}
		win.p6.roomApp = &p6RoomApp{deviceID: "sbx-1", state: "open", st: st}
		win.p7MemberPlaceOpen(source.RoomRow{DeviceID: "sbx-1", Owner: "anvztor", Workspace: "Release Room"})
	default:
		t.Fatalf("no such kind of machine: %q", kind)
	}
	sw.s = st
	settle()
	if !sw.inside() || !st.agentsChatOn() {
		t.Fatalf("%s: the machine's Agents page does not stand (inside %v)", kind, sw.inside())
	}
	return sw
}

// onEverySource runs check on each of the three kinds of machine, in a window w wide.
func onEverySource(t *testing.T, w int, check func(t *testing.T, sw *sourceWorld)) {
	t.Helper()
	for _, kind := range sourceKinds {
		t.Run(kind, func(t *testing.T) { check(t, newSourceWorld(t, kind, w)) })
	}
}

// keysOf is where each of labels stands, the last one of that name on the screen (a nested
// store is drawn after the window's own page, which is still under it).
func keysOf(t *testing.T, tt *ui.Tester, labels ...string) map[string]ui.Rect {
	t.Helper()
	out := map[string]ui.Rect{}
	for _, n := range tt.AccessAll() {
		for _, label := range labels {
			if n.Name == label {
				out[label] = n.Bounds
			}
		}
	}
	for _, label := range labels {
		if _, ok := out[label]; !ok {
			t.Fatalf("no %q: %q", label, tt.Texts())
		}
	}
	return out
}

// cardParts is every named part drawn from the last first to the last last, in the order they
// are drawn, each with where it stands: an artifact's card from its pin to its pager's end.
func cardParts(t *testing.T, tt *ui.Tester, first, last string) []string {
	t.Helper()
	all := tt.AccessAll()
	from, to := -1, -1
	for i, n := range all {
		switch n.Name {
		case first:
			from = i
		case last:
			to = i
		}
	}
	if from < 0 || to < from {
		t.Fatalf("no card from %q to %q: %q", first, last, tt.Texts())
	}
	var out []string
	for _, n := range all[from : to+1] {
		if n.Name != "" {
			out = append(out, fmt.Sprintf("%s %v", n.Name, n.Bounds))
		}
	}
	return out
}

// The card is one card whichever machine it is read from: opened from the Shelf it stands beside
// the conversation with the same parts in the same places and no others, the box still the
// conversation's.
func TestAnArtifactsCardIsTheSameOnEverySource(t *testing.T) {
	labels := []string{"Pin release-checklist", "Back to agents", "Full screen", "Remove release-checklist", "Note: release-checklist"}
	var own map[string]ui.Rect
	var ownParts []string
	onEverySource(t, 1440, func(t *testing.T, sw *sourceWorld) {
		s, tt := sw.s, sw.tt
		row := keysOf(t, tt, "Open artifact: release-checklist")["Open artifact: release-checklist"]
		tt.ClickAt(row.X+row.W/2, row.Y+row.H/2)
		sw.settle()
		shelfShot(tt, "source-card-"+fileWord(sw.kind)+".png")
		if s.item != "rr-note" || !s.itemBeside() || !s.oneBarOn() {
			t.Fatalf("item %q, beside %v, box %v: want the note's card beside the conversation, the box kept", s.item, s.itemBeside(), s.oneBarOn())
		}
		if sw.kind != sourceOwn && sw.win.item != "" {
			t.Fatalf("the press opened %q on this Mac, behind the machine shown", sw.win.item)
		}
		got, parts := keysOf(t, tt, labels...), cardParts(t, tt, "Pin release-checklist", "Next")
		t.Logf("the card's parts: %q", parts)
		if own == nil {
			own, ownParts = got, parts
			if len(parts) < len(labels) {
				t.Fatalf("the card's parts were not read: %q", parts)
			}
			return
		}
		// A machine entered stands under the window's title line as this Mac's page does: every
		// part of the card is where it is on this Mac.
		for _, label := range labels {
			if got[label] != own[label] {
				t.Errorf("%q stands at %v, on this Mac's own agents at %v", label, got[label], own[label])
			}
		}
		// And it has no part this Mac's has not (a far note's card had keys of its own).
		if !slices.Equal(parts, ownParts) {
			t.Errorf("the card's parts are\n%q\non this Mac's own agents\n%q", parts, ownParts)
		}
	})
}

// Full screen is the whole window's on every source: the artifact alone from the window's corner
// to its corner, the window taken into its own full screen once, Esc back to the card with the
// machine still shown, and the window given back.
func TestFullScreenIsTheWholeWindowsOnEverySource(t *testing.T) {
	onEverySource(t, 1440, func(t *testing.T, sw *sourceWorld) {
		s, tt := sw.s, sw.tt
		s.openItem("rr-note")
		sw.settle()
		full := keysOf(t, tt, "Full screen")["Full screen"]
		tt.ClickAt(full.X+full.W/2, full.Y+full.H/2)
		sw.settle()
		shelfShot(tt, "source-full-"+fileWord(sw.kind)+".png")
		if !s.browser.full {
			t.Fatal("⛶ did not put the artifact in full screen")
		}
		page := keysOf(t, tt, "Note: release-checklist")["Note: release-checklist"]
		if want := (ui.Rect{W: float32(sw.w), H: float32(sw.h)}); page != want {
			t.Fatalf("the artifact in full screen stands at %v, want the whole window %v", page, want)
		}
		if _, ok := tt.Find("Remove release-checklist"); ok { // the head's own key: the Shelf names a pin too
			t.Error("the card's head is still reachable under full screen")
		}
		if len(sw.asked) != 1 || !sw.asked[0] {
			t.Fatalf("the window was asked %v of its full screen, want once into it", sw.asked)
		}
		sw.win.WindowFullChanged(true)

		tt.Key(0, ui.KeyEscape)
		sw.settle()
		if s.browser.full || s.item != "rr-note" {
			t.Fatalf("Esc: full screen %v, card %q, want the card back", s.browser.full, s.item)
		}
		if !sw.inside() {
			t.Fatal("Esc left the machine with the artifact's full screen")
		}
		if len(sw.asked) != 2 || sw.asked[1] {
			t.Fatalf("leaving did not give the window back: %v", sw.asked)
		}
		sw.win.WindowFullChanged(false)

		// The window's own full screen left (its green button) leaves the artifact's.
		tt.ClickAt(full.X+full.W/2, full.Y+full.H/2)
		sw.settle()
		sw.win.WindowFullChanged(true)
		sw.win.WindowFullChanged(false)
		sw.settle()
		if s.browser.full {
			t.Error("leaving the window's full screen left the artifact in full screen")
		}
	})
}

// The pinned artifact docks beside the conversation on every source; » hides it and the key at
// the edge brings it back, kept by the window (a machine entered has no prefs file of its own)
// under that machine's name, so one machine's choice is never another's.
func TestThePinnedCardDocksOnEverySource(t *testing.T) {
	onEverySource(t, 1440, func(t *testing.T, sw *sourceWorld) {
		s, tt := sw.s, sw.tt
		pinCard(t, s, "rr-browser")
		sw.settle()
		shelfShot(tt, "source-docked-"+fileWord(sw.kind)+".png")
		if s.item != "" || s.pane.shown != "rr-browser" {
			t.Fatalf("item %q, shown %q: want the pinned page docked", s.item, s.pane.shown)
		}
		hide := keysOf(t, tt, "Hide Release notes")["Hide Release notes"]
		tt.ClickAt(hide.X+hide.W/2, hide.Y+hide.H/2)
		sw.settle()
		ws := s.paneWorkspace()
		key := ws
		if sw.scope() != "" {
			key = sw.scope() + "/" + ws
		}
		if s.pane.shown != "" || !sw.win.pane.prefs[key].Folded {
			t.Fatalf("» left %q standing; the window keeps %+v under %q", s.pane.shown, sw.win.pane.prefs, key)
		}
		if sw.kind != sourceOwn && sw.win.pane.prefs[ws].Folded {
			t.Fatal("hiding a card of the machine shown hid this Mac's own")
		}
		show := keysOf(t, tt, "Show Release notes")["Show Release notes"]
		tt.ClickAt(show.X+show.W/2, show.Y+show.H/2)
		sw.settle()
		if s.pane.shown != "rr-browser" || sw.win.pane.prefs[key].Folded {
			t.Fatalf("the edge's key left %q standing", s.pane.shown)
		}
	})
}

// With no room for both, the card takes the conversation's column on every source, with no box
// under it (L267), and closing it shows the conversation again.
func TestANarrowWindowGivesTheCardTheColumnOnEverySource(t *testing.T) {
	onEverySource(t, 1000, func(t *testing.T, sw *sourceWorld) {
		s, tt := sw.s, sw.tt
		s.openItem("rr-note")
		sw.settle()
		shelfShot(tt, "source-narrow-"+fileWord(sw.kind)+".png")
		if !s.itemAlone() || s.oneBarOn() {
			t.Fatalf("alone %v, box %v: want the card in the conversation's place, no box", s.itemAlone(), s.oneBarOn())
		}
		back := keysOf(t, tt, "Back to agents")["Back to agents"]
		tt.ClickAt(back.X+back.W/2, back.Y+back.H/2)
		sw.settle()
		if s.item != "" || !s.agentsChatOn() || !s.oneBarOn() {
			t.Fatalf("‹: item %q, chat %v, box %v", s.item, s.agentsChatOn(), s.oneBarOn())
		}
	})
}

// A phone's card is the same sheet on every source: over the agent in full, with its grabber
// and the same keys in the same places under the window's bar, no box under it, and the agent
// again as it closes. The bar itself is the window's and not the same yet: with something in
// full on this phone it holds the round back key and stands 51 high, over a machine entered it
// is the path, 49 high (p6_header_phone.go), so the sheet is measured from its own grabber.
func TestAPhonesSheetIsTheSameOnEverySource(t *testing.T) {
	asShipped(t)
	labels := []string{"Pull down to close", "Pin release-checklist", "Full screen", "Remove release-checklist", "Note: release-checklist"}
	var own map[string]ui.Rect
	onEverySource(t, 390, func(t *testing.T, sw *sourceWorld) {
		s, tt := sw.s, sw.tt
		setFaceLook(mobileInk(InkOf("ink", false), 390))
		a, _ := chatTwoAgents(t, s)
		s.openFull(a.ID)
		sw.settle()
		s.openItem("rr-note")
		sw.settle()
		shelfShot(tt, "source-phone-"+fileWord(sw.kind)+".png")
		if s.full != a.ID || !s.itemAlone() || s.oneBarOn() {
			t.Fatalf("agent %q, alone %v, box %v: want the sheet over the agent, no box", s.full, s.itemAlone(), s.oneBarOn())
		}
		if sw.kind != sourceOwn && sw.win.item != "" {
			t.Fatalf("the sheet opened %q on this phone's own page, behind the machine shown", sw.win.item)
		}
		got := keysOf(t, tt, labels...)
		top := got[labels[0]].Y
		for label, r := range got {
			r.Y -= top
			got[label] = r
		}
		// The sheet's body ends at the window's foot: it is as much taller as the bar is shorter.
		body := got[labels[4]]
		body.H += top
		got[labels[4]] = body
		if own == nil {
			own = got
		}
		for _, label := range labels {
			if got[label] != own[label] {
				t.Errorf("%q stands at %v from the grabber, on this phone's own agents at %v", label, got[label], own[label])
			}
		}
		back := keysOf(t, tt, "Back to "+a.Name)["Back to "+a.Name]
		tt.ClickAt(back.X+back.W/2, back.Y+back.H/2)
		sw.settle()
		if s.full != a.ID || s.item != "" || !sw.inside() {
			t.Fatalf("‹: agent %q, item %q, inside %v", s.full, s.item, sw.inside())
		}
	})
}

// ⌘W walks the same order on every source: the card the person opened, then the agent's page;
// after that this Mac has nothing to close, another machine is left, and a room stays.
func TestCmdWWalksTheSameOnEverySource(t *testing.T) {
	onEverySource(t, 1440, func(t *testing.T, sw *sourceWorld) {
		s := sw.s
		a, _ := chatTwoAgents(t, s)
		s.openFull(a.ID)
		s.openItem("rr-note")
		sw.settle()
		if !sw.win.CmdW() || s.item != "" || s.full != a.ID || !sw.inside() {
			t.Fatalf("first ⌘W: item %q, agent %q, inside %v: want the card closed alone", s.item, s.full, sw.inside())
		}
		if !sw.win.CmdW() || s.full != "" || !sw.inside() {
			t.Fatalf("second ⌘W: agent %q, inside %v: want the agent's page closed", s.full, sw.inside())
		}
		closed := sw.win.CmdW()
		switch sw.kind {
		case sourceOwn:
			if closed {
				t.Fatal("⌘W closed something with nothing open")
			}
		case sourceRemote:
			if !closed || sw.inside() {
				t.Fatal("⌘W did not leave the machine once nothing was open in it")
			}
		case sourceSandbox:
			if closed || !sw.inside() {
				t.Fatal("⌘W left the room: its ‹ and Esc do that")
			}
		}
	})
}

// fileWord is a kind's name as a file's.
func fileWord(kind string) string { return strings.ReplaceAll(kind, " ", "-") }
