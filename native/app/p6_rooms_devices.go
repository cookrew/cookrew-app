package app

import (
	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// ROOMS AT THE DEVICES STOP, DRAWN (MachineRoomRow.tsx, MemberRoomsShelf.tsx,
// use-devices-rooms.tsx's actionOf): this account's own room on its sandbox's
// card (the avatars and SHARE), another account's room it is a member of on
// Shared with you (the avatars and OPEN, the member's view: p6_member_room.go).
// The rows, the read and the member's place are P7's (p7_rooms_devices.go,
// p7_member_room_place.go); only the desktop draws this.

// p6RoomCoin is RoomAvatar where it is scaled by the camera (.zv-machine-label, .cr-room-shelf): the rim is the
// CSS 2 px over the coin (p7RoomAvatar draws a device pixel, which is the sheet's 24; at 0.8 the reference's is
// 1.44 and reads softer). P7's own coin otherwise.
func p6RoomCoin(c *ui.Context, k Ink, username string, d, edge float32, owner, present bool) {
	title := "@" + username
	if owner {
		title += " (owner)"
	}
	if present {
		title += " · here now"
	}
	ui.Box(c).Size(d, d).Radius(k.R(d/2)).Clip().Background(k.Gold).Border(edge, k.Rule).AlignItems(ui.Center).Justify(ui.Center).
		Label(title).Children(func() {
		ui.Text(c, p7InitialsOf(username)).Font(k.mono()).FontSize(d * 8.5 / 24).LetterSpacing(k.track(0)).TextColor(k.Ink).NoWrap().LineHeight(1)
	})
}

// p6RoomMembers is CardRoomTools.tsx · RoomMembers: five avatars at most 4 apart, then +n.
func p6RoomMembers(c *ui.Context, k Ink, owner string, members []source.ChatMember, present []string, S float32) ui.Element {
	return ui.Row(c).Gap(4*S).AlignItems(ui.Center).Margin(0, 4*S, 0, 0).Children(func() {
		for i, m := range members {
			if i == 5 {
				ui.Text(c, "+"+itoa(len(members)-5)).Font(k.mono()).FontSize(10 * S).TextColor(k.Muted)
				break
			}
			here := false
			for _, p := range present {
				here = here || p == m.Username
			}
			// P7's coin, its rim scaled (p6RoomCoin): the sheet's own 24 keeps P7's.
			p6RoomCoin(c, k, m.Username, 24*S, 2.0, m.Username == owner, here)
		}
	})
}

// p6LookCorner is .cr-look-toggle.cr-look-corner at scale S: 24 high, 9 in, 48 at least, 6 round, a hair
// inside, on the card, its word in 10 px mono tracked 0.14em.
func p6LookCorner(c *ui.Context, k Ink, word, label string, S float32, click func()) ui.Element {
	return ui.Box(c).Height(24*S).MinWidth(48*S).Padding(0, 9*S).Radius(k.R(6*S)).Background(k.Card).InsetShadow(0, 0, 0, S, k.Hair2).
		AlignItems(ui.Center).Justify(ui.Center).Key("room-" + label).Label(label).OnClick(click).Children(func() {
		ui.Text(c, word).Font(k.mono()).FontSize(10*S).LetterSpacing(k.track(1.4*S)).LineHeight(1).TextColor(k.Ink).NoWrap().Padding(0, 0, S, 0)
	})
}

// p6MachineShare is the SHARE press of a sandbox's card (MachineRoomRow): .cr-look-corner
// stands 18 down and 24 in from the label's right, which the label is its positioned ancestor of.
func (s *Store) p6MachineShare(c *ui.Context, k Ink, m *Machine, S float32) {
	own := p7RoomsOwn(s.p7Devices.rows, m.ID)
	if (own == nil && !m.sandboxDevice) || (own != nil && own.State != "open") {
		return
	}
	title := "Share this sandbox"
	if own != nil {
		title = "Share this room"
	}
	id := m.ID
	p6LookCorner(c, k, "SHARE", title, S, func() { s.p7RoomSheetOpen(id) }).Absolute().Top(18*S - 1).Right(24*S - 1)
}

// p6MachineRoomAvatars is MachineRoomRow's avatars, at the label's left and the row's own place under the gauge
// line (102 CSS px under the label's top, measured on the reference), drawn on the stage: a caption's column
// clips what is nested in it.
func (s *Store) p6MachineRoomAvatars(c *ui.Context, k Ink, m *Machine, x, y float64, S float32) {
	own := p7RoomsOwn(s.p7Devices.rows, m.ID)
	if own == nil {
		steadyGap(c)
		return
	}
	At(p6RoomMembers(c, k, own.Owner, own.Members, nil, S), x, y)
}

// p6RoomShelf is MemberRoomsShelf (.cr-room-shelf): over the devices stop, 12 down,
// centred, \"Shared with you\" and each open room of another account's this one is
// a member of — its workspace, its owner, its avatars — and OPEN, which
// .cr-look-corner stands 18 down and 24 in from the shelf's right.
func (s *Store) p6RoomShelf(c *ui.Context, k Ink, w float64) {
	theirs := p7RoomsShared(s.p7Devices.rows)
	if s.stop != StopDevices || len(theirs) == 0 {
		steadyGap(c)
		return
	}
	words := func(t string, size float32, weight int) {
		ui.Text(c, t).Font(k.mono()).FontSize(size).FontWeight(weight).LineHeight(1.3).TextColor(k.Muted).NoWrap()
	}
	ui.Row(c).Absolute().Top(12).Left(0).Width(float32(w)).Justify(ui.Center).ZIndex(44).HitTest(p6NoHit).Children(func() {
		ui.Row(c).Gap(6).AlignItems(ui.Center).Wrap().MaxWidth(float32(w) - 24).Label("Shared with you").Children(func() {
			words("Shared with you", 11, 400)
			for _, one := range theirs {
				row := one
				ui.Row(c).Gap(6).AlignItems(ui.Center).Children(func() {
					words(row.Workspace, 11, 700)
					words("@"+row.Owner, 11*5/6.0, 400)
					p6RoomMembers(c, k, row.Owner, row.Members, nil, 1)
				})
				p6LookCorner(c, k, "OPEN", "Open @"+row.Owner+"’s room", 1, func() { s.p7MemberPlaceOpen(row) }).Absolute().Top(18).Right(24)
			}
		})
	})
}

// p6LeaveRoom is memberRoomPlace.close, and the view's own drafts go with it.
func (s *Store) p6LeaveRoom() {
	s.p7MemberPlaceClose()
	s.p6.member = p6Member{}
	if s.p6.roomApp != nil && s.p6.guest == nil {
		// The title line named the room: this window's own route again.
		s.p7Inside, s.p7GuestCommand = nil, nil
	}
	s.p6RoomAppClose()
}
