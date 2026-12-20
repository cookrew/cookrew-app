package app

import (
	"github.com/egoist/mygo/ui"
)

// A SANDBOX THAT STOPPED ANSWERING, ON THE CONSOLE'S LANDING PAGE (owner 12-20, L455): an
// account whose only machine is a dead sandbox never reaches the Room panel, so the page
// that says none can be opened says, for each, since when it is silent (its machine's words,
// console.StandingOf) and keeps its Remove one press away. The console and the phone app.

// deadSandboxes is the store's machines that are sandboxes not responding.
func (s *Store) deadSandboxes() []*Machine {
	var out []*Machine
	for i := range s.Machines {
		if s.Machines[i].notResponding() {
			out = append(out, &s.Machines[i])
		}
	}
	return out
}

// deadSandboxRows draws each dead sandbox's name, words and Remove (its order's, once read).
func (s *Store) deadSandboxRows(c *ui.Context, k Ink) {
	dead := s.deadSandboxes()
	if len(dead) == 0 {
		return
	}
	p, _ := s.sandboxes()
	if p != nil && !p.watching {
		p.watching = true
		s.refreshSandboxes(p) // the orders, for Remove, where watchSandboxes has no account name to read them by
	}
	for _, m := range dead {
		m := m
		ui.Column(c.Key("cd-dead-"+m.ID)).FillWidth().Gap(6).Padding(10, 12).Radius(k.R(8)).Border(1, k.Hair2).
			Label(m.nameOf() + ", not responding").Children(func() {
			ui.Row(c).FillWidth().Gap(8).AlignItems(ui.Center).Children(func() {
				ui.Text(c, m.nameOf()).Font(k.face()).FontSize(14).FontWeight(600).TextColor(k.Ink).SingleLine().Shrink(1).MinWidth(0)
				fleetTag(c, k, "not responding")
				ui.Box(c).Grow(1).Height(1)
				if p == nil {
					return
				}
				if o := dockOrderFor(p, m.ID); o != nil {
					label, key, disabled, click := s.dockOrderActOf(p, *o)
					cdQuiet(c, k, label, disabled, click).Key("cd-" + key)
				}
			})
			ui.Text(c, m.Says()).Font(k.face()).FontSize(13).LineHeight(1.45).TextColor(k.InkSoft).Wrap()
		})
	}
}
