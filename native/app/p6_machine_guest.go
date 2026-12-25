package app

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"time"

	"github.com/cookrew/cookrew-app/native/core/api"
	"github.com/cookrew/cookrew-app/native/core/console"
	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// ANOTHER MACHINE, INSIDE THIS WINDOW (zoom/MachineGuestView.tsx,
// zoom/machine-guest.css, guest/GuestMachine.tsx). The renderer enters it in
// place: that machine's whole app, as the console draws it, in a <webview> at
// cookrew-machine://<id>/, whose calls main carries down the account's relay
// with the session added there (main/machine-guest.ts). This window has no
// webview: it draws the guest itself — a Store of its own on a Remote source,
// as the console draws a machine — and asks main's same door for the same calls
// over the owner link (core/source/guest.go). What GuestMachine adds around the
// app is here too: no title line of its own (the window's names where it
// stands), its outermost stop the way out, and a missing or refused key, or a
// sign-in gone, said as the window leaves it (machine-guest-words.ts). The
// console goes to that machine's own address instead (Store.OpenMachine).

// p6Guest is one visit (remote-machine-store.ts · RemotePlace): the machine and its app.
type p6Guest struct {
	id, name string
	state    string // opening | open | failed
	visit    int
	st       *Store // the machine's app, once open
	stop     context.CancelFunc
	chatJump *m17RemoteAgent // pending destination from the HITL workspace confirmation
	// screenJump: the screen to open once its app stands (machine_screen.go), "" for none.
	screenJump string
	// backTo: this window's card that was the way in, opened again on the way out (its Hand back is there).
	backTo string
	auto   bool // entered by the launch's return (desk_last_place.go): leaves without a word
}

// guestDoor is a source that reaches main's guest door (the desktop's, over the owner link).
type guestDoor interface {
	GuestBoot(ctx context.Context, machineID string) (string, error)
	GuestDoor() http.RoundTripper
}

// errNoGuestPage is why the page did not load: this source has no door to the guest.
var errNoGuestPage = errors.New("no guest door on this source")

// enterMachine goes into another machine of the account (machine-opener.ts ·
// openMachine): the console's router where there is one, else the guest here.
func (s *Store) enterMachine(id string) {
	if s.OpenMachine != nil {
		s.OpenMachine(id)
		return
	}
	name := id
	for i := range s.Machines {
		if s.Machines[i].ID == id {
			name = s.Machines[i].nameOf()
		}
	}
	s.leaveGuest()
	s.p6.visits++
	g := &p6Guest{id: id, name: name, state: "opening", visit: s.p6.visits}
	s.p6.guest, s.p6.left = g, ""
	// The title line names where the guest is (HeaderRoute · remoteRoute): the machine, then what it reports.
	s.p7Inside = &p7RemoteRoute{device: name}
	s.p7GuestCommand = func(kind string) { s.guestCommand(g, kind) }
	door, ok := s.src.(guestDoor)
	s.bootGuest(g, door, ok, time.Now().Add(guestKeyWait))
}

// guestKeyWait is how long a press waits for this Mac to fetch a machine's key
// (a sandbox just Ready has none until main's next key round, a few seconds);
// guestKeyEvery is how often it asks again meanwhile. Tests shorten them.
var (
	guestKeyWait  = 30 * time.Second
	guestKeyEvery = 1500 * time.Millisecond
)

// bootGuest asks main's door for the machine's key; none yet (main asked for a
// round when it said so) is asked again until until, the visit still "opening".
func (s *Store) bootGuest(g *p6Guest, door guestDoor, ok bool, until time.Time) {
	later(s, 10*time.Second, func(ctx context.Context) (string, error) {
		if !ok {
			return "", errNoGuestPage
		}
		return door.GuestBoot(ctx, g.id)
	}, func(key string, err error) {
		if s.p6.guest != g {
			return
		}
		switch {
		case err != nil:
			g.state = "failed" // the page that did not load (did-fail-load)
		case key == "" && time.Now().Before(until):
			time.AfterFunc(guestKeyEvery, func() {
				s.update(func() {
					if s.p6.guest == g {
						s.bootGuest(g, door, ok, until)
					}
				})
			})
		case key == "":
			s.guestLeft(g, "no-key") // GuestMachine · tell('no-key')
		default:
			s.openGuest(g, door, key)
		}
	})
}

// openGuest stands the machine's app up: an api.Client on the guest's door with
// the machine's key, a Remote source on it, and a Store with no title line.
func (s *Store) openGuest(g *p6Guest, door guestDoor, key string) {
	st := &Store{dockHost: s}
	st.pane.scope = g.id              // its panes are kept in this window's prefs, under the machine (artifact_pane.go)
	st.Native = s.awayNativeOwn(g.id) // its file artifacts and its coboard show their page in this window's web views (native_away.go)
	st.p6.guestIn = true
	st.PathRelayed, st.PathMachines, st.PathDesktop = true, true, g.name
	// The fleet this window already read of that machine: its crew stands at once (runAccount).
	st.firstFleet = s.remoteSnapshotCopy(g.id)
	client := api.NewConsole(func() string { return key })
	client.HTTP = &http.Client{Transport: p6GuestWatch{door.GuestDoor(), func(why string) {
		s.update(func() { s.guestLeft(g, why) })
	}}}
	client.Enter(api.Scope{Base: source.GuestBase(g.id)})
	ctx, cancel := context.WithCancel(s.ctx)
	g.st, g.stop, g.state = st, cancel, "open"
	s.p4WireGuest(g, st)
	st.Run(ctx, &source.Remote{API: client}, s.update)
}

// remoteSnapshotCopy is another machine's fleet as runAccount last read it, copied (a guest's
// store folds its feed into it); nil when it was never read.
func (s *Store) remoteSnapshotCopy(id string) *FleetSnapshot {
	for i := range s.Machines {
		m := &s.Machines[i]
		if m.Local || m.ID != id || m.Snapshot == nil {
			continue
		}
		raw, err := json.Marshal(m.Snapshot)
		var out FleetSnapshot
		if err != nil || json.Unmarshal(raw, &out) != nil {
			return nil
		}
		return &out
	}
	return nil
}

// p6GuestWatch is GuestMachine's watch on the machine's answers: that machine no
// longer taking this desktop's key (its own 401), or the relay turning the
// account's session away (wireGuest · refused), ends the visit.
type p6GuestWatch struct {
	next http.RoundTripper
	left func(why string)
}

func (w p6GuestWatch) RoundTrip(req *http.Request) (*http.Response, error) {
	res, err := w.next.RoundTrip(req)
	if err != nil || res.StatusCode != http.StatusUnauthorized {
		return res, err
	}
	raw, _ := io.ReadAll(io.LimitReader(res.Body, 64<<10))
	res.Body.Close()
	res.Body = io.NopCloser(bytes.NewReader(raw))
	var said struct {
		Error any `json:"error"`
	}
	if json.Unmarshal(raw, &said) == nil && said.Error == console.RelayUnauth {
		go w.left("signed-out")
	} else {
		go w.left("key-refused")
	}
	return res, nil
}

// guestLeft is the guest's leave (GuestLeave): out of the machine, and, unless it
// was the step out to the devices, the one sentence why (machine-guest-words.ts).
func (s *Store) guestLeft(g *p6Guest, why string) {
	if s.p6.guest != g {
		return
	}
	s.leaveMachine()
	if g.auto {
		return // the launch went back to it by itself; failing, the window just opens here
	}
	switch why {
	case "no-key":
		s.p6.left = g.name + " can’t be opened yet: this Mac is still fetching its key there. Try again in a moment."
	case "key-refused":
		s.p6.left = g.name + " no longer takes this Mac’s key. A new one is fetched on its own; open it again in a moment."
	case "signed-out":
		s.p6.left = "This Mac’s sign-in has ended, so " + g.name + " can’t be reached. Sign in again from your avatar."
	}
}

// guestCommand is the window's title line stepping through the guest (guest-steps.ts · runGuestCommand).
func (s *Store) guestCommand(g *p6Guest, kind string) {
	st := g.st
	if s.p6.guest != g || st == nil {
		return
	}
	shut := func() {
		st.openFull("")
		st.openItem("")
		st.card, st.focus = "", ""
	}
	switch kind {
	case "device":
		if st.stop == StopWorkspaces && st.full == "" && st.item == "" {
			s.leaveMachine()
			return
		}
		shut()
		st.goStop(StopWorkspaces)
	case "workspace":
		shut()
		st.goStop(StopAgents)
	case "back":
		switch {
		case st.stepBack():
		case st.stop == StopAgents || st.stop == StopArtifacts:
			st.goStop(StopWorkspaces)
		default:
			s.leaveMachine()
		}
	}
}

// leaveGuest lets go of the visit's app.
func (s *Store) leaveGuest() {
	back := ""
	if g := s.p6.guest; g != nil {
		back, g.backTo = g.backTo, ""
		if g.stop != nil {
			g.stop()
		}
	}
	s.p6.guest, s.p7Inside, s.p7GuestCommand = nil, nil, nil
	if back != "" && s.itemCard(back) != nil {
		s.openItem(back)
	}
}

// leaveMachine is remotePlace.leave: this window's own devices stop takes over.
func (s *Store) leaveMachine() {
	back := ""
	if g := s.p6.guest; g != nil {
		back, g.backTo = g.backTo, ""
	}
	s.leaveGuest()
	s.goStop(StopDevices)
	if back != "" && s.itemCard(back) != nil {
		s.openItem(back) // out of a machine entered from a card: back at the card
	}
}

// p6GuestCrumbs is what the guest reports of where it stands (reportGuestRoute):
// its workspace once inside one, and the agent it has in full.
func p6GuestCrumbs(name string, st *Store) *p7RemoteRoute {
	in := &p7RemoteRoute{device: name}
	if st.stop == StopAgents || st.stop == StopArtifacts || st.full != "" || st.item != "" {
		if ws := st.openWorkspace(); ws != nil {
			in.workspace = ws.Name
		}
	}
	if a, _ := st.fullAgent(); a != nil && st.full != "" {
		in.agent = a.Name
	}
	return in
}

// p6GuestView is MachineGuestView over the stage (.mg-stage: inset 0, z 46, the
// paper and its grain), with its note (.mg-note) at 38% down, centred. Not
// inside a machine, a steadyGap holds its place.
func (s *Store) p6GuestView(c *ui.Context, k Ink, w, h float64) {
	s.deskPlacePass()
	g := s.p6.guest
	if g == nil {
		s.p6GuestLeftView(c, k, w)
		return
	}
	// The owner's lock takes the machine down. Until its app stands, Esc leaves it; then Esc is its own.
	if s.account.status.Locked || (g.state != "open" && c.Shortcut(0, ui.KeyEscape)) {
		s.leaveGuest()
		steadyGap(c)
		return
	}
	fw, fh := float32(w), float32(h)
	if g.state == "open" {
		st := g.st
		if target := g.chatJump; target != nil && st.Workspace != nil && !st.pending {
			if ws, a := st.m17AwayAgent(target.AgentID); a != nil && ws.ID == target.WorkspaceID {
				g.chatJump = nil
				st.chatOpenWorkspace(ws.ID, a.ID)
			}
		}
		if far := g.screenJump; far != "" && st.Workspace != nil && !st.pending {
			g.screenJump = ""
			st.openScreenSource(far)
		}
		ui.Box(c).Absolute().Left(0).Top(0).Size(fw, fh).ZIndex(46).Clip().OnClick(func() {}).
			Label(g.name + ", another machine of your account").Children(func() { st.viewSized(c, fw, fh) })
		// Its outermost stop is not a level of the machine: arriving there is leaving it (guest-steps.ts · guestRouter).
		if st.stop == StopDevices {
			s.leaveMachine()
			return
		}
		s.p7Inside = p6GuestCrumbs(g.name, st)
		return
	}
	ui.Box(c).Absolute().Left(0).Top(0).Size(fw, fh).ZIndex(46).OnClick(func() {}).
		Label(g.name + ", another machine of your account").Children(func() {
		ui.Box(c).Fill().HitTest(p6NoHit).Draw(func(p *ui.Painter, r ui.Rect) {
			p.Image(Grain(int(r.W+0.5), int(r.H+0.5), p.Scale(), k.Paper, k.Grain), r, ui.FillBox)
		})
		// left: 50%, translateX(-50%), top: 38%: its own top middle on the stage's,
		// at Chrome's fractional place (MyGo would snap it to a whole pixel).
		failed := g.state == "failed"
		say := "Opening " + g.name + "…"
		if failed {
			say = g.name + "’s view could not be opened here."
		}
		back := tsw("zoom/MachineGuestView.tsx", "Back to devices")
		wide := func(t string) float32 {
			w, _ := c.MeasureText(0, ui.Span{Text: t, Font: Mono, Size: 12})
			return w
		}
		nw := 3 + 14 + wide(say) + 14
		if failed {
			nw += 12 + 1 + 10 + wide(back) + 10 + 1
		}
		x, y := (fw-nw)/2, fh*0.38
		// MyGo sets the mono a pixel and a half lower in its line than Chrome: lifted, the box kept.
		words := func(t string, col ui.Color) ui.Element {
			return ui.Text(c, t).Font(Mono).FontSize(12).LineHeight(1.4).TextColor(col).NoWrap().Translate(0, -1.5)
		}
		note := ui.Row(c).Absolute().Left(x).Top(y).Translate(unsnap(float64(x)), unsnap(float64(y))).Gap(12).AlignItems(ui.Center).
			Padding(10, 14).Background(k.Card).Radius(0, k.R(8), k.R(8), 0).BorderWidth(0, 0, 0, 3).BorderColor(k.Seal)
		if !failed {
			note.Role(ui.RoleStatus).Children(func() { words(say, k.InkSoft) })
			return
		}
		note.Role(ui.RoleAlert).Children(func() {
			words(say, k.InkSoft)
			tapFeel(ui.Box(c).Padding(3, 10).Radius(k.R(999)).Border(1, k.Ink).Key("guest-back").Label(back).
				OnClick(s.leaveMachine), k.Ink, k.R(999)).Children(func() { words(back, k.Ink) })
		})
	})
}

// p6GuestLeftView is why the last machine was left, when it was not by a step
// out (ZoomView · .zv-error with leftWords): over the bar, centred, with ×.
func (s *Store) p6GuestLeftView(c *ui.Context, k Ink, w float64) {
	if s.p6.left == "" {
		steadyGap(c)
		return
	}
	words := s.p6.left
	maxW := min(560, float32(w)-24)
	ui.Row(c).Absolute().Bottom(84).Left(0).Right(0).Justify(ui.Center).ZIndex(45).HitTest(p6NoHit).Children(func() {
		ui.Row(c).MaxWidth(maxW).Gap(10).AlignItems(ui.Center).Padding(8, 6, 8, 14).Radius(k.R(10)).Background(k.Card).
			InsetShadow(0, 0, 0, 1, k.Hair2).Shadow(0, 8, 24, 0, k.shadow(k.Shadow)).Role(ui.RoleStatus).Children(func() {
			ui.Box(c).Absolute().Left(0).Top(0).Bottom(0).Width(3).Background(k.Seal).Radius(k.R(10), 0, 0, k.R(10))
			ui.Text(c, words).Font(Mono).FontSize(12).LineHeight(1.45).TextColor(k.Ink).Wrap().MaxWidth(maxW - 58)
			tapFeel(ui.Box(c).Size(28, 28).Radius(k.R(14)).AlignItems(ui.Center).Justify(ui.Center).Key("guest-left-x").Label("Dismiss").
				OnClick(func() { s.p6.left = "" }), k.Ink, k.R(14)).Children(func() {
				ui.Text(c, "×").Font(Mono).FontSize(18).LineHeight(1).TextColor(k.InkSoft)
			})
		})
	})
}
