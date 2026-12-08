//go:build !js && !android && !ios

package app

import (
	"math"
	"runtime"

	"github.com/egoist/mygo/plugins/terminal"
	"github.com/egoist/mygo/ui"
)

// The live look's terminal as TerminalOverlay's xterm draws it (WebglAddon):
//
//   - its cells are the font's advance floored to the device pixel and its
//     rows the line as the page measures it (a whole CSS pixel: 17 for
//     17.16), ceiled to the device pixel (addon-webgl · device.char.width =
//     floor(w·dpr), height = ceil(h·dpr)); MyGo's terminal rounds both up from
//     the font, so its columns run a pixel wide at 13px (8 for 7.8) and its
//     rows a pixel tall (18) until CellWidth and LineHeight bring them down;
//   - the theme's ground covers the cell grid alone, and the pane round it
//     is .popout-terminal's own (the card): the terminal draws transparent
//     and the body paints both under it (p2TermGround).

// p2ASCII is what the plugin shapes to find its advance (terminal/paint.go · asciiPrintable).
const p2ASCII = " !\"#$%&'()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_`abcdefghijklmnopqrstuvwxyz{|}~"

// p2Metrics is the font's advance and line in DIPs, as the plugin shapes them.
func p2Metrics(size float32) (adv, line float32) {
	f := ui.Font{Family: Mono, Size: size}
	if runtime.GOOS == "darwin" {
		f.Features = "kern=0" // the plugin sets its font unkerned on macOS (terminal/font.go · unkerned)
	}
	for _, g := range ui.Shape(p2ASCII, f) {
		adv = max(adv, g.Advance)
	}
	m := f.Metrics()
	return adv, m.Ascent + m.Descent + m.LineGap
}

// p2CellWidth is the CellWidth that makes the plugin's ceil(adv·k·s − 0.05) land on floor(adv·s).
func p2CellWidth(adv, scale float32) float32 {
	d := adv * scale
	if d <= 0 {
		return 1
	}
	return (float32(math.Floor(float64(d))) + 0.02) / d
}

// p2LineHeight is the LineHeight that makes the plugin's ceil(line·k·s − 0.05) land on round(line)·s.
func p2LineHeight(line, scale float32) float32 {
	d := line * scale
	if d <= 0 {
		return 1
	}
	return (float32(math.Round(float64(line)))*scale + 0.02) / d
}

// fitCells keeps the cell width xterm's for the scale it was last drawn at.
func (g *ghostty) fitCells() {
	if g.setup {
		return
	}
	s := g.scale
	if s <= 0 {
		s = 1
	}
	adv, line := p2Metrics(g.font)
	k, lh := p2CellWidth(adv, s), p2LineHeight(line, s)
	if k == g.cellK && lh == g.lineK {
		return
	}
	g.cellK, g.lineK = k, lh
	g.t.SetFont(terminal.Font{Family: Mono, Size: g.font, CellWidth: k, LineHeight: lh})
}

// Ground paints the pane in around and the cell grid in the theme's ground, where the plugin lays it
// (terminal/paint.go · layout and draw: the padding rounded to the pixel, the grid from the box's
// pixel-rounded corner).
func (g *ghostty) Ground(p *ui.Painter, r ui.Rect, around ui.Color) {
	p.Fill(r, around, 0)
	if g.setup {
		return
	}
	s := p.Scale()
	if s <= 0 {
		s = 1
	}
	if s != g.scale {
		g.scale = s
	}
	adv, line := p2Metrics(g.font)
	cw := float32(math.Ceil(float64(adv*g.cellK*s - 0.05)))
	ch := float32(math.Ceil(float64(line*g.lineK*s - 0.05)))
	cols, rows := g.t.Size()
	ox := (float32(math.Round(float64(r.X*s))) + float32(math.Round(float64(g.pad.X*s)))) / s
	oy := (float32(math.Round(float64(r.Y*s))) + float32(math.Round(float64(g.pad.Y*s)))) / s
	w, h := min(float32(cols)*cw/s, r.X+r.W-ox), min(float32(rows)*ch/s, r.Y+r.H-oy)
	p.Fill(ui.Rect{X: ox, Y: oy, W: w, H: h}, g.ground, 0)
}
