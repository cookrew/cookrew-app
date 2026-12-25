package app

import (
	"context"
	"errors"
	"fmt"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/api"
	"github.com/cookrew/cookrew-app/native/core/console"
	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// THE FIVE WAYS IN (owner 12-25: every UI and UX test covers a sandbox, this machine's own
// agents and another machine's agents; the three had drifted apart. And then: check the phone
// and the console too).
//
// One view code draws all of them, but each is a differently wired store, and the wiring is
// where they drift apart. Three stand in a desk's window: a store nested in the window is drawn
// in a box of the window's, reads a machine over the network, has no prefs file and no window
// of its own to take full screen, and Esc and ⌘W reach the window's store before it. The
// others are a console's: the store ConsoleApp makes is the whole page's, reads the machine
// over the network, and has no prefs file; a browser's page has no web view and takes the
// browser's own full screen, the phone app has its web view and is the whole screen already.
// A sandbox is reached from each of them: in a desk's window, and as a member's room in a
// console's page and in the phone app, which is one more store of the console's. So the five
// ways in are seven stores, and onEverySource runs one check on each: a check of an
// artifact's UI written with it covers them by construction:
//
//   - own agents: this Mac's own, the window's store;
//   - another machine: a machine of the account entered in the window (p6_machine_guest.go · openGuest);
//   - a sandbox: a room's sandbox where the person is a member (p6_room_app.go · p6RoomAppOpen);
//   - the console: a machine in a browser's page (console_app.go · machineStore);
//   - a phone: a machine in the phone app, the same store with the phone's web view;
//   - a room in the console, a room on a phone: a sandbox where the person is a member, in a
//     browser's page and in the phone app (console_room.go · roomStore).

const (
	sourceOwn         = "own agents"
	sourceRemote      = "another machine"
	sourceSandbox     = "a sandbox"
	sourceConsole     = "the console"
	sourcePhone       = "a phone"
	sourceConsoleRoom = "a room in the console"
	sourcePhoneRoom   = "a room on a phone"
)

var sourceKinds = []string{sourceOwn, sourceRemote, sourceSandbox, sourceConsole, sourcePhone, sourceConsoleRoom, sourcePhoneRoom}

// consoleKinds are the ways in a console wires: its page is the store's own.
var consoleKinds = []string{sourceConsole, sourcePhone, sourceConsoleRoom, sourcePhoneRoom}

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

// sourceWorld is the shipped Agents page of one way in, in a window w by h.
type sourceWorld struct {
	kind   string
	win    *Store // the window's store; a console's machine store is the page's own
	s      *Store // the store the page reads: the window's own, or the one nested in it
	tt     *ui.Tester
	settle func()
	asked  []bool // what the window (a browser's page) was asked of its own full screen, in order
	w, h   int
	page   *ConsoleApp // the console whose page this is, nil in a desk's window
}

// windowed is whether this way in has a full screen of its own for an artifact's to take: a
// desk's window, a browser's page. The phone app is the whole screen already.
func (sw *sourceWorld) windowed() bool { return !sw.onPhone() }

// onPhone is whether this is the phone app: its web view, a finger for a pointer.
func (sw *sourceWorld) onPhone() bool { return sw.kind == sourcePhone || sw.kind == sourcePhoneRoom }

// member is whether the person is a member of a room here, in its owner's sandbox.
func (sw *sourceWorld) member() bool { return sw.s.member != nil }

// nested is whether the machine shown is entered in a desk's window, under this Mac's own page.
func (sw *sourceWorld) nested() bool { return sw.win != sw.s }

// pageFull stands for a browser page's own full screen (console_fullscreen_js.go): taken and
// left as asked, and it says what it was asked.
type pageFull struct {
	on    bool
	asked *[]bool
}

func (p *pageFull) Offered() bool { return true }
func (p *pageFull) On() bool      { return p.on }
func (p *pageFull) Toggle()       { p.on = !p.on; *p.asked = append(*p.asked, p.on) }

// consoleWorld is the fixture's machine as a console shows it: the store ConsoleApp wires for a
// machine entered (console_app.go · machineStore) or for a room the person is a member of
// (console_room.go · roomStore), read as a far machine is. A browser's page has its own full
// screen and no web view; the phone app has its web view, asked for by hand, and a finger for
// a pointer.
func consoleWorld(t *testing.T, kind string, w int) *sourceWorld {
	t.Helper()
	return consoleWorldOf(t, kind, w, "studio", &console.MemKV{})
}

// consoleWorldOf is consoleWorld for machine id (a room's sandbox), on a page or a phone that
// keeps things in kept.
func consoleWorldOf(t *testing.T, kind string, w int, id string, kept *console.MemKV) *sourceWorld {
	t.Helper()
	dockMergedOn = true
	t.Cleanup(func() { dockMergedOn = false })
	fx := loadFixture(t)
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	updates := make(chan func(), 256)
	update := func(fn func()) { updates <- fn }
	sw := &sourceWorld{kind: kind, w: w, h: 760}
	room := kind == sourceConsoleRoom || kind == sourcePhoneRoom
	a := NewConsoleApp(console.New(console.Platform{
		Config: console.Config{APIOrigin: "http://127.0.0.1:9", AuthOrigin: "http://127.0.0.1:9"},
		Kept:   kept, Pending: &console.MemKV{}, Devices: &console.MemDevices{},
		Navigate: func(string) {}, Router: console.NewMemRouter(console.DevicesRoute),
	}))
	a.ctx, a.update = ctx, update
	prefs := ui.Preferences{TextScale: 1}
	if sw.onPhone() {
		a.Native = &phoneNative{fakeNative: fakeNative{ready: true}}
		prefs.AnyPointer = ui.PointerCoarse
	} else {
		a.Fullscreen = &pageFull{asked: &sw.asked}
	}
	var st *Store
	if room {
		r := &consoleRoom{room: p4RoomView{ID: "room-1", DeviceID: id, Account: "anvztor", Workspace: "Release Room"}, state: "open"}
		st = a.roomStore(r, api.NewConsole(func() string { return "" }))
		r.st, a.room = st, r
	} else {
		st = a.machineStore(id)
		st.PathDesktop = "Studio"
	}
	st.Machines, st.Skin, st.stop = fx.Machines, "ink", StopAgents
	st.src, st.ctx, st.update = remoteLike{&accountSource{fx: fx}}, ctx, update
	st.shell.chatTour = "done"
	for _, act := range fx.Activity {
		st.putActivity(act)
	}
	raw, err := st.src.Workspace(ctx)
	if err != nil {
		t.Fatal(err)
	}
	st.applyWorkspace(raw)
	tt := ui.NewTester(st.View, w, 760)
	tt.SetPreferences(prefs)
	sw.win, sw.s, sw.tt, sw.page = st, st, tt, a
	sw.settle = func() {
		for i := 0; i < 20; i++ {
			for len(updates) > 0 {
				(<-updates)()
			}
			tt.Frame()
			time.Sleep(5 * time.Millisecond)
		}
		tt.Advance(time.Second)
	}
	sw.settle()
	if !st.agentsChatOn() {
		t.Fatalf("%s: the machine's Agents page does not stand", kind)
	}
	return sw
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
	case sourceConsoleRoom, sourcePhoneRoom:
		// The page leaves a room whose store went up to the devices (console_room.go · roomView).
		return sw.page.room != nil && sw.page.room.st == sw.s && sw.s.stop != StopDevices
	}
	return true
}

func newSourceWorld(t *testing.T, kind string, w int) *sourceWorld {
	t.Helper()
	if slices.Contains(consoleKinds, kind) {
		return consoleWorld(t, kind, w)
	}
	win, tt, settle := chatFullWorld(t, w)
	sw := &sourceWorld{kind: kind, win: win, s: win, tt: tt, settle: settle, w: w, h: 760}
	win.WinFull = &WindowFull{Set: func(on bool) { sw.asked = append(sw.asked, on) }}
	if kind == sourceOwn {
		return sw
	}
	// The machine entered: the same fixture, read as a far machine is, in a store nested in the
	// window and stood there as the window stands one (Host.Stand): what it is wired with is
	// what ships, and a hook added for one kind is here for all three or the session table fails.
	fx := loadFixture(t)
	src := remoteLike{&accountSource{fx: fx}}
	door := Door{Inside: win, Stop: StopAgents}
	switch kind {
	case sourceRemote:
		door.Kind, door.MachineID, door.Name = DoorMachine, "studio", "Studio"
	case sourceSandbox:
		door.Kind, door.Scope, door.Name = DoorRoom, "sbx-1", "@anvztor’s sandbox"
		door.Member = &roomMember{owner: "anvztor", say: func(string, func(string)) {}}
	default:
		t.Fatalf("no such kind of machine: %q", kind)
	}
	st := win.hostOf().Stand(door)
	st.Machines, st.Skin, st.src, st.ctx, st.update = fx.Machines, "ink", src, win.ctx, win.update
	st.shell.chatTour = "done"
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
		win.p6.guest = &p6Guest{id: "studio", name: "Studio", state: "open", st: st}
	case sourceSandbox:
		win.p6.roomApp = &p6RoomApp{deviceID: "sbx-1", state: "open", st: st}
		win.p7MemberPlaceOpen(source.RoomRow{DeviceID: "sbx-1", Owner: "anvztor", Workspace: "Release Room"})
	}
	sw.s = st
	settle()
	if !sw.inside() || !st.agentsChatOn() {
		t.Fatalf("%s: the machine's Agents page does not stand (inside %v)", kind, sw.inside())
	}
	return sw
}

// onEverySource runs check on each store of the five ways in, in a window w wide.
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
		if sw.nested() && sw.win.item != "" {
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
// machine still shown, and the window given back. A browser's page is taken into the browser's
// full screen the same way, at the press; the phone app, the whole screen already, is asked nothing.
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
		into, back := []bool{true}, []bool{true, false}
		if !sw.windowed() {
			into, back = nil, nil
		}
		if !slices.Equal(sw.asked, into) {
			t.Fatalf("the window was asked %v of its full screen, want %v", sw.asked, into)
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
		if !slices.Equal(sw.asked, back) {
			t.Fatalf("leaving did not give the window back: asked %v, want %v", sw.asked, back)
		}
		sw.win.WindowFullChanged(false)

		// The window's own full screen left (its green button, Esc in a browser's) leaves the artifact's.
		tt.ClickAt(full.X+full.W/2, full.Y+full.H/2)
		sw.settle()
		sw.win.WindowFullChanged(true)
		sw.win.WindowFullChanged(false)
		sw.settle()
		if s.browser.full == sw.windowed() {
			t.Errorf("after the window left its own full screen the artifact's is %v", s.browser.full)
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
		if sw.nested() && sw.win.pane.prefs[ws].Folded {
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

// A browser gives a page its own full screen only inside the person's press: ⛶ asks for it
// then, before the next frame is drawn, and the frame after does not ask again. A machine
// entered in a desk's window asks the window the same way.
func TestFullScreenIsAskedAtThePress(t *testing.T) {
	for _, kind := range []string{sourceConsole, sourceConsoleRoom, sourceRemote} {
		t.Run(kind, func(t *testing.T) {
			sw := newSourceWorld(t, kind, 1440)
			s := sw.s
			s.openItem("rr-note")
			sw.settle()
			card := s.itemCard("rr-note")
			if card == nil {
				t.Fatal("the fixture has no rr-note")
			}
			s.fullKeyFor(*card).do()
			if !slices.Equal(sw.asked, []bool{true}) {
				t.Fatalf("at the press the window was asked %v, want into its full screen", sw.asked)
			}
			sw.settle()
			if !s.browser.full || !slices.Equal(sw.asked, []bool{true}) {
				t.Fatalf("after the frames: full screen %v, asked %v, want once", s.browser.full, sw.asked)
			}
		})
	}
}

// A console keeps the pane as a desk's window does: a pinned card hidden stays hidden on the
// page's next load and on the next return to the machine, the phone app's too, a member's room
// as a machine, and one machine's choice is never another's.
func TestAConsoleKeepsThePaneHidden(t *testing.T) {
	for _, kind := range consoleKinds {
		t.Run(kind, func(t *testing.T) {
			kept := &console.MemKV{}
			sw := consoleWorldOf(t, kind, 1440, "studio", kept)
			pinCard(t, sw.s, "rr-browser")
			sw.settle()
			hide := keysOf(t, sw.tt, "Hide Release notes")["Hide Release notes"]
			sw.tt.ClickAt(hide.X+hide.W/2, hide.Y+hide.H/2)
			sw.settle()
			if sw.s.pane.shown != "" {
				t.Fatalf("» left %q standing", sw.s.pane.shown)
			}

			again := consoleWorldOf(t, kind, 1440, "studio", kept)
			pinCard(t, again.s, "rr-browser")
			again.settle()
			if again.s.pane.shown != "" {
				t.Fatalf("the page loaded again shows %q: the hidden pane was not kept", again.s.pane.shown)
			}
			keysOf(t, again.tt, "Show Release notes")

			other := consoleWorldOf(t, kind, 1440, "garage", kept)
			pinCard(t, other.s, "rr-browser")
			other.settle()
			if other.s.pane.shown != "rr-browser" {
				t.Fatalf("another machine shows %q: one machine's hidden pane hid its", other.s.pane.shown)
			}
		})
	}
}

// A desk's window keeps the panes in its prefs file, its own and those of a machine entered in
// it under that machine's name: the next start reads them back, each for its own.
func TestADesksWindowKeepsThePanesInItsPrefsFile(t *testing.T) {
	file := filepath.Join(t.TempDir(), "shell-prefs.json")
	win := &Store{}
	win.KeepShellPrefsAt(file)
	win.setPanePref("w1", panePref{Folded: true})
	guest := &Store{dockHost: win}
	guest.pane.scope = "studio"
	guest.setPanePref("w1", panePref{Width: 480})

	next := &Store{}
	next.KeepShellPrefsAt(file)
	if got := next.panePrefOf("w1"); !got.Folded || got.Width != 0 {
		t.Fatalf("the next start holds %+v of this Mac's w1, want it hidden", got)
	}
	again := &Store{dockHost: next}
	again.pane.scope = "studio"
	if got := again.panePrefOf("w1"); got.Folded || got.Width != 480 {
		t.Fatalf("the next start holds %+v of the machine's w1, want its width 480", got)
	}
}

// A machine's own page in a browser, which is no console, keeps its panes the same way, in the
// page's own storage: what one load hid is hidden on the next.
func TestAMachinesOwnPageKeepsItsPanes(t *testing.T) {
	kept := &console.MemKV{}
	first := &Store{}
	first.KeepPanesIn(kept, "")
	first.setPanePref("w1", panePref{Folded: true, Width: 512})
	next := &Store{}
	next.KeepPanesIn(kept, "")
	if got := next.panePrefOf("w1"); !got.Folded || got.Width != 512 {
		t.Fatalf("the next load holds %+v of w1, want it hidden at 512", got)
	}
	other := &Store{}
	other.KeepPanesIn(kept, "garage")
	if got := other.panePrefOf("w1"); !got.empty() {
		t.Fatalf("a console's machine holds %+v of the page's own w1", got)
	}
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
		if sw.nested() && sw.win.item != "" {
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
		case sourceConsole, sourcePhone:
			if closed {
				t.Fatal("⌘W closed something of the page with nothing open")
			}
		case sourceConsoleRoom, sourcePhoneRoom:
			if closed || !sw.inside() {
				t.Fatal("⌘W left the room: its ‹ does that")
			}
		}
	})
}

// fileWord is a kind's name as a file's.
func fileWord(kind string) string { return strings.ReplaceAll(kind, " ", "-") }
