package app

import (
	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// SHARED WITH YOU IN THE ROOM PANEL (L440, owner 12-20 「把各端能修的 bug 都修一修」): a room
// another account shared with this one by username had no door on a phone or the web console
// (the Devices level that held the shelf is gone there; only an invite link's OPEN led in).
// The panel lists the open rooms this account is a member of under its machines, the same on
// the desk, the phone and the console; a press opens the member's view of that room: the
// desktop's (p7MemberPlaceOpen), or the console's own (Store.OpenRoom · console_room.go).
// The rooms are read while the panel is open (view.go · p7RoomsShow).

// dockShared is the rooms the panel lists: others' rooms this account is in, open.
func (s *Store) dockShared() []source.RoomRow {
	return p7RoomsShared(s.p7Devices.rows)
}

// dockSharedRows draws the group: its head, then a line a room.
func (s *Store) dockSharedRows(c *ui.Context, k Ink, wide bool) {
	rooms := s.dockShared()
	if len(rooms) == 0 {
		return
	}
	head := ui.Row(c.Key("dock-shared-head")).FillWidth().Height(dockHead).Padding(0, 14).AlignItems(ui.End)
	if !wide {
		head.Justify(ui.Center)
	}
	head.Children(func() {
		if !wide {
			ui.Box(c).Size(18, 1).Background(k.Hair2)
			return
		}
		ui.Text(c, "SHARED WITH YOU").Font(Mono).FontSize(9.5).FontWeight(600).TextColor(k.Muted).NoWrap()
	})
	for _, one := range rooms {
		s.dockSharedRoom(c, k, one, wide)
	}
}

// dockSharedRoom is one room's line: its workspace, whose it is, and Open.
func (s *Store) dockSharedRoom(c *ui.Context, k Ink, room source.RoomRow, wide bool) {
	label := "Open @" + room.Owner + "’s room"
	row := ui.Row(c.Key("dock-shared-"+room.DeviceID)).FillWidth().Height(dockRow).Padding(0, 14).Gap(10).AlignItems(ui.Center).
		Label(label).Cursor(ui.CursorPointer).OnClick(func() { s.openSharedRoom(room) })
	if !wide {
		row.Justify(ui.Center)
	}
	name := room.Workspace
	if name == "" {
		name = "@" + room.Owner + "’s room"
	}
	row.Children(func() {
		dockSquare(c, k, name, false, 0, 0)
		if !wide {
			return
		}
		ui.Column(c).Grow(1).Shrink(1).MinWidth(0).Gap(2).Children(func() {
			ui.Text(c, name).Font(k.face()).FontSize(13).FontWeight(600).TextColor(k.Ink).SingleLine()
			ui.Text(c, "@"+room.Owner+" shared it with you").Font(Mono).FontSize(9.5).TextColor(k.Muted).SingleLine()
		})
		ui.Text(c, "Open").Font(Mono).FontSize(10).TextColor(k.InkSoft).NoWrap()
	})
}

// openSharedRoom closes the panel and opens the member's view of the room.
func (s *Store) openSharedRoom(room source.RoomRow) {
	s.adock.open, s.adock.hot = false, false
	if s.OpenRoom != nil {
		s.OpenRoom(room)
		return
	}
	s.p7MemberPlaceOpen(room)
}

// dockBackRow is the first line of a member's room opened from the panel on the console:
// the way back to this account's own machines.
func (s *Store) dockBackRow(c *ui.Context, k Ink, wide bool) {
	if s.LeaveRoom == nil {
		return
	}
	row := ui.Row(c.Key("dock-room-back")).FillWidth().Height(dockHead).Padding(0, 14).Gap(8).AlignItems(ui.Center).
		Label("Back to your machines").Cursor(ui.CursorPointer).OnClick(func() {
		s.adock.open, s.adock.hot = false, false
		s.LeaveRoom()
	})
	if !wide {
		row.Justify(ui.Center)
	}
	row.Children(func() {
		ui.Text(c, "‹").FontSize(14).TextColor(k.Ink)
		if wide {
			ui.Text(c, "Back to your machines").Font(k.face()).FontSize(13).FontWeight(600).TextColor(k.Ink).SingleLine()
		}
	})
}
