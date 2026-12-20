package app

import (
	"github.com/egoist/mygo/ui"
)

// THE SANDBOX IS RECOMMENDED FIRST (owner 12-20, L396): the Room panel lists the
// account's cloud sandboxes, and those on their way, before its own devices, each
// tagged "recommended"; with none, its first line offers one. The own devices
// always stand right under them (nothing is hidden, nothing falls back): adding
// one is ＋ Room's other choice.

// dockSandboxesFirst is the machines with the sandboxes first, each side in its own order.
func dockSandboxesFirst(ms []*Machine) (sandboxes, devices []*Machine) {
	for _, m := range ms {
		if m.sandboxDevice && !m.Local {
			sandboxes = append(sandboxes, m)
		} else {
			devices = append(devices, m)
		}
	}
	return sandboxes, devices
}

// dockWantsSandbox: the account can order a sandbox here and has none, made or on its way.
func (s *Store) dockWantsSandbox() bool {
	p, _ := s.sandboxes()
	if p == nil {
		return false
	}
	if _, pending, _ := s.deviceExtras(); len(pending) > 0 {
		return false
	}
	for _, m := range s.dockMachines() {
		if m.sandboxDevice {
			return false // one made, the one stood in included
		}
	}
	return true
}

// dockRecommendRow is the line that offers a sandbox: a press opens ＋ Room with Cloud chosen.
func (s *Store) dockRecommendRow(c *ui.Context, k Ink, wide bool) {
	row := ui.Row(c.Key("dock-recommend")).FillWidth().Height(dockHead).Padding(0, 14).Gap(8).AlignItems(ui.Center).
		Label("Start a cloud sandbox, recommended").Cursor(ui.CursorPointer).OnClick(s.openRoomCloud)
	if !wide {
		row.Justify(ui.Center)
	}
	row.Children(func() {
		ui.Text(c, "☁").FontSize(13).TextColor(k.Ink)
		if !wide {
			return
		}
		ui.Text(c, "Cloud sandbox").Font(k.face()).FontSize(13).FontWeight(600).TextColor(k.Ink).SingleLine().Shrink(0)
		fleetTag(c, k, "recommended")
		ui.Box(c).Grow(1).Height(1)
		ui.Text(c, "Start").Font(Mono).FontSize(10).TextColor(k.InkSoft).NoWrap()
	})
}

// openRoomCloud is ＋ Room turned to a cloud sandbox: the same page and primary as choosing Cloud there.
func (s *Store) openRoomCloud() {
	s.openRoom()
	r := s.adock.room
	if r == nil || s.teams.device == nil {
		return
	}
	r.where = "cloud"
	s.deviceFormOf().pick("cloud")
}
