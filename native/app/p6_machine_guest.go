package app

import (
	"context"
	"errors"
	"time"

	"github.com/egoist/mygo/ui"
)

// ANOTHER MACHINE, INSIDE THIS WINDOW (zoom/MachineGuestView.tsx,
// zoom/machine-guest.css). The renderer enters it in place: that machine's
// whole app (guest/GuestMachine.tsx) in a <webview> of its own, loaded from
// cookrew-machine://, a scheme only Electron's main process serves
// (src/main/machine-guest.ts; cookrewd's electron shim makes protocol.handle a
// no-op). This build has no webview and no such scheme, so what it draws is the
// view's own frame: the stage's paper over this window's stage and bar,
// "Opening …" while the page is asked for, and, as the page never comes, the
// renderer's failure — the sentence and Back to devices. The console goes to
// that machine's own address instead (Store.OpenMachine), as machine-opener.ts.

// p6Guest is one visit (remote-machine-store.ts · RemotePlace): the machine and how its page stands.
type p6Guest struct {
	id, name string
	state    string // opening | failed (never open: there is no page to stand up)
	visit    int
}

// errNoGuestPage is why the page did not load: nothing here can host it.
var errNoGuestPage = errors.New("no webview for cookrew-machine:// in this build")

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
	s.p6.visits++
	g := &p6Guest{id: id, name: name, state: "opening", visit: s.p6.visits}
	s.p6.guest = g
	// The title line names where the guest is (HeaderRoute · remoteRoute): the machine, until its page says more —
	// which it never does here. Its steps' commands (p7GuestCommand) go to no page, as el.send does unattached.
	s.p7Inside = &p7RemoteRoute{device: name}
	// The page is asked for; did-fail-load is what comes back.
	later(s, time.Second, func(context.Context) (struct{}, error) { return struct{}{}, errNoGuestPage },
		func(_ struct{}, err error) {
			if s.p6.guest == g && err != nil {
				g.state = "failed"
			}
		})
}

// leaveMachine is remotePlace.leave: this window's own devices stop takes over.
func (s *Store) leaveMachine() {
	s.p6.guest, s.p7Inside = nil, nil
	s.goStop(StopDevices)
}

// p6GuestView is MachineGuestView over the stage (.mg-stage: inset 0, z 46, the
// paper and its grain), with its note (.mg-note) at 38% down, centred. Not
// inside a machine, a steadyGap holds its place.
func (s *Store) p6GuestView(c *ui.Context, k Ink, w, h float64) {
	g := s.p6.guest
	if g == nil {
		steadyGap(c)
		return
	}
	// The owner's lock takes the machine down; Esc (or ⌘W) leaves it, the guest having no stops of its own here.
	if s.account.status.Locked || c.Shortcut(0, ui.KeyEscape) {
		s.p6.guest, s.p7Inside = nil, nil
		steadyGap(c)
		return
	}
	fw, fh := float32(w), float32(h)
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
			Padding(10, 14).Background(k.Card).Radius(0, 8, 8, 0).BorderWidth(0, 0, 0, 3).BorderColor(k.Seal)
		if !failed {
			note.Role(ui.RoleStatus).Children(func() { words(say, k.InkSoft) })
			return
		}
		note.Role(ui.RoleAlert).Children(func() {
			words(say, k.InkSoft)
			ui.Box(c).Padding(3, 10).Radius(999).Border(1, k.Ink).Key("guest-back").Label(back).
				OnClick(s.leaveMachine).Children(func() { words(back, k.Ink) })
		})
	})
}
