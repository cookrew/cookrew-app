package app

import (
	"context"
	"fmt"
	"time"

	"github.com/egoist/mygo/ui"
)

// A SANDBOX OPENS WHEN IT IS READY (owner 12-20: "ready自动开"). Only the one
// this app just ordered (New sandbox or Try again), and only once. If the person
// is still where they were when they ordered it, the app goes into it; if they
// moved on meanwhile (another machine, workspace, card or item), nothing takes
// the focus from them: a note at the foot says it is ready, a press on it goes
// in, and its line in the Room panel is marked ready.

// sandboxAwait is the order this app placed, and where the person was then.
type sandboxAwait struct {
	orderID string
	mark    string
}

// sandboxReady is the note for a ready sandbox the person had moved away from.
type sandboxReady struct {
	deviceID, name string
}

// sandboxReadyNote is the note's sentence.
func sandboxReadyNote(name string) string { return name + " is ready. Open it" }

// focusMark is where this window's person is: the machine entered, the workspace, the card and the item open.
func (s *Store) focusMark() string {
	o := s.dockOwner()
	guest := ""
	if o.p6.guest != nil {
		guest = o.p6.guest.id
	}
	return fmt.Sprintf("%s|%v|%s|%s|%s|%s", guest, o.stop, o.open, o.card, o.item, o.full)
}

// awaitSandbox keeps the order just placed, to be opened when it is ready.
// warmSandboxGuest prompts the guest door to prepare for a newly joined
// device. No visit is opened and no account discovery is held on this probe.
func (s *Store) warmSandboxGuest(id string) {
	o := s.dockOwner()
	door, ok := o.src.(guestDoor)
	if !ok || id == "" || o.ctx == nil || o.OpenMachine != nil {
		return
	}
	go func() {
		ctx, cancel := context.WithTimeout(o.ctx, 5*time.Second)
		defer cancel()
		_, _ = door.GuestBoot(ctx, id) // best effort; ready entry still uses its usual retry
	}()
}

func (s *Store) awaitSandbox(p *sandboxPanel, order *sandboxOrder, mark string) {
	if order == nil || order.ID == "" {
		return
	}
	p.awaiting = &sandboxAwait{orderID: order.ID, mark: mark}
	p.ready = nil
	s.sandboxArrived(p) // the order response may already include its ready state
}

// sandboxArrived acts once on the awaited order: ready opens it (or notes it), over clears the wait.
func (s *Store) sandboxArrived(p *sandboxPanel) {
	w := p.awaiting
	if w == nil {
		return
	}
	for _, o := range p.orders {
		if o.ID != w.orderID {
			continue
		}
		switch {
		case o.State == "ready" && o.DeviceID != nil:
			p.awaiting = nil
			name := shownOr(o.Name, "Cloud sandbox")
			if s.focusMark() == w.mark {
				s.openReadySandbox(*o.DeviceID, name)
				return
			}
			p.ready = &sandboxReady{deviceID: *o.DeviceID, name: name}
		case o.State == "failed" || o.State == "ending" || o.State == "ended":
			p.awaiting = nil
		}
		return
	}
}

// openReadySandbox goes into the sandbox, named by its order until the account's list names it.
func (s *Store) openReadySandbox(deviceID, name string) {
	o := s.dockOwner()
	o.adock.open, o.adock.hot = false, false
	o.enterMachine(deviceID)
	if g := o.p6.guest; g != nil && g.id == deviceID && g.name == deviceID {
		g.name = name
		if o.p7Inside != nil {
			o.p7Inside.device = name
		}
	}
	if p := o.teams.sandboxes; p != nil {
		p.ready = nil
	}
}

// sandboxReadyFor: the Room panel's line for this machine is the ready one the person was told of.
func (s *Store) sandboxReadyFor(m *Machine) bool {
	p, _ := s.sandboxes()
	return p != nil && p.ready != nil && p.ready.deviceID == m.ID
}

// sandboxReadyToasts draws the note for whichever panel holds one: a press goes in, × puts it away.
func (s *Store) sandboxReadyToasts(c *ui.Context, k Ink, ww, wh float32) {
	seen := map[*sandboxPanel]bool{}
	for _, st := range []*Store{s, s.dockOwner()} {
		p := st.teams.sandboxes
		if p == nil || p.ready == nil || seen[p] {
			continue
		}
		seen[p] = true
		r := p.ready
		if g := st.dockOwner().p6.guest; g != nil && g.id == r.deviceID {
			p.ready = nil // gone in by another way
			continue
		}
		words := sandboxReadyNote(r.name)
		w := min(float32(440), ww-24)
		ui.Row(c.Key("sandbox-ready-note")).Absolute().Bottom(80).Left((ww-w)/2).Width(w).ZIndex(120).Padding(8, 12).Gap(10).
			AlignItems(ui.Center).Background(k.Ink).Radius(k.R(6)).Label(words).Children(func() {
			open := ui.Text(c, words+" →").Font(Sans).FontSize(13).FontWeight(600).TextColor(k.Card).Grow(1).Wrap()
			open.Key("sandbox-ready-open").Cursor(ui.CursorPointer).Focusable().OnClick(func() { st.openReadySandbox(r.deviceID, r.name) })
			ui.Text(c, "×").FontSize(15).TextColor(k.Card).Padding(0, 4).Key("sandbox-ready-dismiss").Label("Dismiss").
				Cursor(ui.CursorPointer).OnClick(func() { p.ready = nil })
		})
	}
}
