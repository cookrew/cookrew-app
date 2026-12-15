package app

import (
	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// p7CardRoomToolsWidth reserves the room controls to the left of the usual
// tools, keeping their right edge at the full view's existing inset.
func p7CardRoomToolsWidth(c *ui.Context, k Ink, room source.ChatRoomNow, share bool) float32 {
	var width float32
	if count := min(5, len(room.Members)); count > 0 {
		width = float32(count)*28 + 6 // coins, their gaps, the trailing margin and the tools gap
		if more := len(room.Members) - count; more > 0 {
			text, _ := c.MeasureText(0, ui.Span{Text: "+" + itoa(more), Font: k.mono(), Size: 10})
			width += 4 + text
		}
	}
	if share {
		width += 54 // 48px button plus the tools gap
	}
	return width
}

func p7CardRoomTools(c *ui.Context, k Ink, room source.ChatRoomNow, share func()) {
	// The head's own row, CardRoomTools.tsx · RoomMembers: five coins 4 apart, then +n.
	// The sheet's coin (p7RoomAvatar: its presence dot and its 1px initials) rather than the
	// device rows' (p6RoomCoin, which P6 draws uncropped and without the dot).
	if len(room.Members) > 0 {
		ui.Row(c).Gap(4).AlignItems(ui.Center).Margin(0, 4, 0, 0).Children(func() {
			for i, m := range room.Members {
				if i == 5 {
					ui.Text(c, "+"+itoa(len(room.Members)-5)).Font(k.mono()).FontSize(10).TextColor(k.Muted)
					break
				}
				p7RoomAvatar(c, k, m.Username, 24, m.Username == room.Owner, contains(room.Present, m.Username))
			}
		})
	}
	if share != nil {
		p6LookCorner(c, k, "SHARE", "Share this room", 1, share).Height(28)
	}
}
