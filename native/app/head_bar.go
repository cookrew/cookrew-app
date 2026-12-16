package app

import "github.com/egoist/mygo/ui"

// The card's head toolbar (owner 12-16: 「按钮还是有点分散，按照现代软件设计重新排一下」).
// A head reads as modern desktop software's: who it is at the left, and every control in
// one toolbar at the right, in two groups of one look:
//
//	[face] Name                    [holders] [ view actions ] [ ‹ ⤢ × ]
//
// the view's own actions (the look, the pin, a page's full screen, ⋯) in one pill, then the
// window's keys (back, the whole stage, close) in the other, the owner's three side by side
// (L194). Both full views draw it on the same row, so moving between an agent and an
// artifact moves nothing.

// barGap is the room between the toolbar's groups, and between it and what stands left of it.
const barGap = 6

// barTool is one control of the actions pill: its width and how it draws.
type barTool struct {
	w    float64
	draw func()
}

// keyTool is a round key in the actions pill.
func keyTool(c *ui.Context, k Ink, key cardKey) barTool {
	return barTool{w: fullKeyD, draw: func() { cardKeyEl(c, k, key) }}
}

// actionsW is the actions pill's width: its tools, 2 between, 2 inside each side.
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
		w += barGap + a
	}
	return w
}

// headBar draws the toolbar at the head's right, centred on cy: the actions pill, then the
// window's keys. It returns the bar's left in the card (sw wide).
func headBar(c *ui.Context, k Ink, tools []barTool, keys []cardKey, sw, cy float64) float64 {
	x := fullCardKeys(c, k, keys, sw, cy)
	a := actionsW(tools)
	if a == 0 {
		return x
	}
	x -= barGap + a
	At(ui.Row(c.Key("full-actions")).Height(fullKeyD+4).Padding(2).Gap(2).AlignItems(ui.Center).Radius(k.R(999)).
		Background(k.Card).InsetShadow(0, 0, 0, 1, k.Hair2).Children(func() {
		for _, t := range tools {
			t.draw()
		}
	}), x, cy-float64(fullKeyD+4)/2)
	return x
}

// lookSegW is one segment of the look's control.
const lookSegW = 42.0

// looks is the transcript's looks in the control's order.
var looks = []string{LookChat, LookLog, LookLive}

// lookTool is the agent's look as a segmented control (chat · log · live): all three in sight,
// the one showing filled, rather than a toggle that names one and cycles. Live keeps the seal.
func (s *Store) lookTool(c *ui.Context, k Ink, a *FleetAgent) barTool {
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

// pinTool is an artifact's pin, round in the actions pill.
func (s *Store) pinTool(c *ui.Context, k Ink, id, title string) barTool {
	return barTool{w: fullKeyD, draw: func() {
		s.pinButton(c, k, "item-pin-"+id, id, title).Size(fullKeyD, fullKeyD).Radius(k.R(fullKeyD / 2))
	}}
}

// itemTools is an artifact's view actions: its pin, a page's own full screen (the page alone,
// its glyph not the card's ⤢, which gives the card the whole stage), and ⋯.
func (s *Store) itemTools(c *ui.Context, k Ink, t thing, page Card) []barTool {
	tools := []barTool{s.pinTool(c, k, t.ID, t.Title)}
	if t.Kind == "browser" {
		tools = append(tools, keyTool(c, k, cardKey{id: "browser-Full screen", label: "Full screen", glyph: keyGlyph("fullscreen"),
			do: func() { s.chromeFor(page).full = true }}))
	}
	return append(tools, s.moreTool(c, k, "item-more", t.Title))
}

// fullCardItemHead is an artifact's head on the card: the agent's (g), so both heads are one
// height, their faces one size in one place, and their toolbars on one row.
func fullCardItemHead(g fullGeo) p6ItemHead {
	mid := float64(g.toolY) + float64(g.toolH)/2 // the tools' row, where the toolbar is centred
	return p6ItemHead{
		face: [2]float64{float64(g.faceX), float64(g.faceY)}, faceD: float64(g.face),
		who: [2]float64{float64(g.whoX), float64(g.whoY)}, title: float64(g.title), line: float64(g.state),
		owner: [2]float64{68, mid - 13}, del: [2]float64{32, mid - 11}, rule: float64(g.rule),
	}
}
