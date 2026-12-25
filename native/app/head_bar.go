package app

import "github.com/egoist/mygo/ui"

// The card's head toolbar (owner 12-16: the keys were scattered, lay them out as modern software
// does; 12-20: the two groups as one). A head reads as modern desktop software's: who it is at the
// left, and every control in ONE pill at the right, two groups split by a hairline:
//
//	[face] Name                    [holders] [ view actions │ ‹ ⤢ × ]
//
// the view's own actions (an agent's look and ⋯, an artifact's pin), then the window's keys: an
// agent's back, expand and close, the owner's three side by side (L194); an artifact's back,
// full screen and remove (owner 12-20). Both kinds of card draw it on the same row of the one
// window (card_window.go), so an agent's and an artifact's stand alike side by side.

// barGap is the room between the toolbar and what stands left of it.
const barGap = 6

// barSplit is the hairline between the pill's groups, with its margins and the pill's gaps round it.
const barSplit = 11.0

// barTool is one control of the actions group: its width and how it draws.
type barTool struct {
	w    float64
	draw func()
}

// keyTool is a round key in the actions group.
func keyTool(c *ui.Context, k Ink, key cardKey) barTool {
	return barTool{w: fullKeyD, draw: func() { cardKeyEl(c, k, key) }}
}

// actionsW is the actions group's width standing alone in a pill: its tools, 2 between, 2 inside each side.
func actionsW(tools []barTool) float64 {
	if len(tools) == 0 {
		return 0
	}
	w := 4 + 2*float64(len(tools)-1)
	for _, t := range tools {
		w += t.w
	}
	return w
}

// headBarW is the whole toolbar's room from the card's right edge.
func headBarW(tools []barTool, keys int) float64 {
	w := cardKeysW(keys) + fullKeysIn
	if a := actionsW(tools); a > 0 {
		w += a - 4 + barSplit
	}
	return w
}

// headBar draws the toolbar at the head's right, centred on cy: one pill, the actions, a hairline,
// the window's keys. It returns the bar's left in the card (sw wide).
func headBar(c *ui.Context, k Ink, tools []barTool, keys []cardKey, sw, cy float64) float64 {
	x := sw - headBarW(tools, len(keys))
	At(ui.Row(c.Key("full-toolbar")).Height(fullKeyD+4).Padding(2).Gap(2).AlignItems(ui.Center).Radius(k.R(999)).
		Background(k.Card).InsetShadow(0, 0, 0, 1, k.Hair2).Children(func() {
		if len(tools) > 0 {
			ui.Row(c.Key("full-actions")).Height(fullKeyD).Gap(2).AlignItems(ui.Center).Children(func() {
				for _, t := range tools {
					t.draw()
				}
			})
			ui.Box(c).Size(1, 16).Margin(0, 3).Background(k.Hair2)
		}
		ui.Row(c.Key("full-keys")).Height(fullKeyD).Gap(2).AlignItems(ui.Center).Children(func() {
			for _, key := range keys {
				cardKeyEl(c, k, key)
			}
		})
	}), x, cy-float64(fullKeyD+4)/2)
	return x
}

// lookSegW is one segment of the look's control.
const lookSegW = 42.0

// fullHeadNarrowW is the card's width under which an agent's head is the narrow one: beside an
// artifact's card (artifact_pane.go) the toolbar would leave the name no room, so the look is
// one segment there and the state word stands under the name.
const fullHeadNarrowW = 520.0

// looks is the transcript's looks in the control's order.
var looks = []string{LookChat, LookLog, LookLive}

// lookTool is the agent's look as a segmented control (chat · log · live): all three in sight,
// the one showing filled, rather than a toggle that names one and cycles. Live keeps the seal.
// A narrow card (compact) has room for one segment: the look showing, and a press shows the next.
func (s *Store) lookTool(c *ui.Context, k Ink, a *FleetAgent, compact bool) barTool {
	if compact {
		return barTool{w: lookSegW, draw: func() {
			now := s.lookOf(a)
			fg := k.Ink
			if now == LookLive {
				fg = k.Seal
			}
			words := "Showing " + now + " — switch to " + nextLook(now)
			seg := ui.Box(c).Size(lookSegW, fullKeyD).Radius(k.R(fullKeyD/2)).AlignItems(ui.Center).Justify(ui.Center).
				Background(k.Paper2).InsetShadow(0, 0, 0, 1, k.Hair2).Key("full-look").Label(words).Tooltip(words).Children(func() {
				ui.Text(c, lookLabel[now]).Font(Mono).FontSize(9.5).LetterSpacing(1).TextColor(fg).NoWrap().Translate(0, -1)
			})
			tapButton(seg, k.Ink, k.R(fullKeyD/2), false, func() { s.look = nextLook(now) })
		}}
	}
	return barTool{w: lookSegW * float64(len(looks)), draw: func() {
		now := s.lookOf(a)
		ui.Row(c.Key("full-looks")).Height(fullKeyD).Children(func() {
			for _, l := range looks {
				on := l == now
				fg := k.Muted
				if on {
					fg = k.Ink
					if l == LookLive {
						fg = k.Seal
					}
				}
				seg := ui.Box(c).Size(lookSegW, fullKeyD).Radius(k.R(fullKeyD / 2)).AlignItems(ui.Center).Justify(ui.Center).
					Key("full-look-" + l).Children(func() {
					ui.Text(c, lookLabel[l]).Font(Mono).FontSize(9.5).LetterSpacing(1).TextColor(fg).NoWrap().Translate(0, -1)
				})
				if on {
					seg.Background(k.Paper2).InsetShadow(0, 0, 0, 1, k.Hair2).Label("Showing " + l)
					continue
				}
				look := l
				tapButton(seg.Label("Show "+l), k.Ink, k.R(fullKeyD/2), false, func() { s.look = look })
			}
		})
	}}
}

// moreTool is the view's ⋯: the menu whose first block is the agent's or the artifact's own
// (Rename, Retire; Remove), where what is rare or destructive lives off the head.
func (s *Store) moreTool(c *ui.Context, k Ink, id, name string) barTool {
	return keyTool(c, k, cardKey{id: id, label: "More for " + name, glyph: keyGlyph("more"), do: s.openMore})
}
