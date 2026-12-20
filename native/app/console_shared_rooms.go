package app

import (
	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// SHARED WITH YOU ON THE LANDING PAGE (L440, 双账号聊天QA 12-20): a member with no machine of
// their own lands on the console's / phone app's devices page ("No machines yet"), which has no
// bar and so no Room panel and its Shared with you group (dock_shared.go). The same rooms stand
// here as their own card, under the machines', and a press opens the member's view of the room
// as the panel's does (openRoom, console_room.go). Read from the registry's list of rooms this
// account is in (phoneRooms · GET /v2/me/rooms) while the page shows.

// consoleSharedRoomsShow reads the rooms while the devices page shows (p7RoomsShow's minute).
func (a *ConsoleApp) consoleSharedRoomsShow(showing bool) {
	st := &a.devices
	if st.Rooms == nil && a.C != nil {
		st.Rooms = a.phoneRooms()
	}
	st.p7RoomsShow(showing)
}

// consoleLandingShared is the rooms the card lists: shared with this account and open, less the one
// the address already names (its notice has its own OPEN; QA 0.8.195 saw both for one room).
func (a *ConsoleApp) consoleLandingShared(selected string) []source.RoomRow {
	out := []source.RoomRow{}
	for _, r := range p7RoomsShared(a.devices.p7Devices.rows) {
		if selected == "" || r.DeviceID != selected {
			out = append(out, r)
		}
	}
	return out
}

// consoleSharedRooms is the card: each open room another account shared with this one, and Open.
func (a *ConsoleApp) consoleSharedRooms(c *ui.Context, k Ink, rooms []source.RoomRow) {
	if len(rooms) == 0 {
		return
	}
	ui.Column(c).FillWidth().Padding(12, 14).Gap(10).Radius(k.R(10)).Border(1, k.Hair2).Background(k.Card).
		Label("Shared with you").Key("cd-shared").Children(func() {
		ui.Text(c, "SHARED WITH YOU").Font(Mono).FontSize(10).FontWeight(600).TextColor(k.Muted).NoWrap()
		for _, one := range rooms {
			a.consoleSharedRoom(c, k, one)
		}
	})
}

// consoleSharedRoom is one room's line: its workspace, whose it is, and Open (OPENING… while probed).
func (a *ConsoleApp) consoleSharedRoom(c *ui.Context, k Ink, room source.RoomRow) {
	name := shownOr(room.Workspace, "@"+room.Owner+"’s room")
	busy := a.room != nil && a.room.room.DeviceID == room.DeviceID && a.room.state == "probing"
	word := "Open"
	if busy {
		word = "Opening…"
	}
	ui.Row(c).FillWidth().Gap(10).AlignItems(ui.Center).Children(func() {
		ui.Column(c).Grow(1).Shrink(1).MinWidth(0).Gap(2).Children(func() {
			ui.Text(c, name).Font(k.face()).FontSize(14).FontWeight(600).TextColor(k.Ink).SingleLine()
			ui.Text(c, "@"+room.Owner+" shared it with you").Font(Mono).FontSize(10).TextColor(k.Muted).SingleLine()
		})
		cdQuiet(c, k, word, busy, func() { a.openSharedRoomHere(room) }).Label("Open @" + room.Owner + "’s room").Key("cd-shared-" + room.DeviceID)
	})
	if r := a.room; r != nil && r.room.DeviceID == room.DeviceID && r.state == "refused" {
		ui.Text(c, r.refused).Font(k.face()).FontSize(12).TextColor(k.InkSoft).Wrap()
	}
}

// openSharedRoomHere opens the room over the devices page, as the invite link's OPEN does.
func (a *ConsoleApp) openSharedRoomHere(room source.RoomRow) {
	if room.DeviceID == "" || room.Owner == "" {
		return
	}
	a.openRoom(p4RoomView{ID: room.RoomID, DeviceID: room.DeviceID, Account: room.Owner, Workspace: room.Workspace, State: room.State})
}
