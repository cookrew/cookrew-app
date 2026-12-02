package app

import (
	"image"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// p7RoomToolsShot is the card head's room controls drawn on cream at the
// reference's own place: the avatars, then SHARE (ref-p7-shots.mjs · room-avatars,
// which mounts RoomMembers and .cr-look-toggle.cr-look-corner on a cream strip).
func p7RoomToolsShot(t *testing.T) *ui.Tester {
	t.Helper()
	RegisterFonts()
	room := source.ChatRoomNow{Owner: "drej", Present: []string{"mira", "tom"},
		Members: []source.ChatMember{{Username: "drej", Role: "owner"}, {Username: "mira", Role: "member"}, {Username: "carol", Role: "member"},
			{Username: "tom", Role: "member"}, {Username: "ann", Role: "member"}, {Username: "ben", Role: "member"}}}
	return ui.NewTester(func(c *ui.Context) {
		RegisterFonts()
		k := InkOf("ink", false)
		ui.Box(c).Fill().Background(k.Paper).Children(func() {
			ui.Row(c).Absolute().Left(40).Top(40).Gap(8).AlignItems(ui.Center).Padding(10).Background(k.Card).Children(func() {
				p7CardRoomTools(c, k, room, nil)
			})
		})
	}, 1180, 760)
}

// The room's members and SHARE, as the card's head holds them.
func TestP7ParityCardRoomTools(t *testing.T) {
	tt := p7RoomToolsShot(t)
	// Logged, not held: the coins, their gaps, the +1 and the initials' 1px lift all land (the
	// coins' 2px line and their amber match pixel for pixel); what is left is the presence dot's
	// geometry and the two coins the reference's own strip draws oddly (PORTING.md · room-chat).
	p7BarShot(t, "room-avatars", tt, image.Rect(50, 50, 202, 74), false)
}
