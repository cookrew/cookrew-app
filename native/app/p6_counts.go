package app

import (
	"fmt"
	"math"

	"github.com/egoist/mygo/ui"
)

// The crew head's counts as Chrome lays them out (zoom.css · .zv-grp .zv-tot,
// page-parts.tsx · Counts, PAGE_GLYPH / NOTE_GLYPH). The head lives inside
// .zv-scene, which the camera scales (0.9897 at the agents stop of the parity
// fixture), so every length below is a CSS length times S and the parts fall
// on fractional pixels: the glyphs are 11·S wide, not 11. MyGo would snap a
// row of elements to whole pixels and rasterise the 12-unit SVG at its own
// size; here the hairline and the glyphs are painted as paths at Chrome's
// places, and each number is carried to its own fractional spot.
//
// In the group's CSS px from its origin (gx, gy): the seal takes 24 in the flow,
// 8, the name's button (its text and 4), 8, the counts' 4 of margin; then
// .zv-tot: a 1 border-left, 10 of padding, 19 high (the group is 24, centred),
// 4 of padding over 11 of content; in it a span per count, its glyph 11, 3, its
// number at 11px (6.6 and 0.66 of tracking), 8 to the next.

// p6TotGeom is where .zv-tot's parts land on screen.
type p6TotGeom struct {
	x, y, h float64 // the border's left edge and its box (screen px)
	glyphs  []p6TotPart
}

type p6TotPart struct {
	x, y, size float64
	note       bool
	n          int
}

// p6TotLayout lays the counts out from the group's origin at scale S, after a name nameW wide (CSS px, its button).
func p6TotLayout(gx, gy, S, nameW float64, n FleetCounts) p6TotGeom {
	left := 24 + 8 + nameW + 8 + 4
	g := p6TotGeom{x: gx + S*left, y: gy + S*2.5, h: S * 19}
	at := left + 1 + 10
	for _, part := range []struct {
		note bool
		n    int
	}{{false, n.Browsers}, {true, n.Notes}} {
		if part.n == 0 {
			continue
		}
		g.glyphs = append(g.glyphs, p6TotPart{x: gx + S*at, y: gy + S*(2.5+4), size: S * 11, note: part.note, n: part.n})
		digits := float64(len(fmt.Sprint(part.n)))
		at += 11 + 3 + digits*(6.6+0.66) + 8
	}
	return g
}

// p6NameButtonW is .zv-workspace-name's width in CSS px: its capitals at 11px
// mono tracked 0.14em (Chrome counts the last letter's tracking too), and 4.
func p6NameButtonW(c *ui.Context, k Ink, name string) float64 {
	w, _ := c.MeasureText(0, ui.Span{Text: k.caps(name), Font: k.mono(), Size: 11})
	return float64(w) + float64(len([]rune(name)))*11*0.14 + 4
}

// p6GlyphPath is PAGE_GLYPH or NOTE_GLYPH (a 12-unit viewBox) at (x, y), size wide.
func p6GlyphPath(note bool, x, y, size float32) *ui.Path {
	u := size / 12
	X := func(v float32) float32 { return x + v*u }
	Y := func(v float32) float32 { return y + v*u }
	p := new(ui.Path)
	if !note {
		p4RoundRect(p, X(1), Y(1.5), 10*u, 9*u, 1.2*u)
		p.MoveTo(X(1), Y(4)).LineTo(X(11), Y(4))
	} else {
		p.MoveTo(X(2), Y(1)).LineTo(X(7.5), Y(1)).LineTo(X(10), Y(3.5)).LineTo(X(10), Y(11)).LineTo(X(2), Y(11)).Close()
		p.MoveTo(X(7.5), Y(1)).LineTo(X(7.5), Y(3.5)).LineTo(X(10), Y(3.5))
		p.MoveTo(X(4), Y(6)).LineTo(X(8), Y(6))
		p.MoveTo(X(4), Y(8)).LineTo(X(7), Y(8))
	}
	return p.Cap(ui.RoundCap).Join(ui.RoundJoin)
}

// p6Baseline is where Chrome sets a line of mono in a line box at top, lh CSS px
// tall, at scale S: Blink rounds the font's ascent and descent to whole pixels
// (JetBrains Mono: 1.02 and 0.3 em) before it centres them in the line, and Skia
// puts the baseline on a whole device row.
func p6Baseline(top, lh, size, S, scale float64) float64 {
	asc, desc := math.Round(1.02*size), math.Round(0.3*size)
	y := top + S*((lh-(asc+desc))/2+asc)
	return math.Round(y*scale) / scale
}

// p6PaintMono paints s at x (its left, screen px) on baseline y, size px each
// letter advance apart (the mono's 0.6 em and the tracking): letter by letter,
// as tracking is not a shaping feature here.
func p6PaintMono(p *ui.Painter, s string, x, y, size, advance float64, col ui.Color) {
	for i, r := range []rune(s) {
		l := ui.ShapeText(string(r), ui.Font{Family: Mono, Size: float32(size)}, 0)
		lines := l.Lines()
		if len(lines) == 0 {
			continue
		}
		p.TextLayout(l, float32(x+float64(i)*advance), float32(y)-lines[0].Baseline, col)
	}
}

// p6HeadTail draws the group's name (.zv-workspace-name) and its counts
// (.zv-tot) from the group's origin (gx, gy) in the stage at scale S, on one
// paint, at the places Chrome gives them; the seal is the row's (seatHeadWith).
func (s *Store) p6HeadTail(c *ui.Context, k Ink, ws *FleetWorkspace, gx, gy float64, K cam) {
	S := K.S
	// The border-left: at scale 1 Chrome pixel-snaps the box (its edges rounded) and the 1 px rule is
	// whole, in --zv-hair-2; scaled, it is not snapped and comes out lighter (Skia's coverage of a
	// scaled border; measured at 0.99 and 0.87). Text and the svg keep their exact places either way.
	plain := math.Abs(S-1) < 1e-9
	ruleInk := k.Ink.Alpha(0.09)
	if plain {
		ruleInk = k.Hair2
	}
	g := p6TotLayout(gx, gy, S, p6NameButtonW(c, k, ws.Name), ws.Counts)
	last := g.x + S*(1+10)
	if n := len(g.glyphs); n > 0 {
		last = g.glyphs[n-1].x + S*20
	}
	bx, by := math.Floor(gx), math.Floor(gy)
	name := Caps(ws.Name)
	ui.Box(c).Absolute().Left(float32(bx)).Top(float32(by)).Size(float32(math.Ceil(last-bx)+2), float32(math.Ceil(S*24)+2)).
		HitTest(p6NoHit).Label(name).Draw(func(p *ui.Painter, r ui.Rect) { // named as it reads, in capitals
		ox, oy := float64(r.X)-bx, float64(r.Y)-by // the stage's place in the window
		sc := float64(p.Scale())
		// The name: its button 2 in from the seal's 24 and the 8 after it, 11 px tracked 0.14em, in the ink.
		lineTop := gy + oy + S*(2.5+4)
		p6PaintMono(p, name, gx+ox+S*(24+8+2), p6Baseline(lineTop, 11, 11, S, sc), S*11, S*11*(0.6+0.14), k.Ink)
		// The border, as Chrome puts a scaled 1 px rule: whole on the device column after its edge, a lighter ink.
		var rule ui.Path
		hx := float32(math.Ceil(g.x + ox))
		top, bot := float32(g.y+oy)+0.7, float32(g.y+oy+g.h)-0.2
		if plain { // a layout box's edges, on whole pixels
			top, bot = float32(math.Round(g.y+oy)), float32(math.Round(g.y+oy+g.h))
		}
		rule.MoveTo(hx, top).LineTo(hx+1, top).LineTo(hx+1, bot).LineTo(hx, bot).Close()
		p.FillPath(&rule, ruleInk)
		for _, part := range g.glyphs {
			x, y := float32(part.x+ox+p6GlyphDX), float32(part.y+oy+p6GlyphDY)
			p.StrokePath(p6GlyphPath(part.note, x, y, float32(part.size)), float32(p6GlyphW)*1.3*float32(part.size)/12, k.InkSoft)
			// Its number: 3 after the glyph, on the line's baseline.
			p6PaintMono(p, fmt.Sprint(part.n), part.x+ox+part.size+S*3, p6Baseline(part.y+oy, 11, 11, S, sc), S*11, S*11*0.66, k.InkSoft)
		}
	})
}

// The glyphs against Chrome's raster of the 11·S svg (fitted on two scales, TestP6HeadCountsParity):
// MyGo's coverage sits them a little up and left of Skia's, and inks a stroke of this width about 7%
// heavier (the glyphs' ink, measured), so the stroke is drawn 0.9.
const p6GlyphDX, p6GlyphDY, p6GlyphW = 0.2, 0.4, 0.9
