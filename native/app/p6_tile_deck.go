package app

import (
	"math"

	"github.com/egoist/mygo/ui"
)

// A workspace tile's deck (WorkspaceTile.tsx · Fan, Thumb, sheetPose;
// workspace-tile.css · .dm-bag, .dm-page): the things it holds, newest in
// front, fanned in a bag 14% in from the folder's sides, from 12 under its top
// to 12 past its foot, each sheet turned about its foot's middle. Sizes are the
// tile's 260 wide drawing's, times f.

// p6DeckDepths are how many a deck must hold for each sheet more behind its front (DECK_DEPTHS).
var p6DeckDepths = []int{1, 2, 6, 30}

// p6DeckDepth is deckDepth: how many sheets stand in the bag at rest.
func p6DeckDepth(total int) int {
	n := 0
	for _, d := range p6DeckDepths {
		if total >= d {
			n++
		}
	}
	return n
}

// p6Look is lookOf: a browser's sketch chosen by its id (its code units' sum mod 3).
func p6Look(id string) string {
	sum := 0
	for _, u := range utf16Units(id) {
		sum += int(u)
	}
	switch sum % 3 {
	case 0:
		return "dash"
	case 1:
		return "code"
	}
	return "doc"
}

// utf16Units is a string's UTF-16 code units, as JavaScript's charCodeAt reads them.
func utf16Units(s string) []uint16 {
	var out []uint16
	for _, r := range s {
		if r >= 0x10000 {
			r -= 0x10000
			out = append(out, uint16(0xD800+(r>>10)), uint16(0xDC00+(r&0x3FF)))
			continue
		}
		out = append(out, uint16(r))
	}
	return out
}

// p6SheetPose is sheetPose: the sheet offset sheets from the front (fractions
// while the deck moves), its shift (percent of its width, then px), turn
// (degrees) and opacity. Behind the front they stack up and right; a sheet
// paged past (offset < 0) leaves to the left, turning, fading late.
func p6SheetPose(offset float64, depth int) (pct, x, y, rot, opacity float64) {
	opacity = 1
	if offset < 0 {
		leaving := math.Min(1.2, -offset)
		pct = -leaving * 128
		y = leaving * 4
		rot = -1.5 - leaving*9
		if leaving >= 0.55 {
			opacity = math.Max(0, 1-(leaving-0.55)/0.45)
		}
		return
	}
	back := float64(max(0, depth-1))
	behind := math.Min(offset, back)
	x, y = behind*7, behind*-5
	if behind < 1 {
		rot = -1.5 + behind*3.7
	} else {
		rot = behind * 2.2
	}
	if offset > back {
		entering := math.Min(1, offset-back)
		x += entering * 7
		y -= entering * 5
		rot += entering * 2.2
		opacity = 1 - entering
	}
	return
}

// p6TileDeck is what a tile's deck shows, newest first: the open workspace's
// own browsers and notes from its canvas (zoom-model.ts · openMark.deck), any
// other's from its feed (fleet-compose.ts · deckOf: its newest, its first note,
// then what it lists, last first).
func (s *Store) p6TileDeck(ws *FleetWorkspace) []FleetAttachment {
	if front := s.frontWorkspace(); front != nil && front.ID == ws.ID && s.Workspace != nil {
		_, things := itemsOf(ws, s.canvasOrder(ws))
		order := s.canvasOrder(ws)
		var out []FleetAttachment
		for i := len(order) - 1; i >= 0; i-- {
			if t, ok := things[order[i]]; ok && (t.Kind == "browser" || t.Kind == "note") {
				out = append(out, t.FleetAttachment)
			}
		}
		return out
	}
	return fleetDeck(ws)
}

// fleetDeck is fleet-compose.ts · deckOf: what a workspace's feed lists, the
// newest first, then its last note, then the rest last first, each once.
func fleetDeck(ws *FleetWorkspace) []FleetAttachment {
	var listed []FleetAttachment
	for _, a := range ws.Agents {
		listed = append(listed, a.Attachments...)
	}
	listed = append(listed, ws.Loose...)
	for i, j := 0, len(listed)-1; i < j; i, j = i+1, j-1 {
		listed[i], listed[j] = listed[j], listed[i]
	}
	var order []FleetAttachment
	if ws.Newest != nil {
		order = append(order, *ws.Newest)
	}
	for _, a := range listed {
		if a.Kind == "note" {
			order = append(order, a)
			break
		}
	}
	order = append(order, listed...)
	seen := map[string]bool{}
	var out []FleetAttachment
	for _, a := range order {
		if !seen[a.ID] {
			seen[a.ID] = true
			out = append(out, a)
		}
	}
	return out
}

// p6Deck draws the bag (Fan) in a fan view w × h (stage px) at the tile's scale f,
// the deck standing at position (sheets): at rest 14% in from the sides, 12 under
// its top to 12 past its foot; opened (.dm-fan.open .dm-bag) 10 in, 24 from the
// right, 20 down, 10 up from the foot.
func (s *Store) p6Deck(c *ui.Context, k Ink, items []FleetAttachment, position float64, open bool, w, h, f float32) {
	L := func(v float32) float32 { return v * f }
	depth := max(1, p6DeckDepth(len(items)))
	base := int(math.Floor(position))
	first := max(0, base-1)
	last := min(len(items), base+depth+1)
	bx, bw, by, bh := w*0.14, w*0.72, L(12), h
	if open {
		bx, bw, by, bh = L(10), w-L(34), L(20), h-L(30)
	}
	type sheet struct {
		i   int
		off float64
	}
	var shown []sheet
	for i := first; i < last; i++ {
		shown = append(shown, sheet{i, float64(i) - position})
	}
	// Back to front: the zIndex is 100 − offset·10, so the lowest offset is drawn last.
	for j := len(shown) - 1; j >= 0; j-- {
		sh := shown[j]
		pct, x, y, rot, op := p6SheetPose(sh.off, depth)
		if op <= 0 {
			continue
		}
		front := math.Abs(sh.off) < 0.5
		t := items[sh.i]
		sheet := ui.Box(c).Absolute().Left(bx+bw*float32(pct)/100+L(float32(x))).Top(by+L(float32(y))).Size(bw, bh).
			TransformOrigin(0.5, 1).Rotate(float32(rot)).Opacity(float32(op)).
			Shadow(0, L(1), L(2), 0, k.shadow(k.Shadow)).HitTest(p6NoHit).Key("sheet-" + t.ID)
		if front {
			// The sheet painted in front says so (.dm-bag-sheet.front): what a press on the open fan opens.
			sheet.Label("In front: " + t.Title)
		}
		sheet.Children(func() { s.p6Page(c, k, t, front, open, bw, bh, f) })
	}
}

// p6Page is one sheet (Thumb, or Shot for the front browser with a picture):
// a note's page with its corner cut, or a browser's bar over its sketch.
func (s *Store) p6Page(c *ui.Context, k Ink, t FleetAttachment, front, open bool, w, h, f float32) {
	L := func(v float32) float32 { return v * f }
	// .dm-fan.open: a taller bar, bigger words, thicker lines, more room between them.
	barH, barSz, lineH, gap, padY, padX, block := L(15), L(8), L(4), L(5), L(8), L(10), L(40)
	if open {
		barH, barSz, lineH, gap, padY, padX, block = L(20), L(10), L(6), L(8), L(12), L(14), L(34)
	}
	page := ui.Column(c).Size(w, h).Background(k.Card).Radius(k.R(L(6)), k.R(L(6)), 0, 0).InsetShadow(0, 0, 0, 1, k.Hair2).Clip()
	if t.Kind == "note" {
		page.Padding(L(10)).Gap(L(5)).Children(func() {
			ui.Text(c, t.Title).Font(k.face()).FontSize(L(10)).FontWeight(600).LineHeight(1.3).TextColor(k.Ink).SingleLine().Width(w - L(20))
			for _, pct := range []float32{1, 1, 0.62} {
				ui.Box(c).Size((w-L(20))*pct, L(4)).Radius(k.R(L(2))).Background(k.Hair2)
			}
		})
		// clip-path: the top right corner cut 14 along each edge, the paper under it showing.
		ui.Box(c).Absolute().Left(w-L(14)).Top(0).Size(L(14), L(14)).HitTest(p6NoHit).Draw(func(p *ui.Painter, r ui.Rect) {
			var path ui.Path
			path.MoveTo(r.X, r.Y).LineTo(r.X+r.W, r.Y).LineTo(r.X+r.W, r.Y+r.H).Close()
			p.FillPath(&path, k.Paper2)
		})
		return
	}
	tint := k.tintFill(t.ID)
	page.Children(func() {
		ui.Row(c).Height(barH).Padding(0, L(6)).Gap(L(5)).AlignItems(ui.Center).Background(k.Paper2).
			BorderWidth(0, 0, 1, 0).BorderColor(k.Hair).Children(func() {
			// .dm-bar i is 7 round, but .dm-page i (later, as specific) makes it 4 tall at radius 2: a pill.
			ui.Box(c).Size(L(7), L(4)).Radius(k.R(L(2))).Background(tint)
			host := t.Title
			if t.Host != nil && *t.Host != "" {
				host = *t.Host
			}
			// A sheet behind the front keeps its bar, not its words (.dm-bag-sheet:not(.front) span).
			if front {
				ui.Text(c, host).Font(Mono).FontSize(barSz).LineHeight(1).TextColor(k.InkSoft).NoWrap()
			}
		})
		if front {
			if img := s.m17ShotOf(t.ID); img != nil {
				// workspace-tile.css · .dm-shot: the rest of the page under its bar, covered from the top.
				ui.Image(c, img).FillWidth().Grow(1).Fit(ui.Cover).ObjectPosition(0.5, 0)
				return
			}
		}
		inner := w - 2*padX
		bar := func(width, height float32) ui.Element {
			return ui.Box(c).Size(width, height).Radius(k.R(L(3))).Background(tint).Opacity(0.85)
		}
		line := func(width float32) ui.Element {
			return ui.Box(c).Size(width, lineH).Radius(k.R(L(2))).Background(k.Hair2)
		}
		switch p6Look(t.ID) {
		case "code":
			ui.Column(c).Padding(padY, padX).Gap(gap).Children(func() {
				bar(inner*0.45, L(10))
				for i, pct := range []float32{0.9, 0.7, 0.84, 0.4, 0.76, 0.62} {
					el := line(inner * pct)
					if i%3 != 0 {
						el.Margin(0, 0, 0, L(12))
					}
				}
			})
		case "dash":
			ui.Column(c).Padding(padY, padX).Gap(gap).Children(func() {
				bar(inner, map[bool]float32{false: L(18), true: L(34)}[open])
				cell := (inner - 2*gap) / 3
				ui.Row(c).Gap(gap).Children(func() {
					for range 3 {
						ui.Box(c).Size(cell, block).Radius(k.R(L(3))).Background(k.Hair2)
					}
				})
				line(inner)
				line(inner)
			})
		default:
			ui.Column(c).Padding(padY, padX).Gap(gap).Children(func() {
				bar(inner, block)
				for _, pct := range []float32{1, 1, 0.7, 1, 0.55} {
					line(inner * pct)
				}
			})
		}
	})
}
