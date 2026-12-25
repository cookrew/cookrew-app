package app

import (
	"context"
	"encoding/json"
	"net/url"
	"regexp"
	"strings"

	"github.com/egoist/mygo/ui"
)

// A CARD THAT NAMES ANOTHER MACHINE'S SCREEN (shared/use-url.ts · `screen://main?machine=<id>`).
//
// An agent makes one to hand a person another of their computers' desktops (owner 12-25). The card
// streams nothing: there is one client of a live view (cast.go over core/source/bridge_line.go, with
// its resuming, its folded input and its H.264), and it runs where a machine's own app is drawn. So
// the card is the way in: its face has one button, which goes into that machine as the devices do
// (p6_machine_guest.go, or the console's router) and opens the screen it names there. On the way
// out of that machine the card is open again, so its Hand back is where the person comes out.

var (
	machineScreenID   = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{7,127}$`)
	machineScreenName = regexp.MustCompile(`^(?:main|[1-9][0-9]?)$`)
	machineWindowID   = regexp.MustCompile(`^[1-9][0-9]{0,9}$`)
)

// machineScreenOf is the machine a card's address names and the source to open there
// (use-sources.ts · `screen:main`, `window:<id>`); false for every other address.
func machineScreenOf(address string) (machine, src string, ok bool) {
	u, err := url.Parse(strings.TrimSpace(address))
	if err != nil || (u.Scheme != "screen" && u.Scheme != "window") {
		return "", "", false
	}
	q := u.Query()
	machine = strings.ToLower(q.Get("machine"))
	if !machineScreenID.MatchString(machine) || q.Has("roi") || q.Has("phone") {
		return "", "", false
	}
	if u.Scheme == "window" {
		if id := q.Get("id"); machineWindowID.MatchString(id) {
			return machine, "window:" + id, true
		}
		return "", "", false
	}
	if !machineScreenName.MatchString(u.Host) {
		return "", "", false
	}
	return machine, "screen:" + u.Host, true
}

// machineScreenCard is machineScreenOf for a card's open tab.
func machineScreenCard(card *Card) (machine, src string, ok bool) {
	if card == nil {
		return "", "", false
	}
	return machineScreenOf(activeBrowserTab(*card).URL)
}

// accountMachine is another machine of the account by its id, in any case; nil when this window
// does not list it (signed out, or not one of the account's).
func (s *Store) accountMachine(id string) *Machine {
	host := s
	if s.dockHost != nil {
		host = s.dockHost
	}
	for i := range host.Machines {
		if m := &host.Machines[i]; !m.Local && strings.EqualFold(m.ID, id) {
			return m
		}
	}
	return nil
}

// openMachineScreen goes into that machine and opens the screen there. From inside a machine
// entered in this window it is the window that goes: one machine stands in it at a time.
func (s *Store) openMachineScreen(machine, src string) {
	if host := s.dockHost; host != nil {
		host.openMachineScreen(machine, src)
		return
	}
	id := machine
	if m := s.accountMachine(machine); m != nil {
		id = m.ID
	}
	// The card that is the way in, when it is the one open: put away while inside (a machine is not
	// drawn over an open card everywhere), and opened again on the way out.
	back := ""
	if m, _, ok := machineScreenCard(s.itemCard(s.item)); ok && strings.EqualFold(m, machine) {
		back = s.item
	}
	s.enterMachine(id)
	// The console's router went to that machine's own address: its screen is opened there by hand.
	if g := s.p6.guest; g != nil && g.id == id {
		g.screenJump = src
		if back != "" {
			g.backTo = back
			s.closeItem()
		}
	}
}

// openScreenSource opens one of this machine's screens as its card with no picker, as a tap in
// the picker would (use_state.go · pickSource). Anything in the way (a display asleep, a lock, a
// grant) is the picker's to say, with the press that mends it.
func (s *Store) openScreenSource(src string) {
	d, ok := s.desk()
	if !ok {
		return
	}
	s.useCall(func(ctx context.Context) (json.RawMessage, error) {
		return d.OpenUseSource(ctx, map[string]any{"source": src})
	}, func(m map[string]any, err error) {
		if err == nil && m != nil && m["ok"] == true {
			if card, ok := m["card"].(map[string]any); ok {
				if id, _ := card["id"].(string); id != "" {
					s.openItem(id)
					return
				}
			}
		}
		s.openSourcePicker("", true)
	})
}

// machineScreenFace stands where the card's page would: whose screen it is, and the way in.
func (s *Store) machineScreenFace(c *ui.Context, k Ink, machine, src string, w, h float32) {
	m := s.accountMachine(machine)
	title, note, words := "Another computer’s screen", "It is not one of this account’s computers right now.", "Open its screen"
	if m != nil {
		title = m.nameOf()
		note = "Its screen opens in that computer, live. Leaving it brings you back to this card."
		if !m.Online {
			note = "It is offline. Its screen opens once it is back."
		}
	}
	off := m == nil || !m.Online
	ui.Box(c).Size(w, h).Radius(k.R(10)).Background(k.Paper2).Clip().Label(title + ", another computer’s screen").Children(func() {
		ui.Column(c).Absolute().Left(0).Top(0).Right(0).Bottom(0).Gap(8).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
			ui.Box(c).Size(36, 36).Children(func() { At(k.CrGlyph(c, "remote-desktop", k.Muted, 22), 7, 7) })
			ui.Text(c, title).Font(Sans).FontSize(14).FontWeight(600).TextColor(k.Ink).SingleLine().MaxWidth(w - 24)
			ui.Text(c, note).Font(Sans).FontSize(12).TextColor(k.InkSoft).MaxWidth(min(w-32, 340))
			tapButton(ui.Box(c).Padding(6, 14).Radius(k.R(16)).Background(k.Gold).Label(words), k.Ink, k.R(16), off, func() {
				s.openMachineScreen(machine, src)
			}).Children(func() {
				ui.Text(c, words).Font(Sans).FontSize(13).FontWeight(600).TextColor(k.OnGold).NoWrap()
			})
		})
	})
}
