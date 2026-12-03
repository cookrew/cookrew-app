package app

import (
	"fmt"
	"strings"
	"sync"
	"sync/atomic"

	"github.com/egoist/mygo/ui"
)

// THE BAR AS THE WINDOW'S TITLE BAR, ON WINDOWS (W4, native/WINDOWS-W4.md).
//
// The Electron build's window is frameless on Windows: titleBarStyle
// 'hiddenInset' takes the frame away there (it only insets the traffic lights
// on a Mac), so the bar at the top is the title bar, dragged from wherever
// nothing else takes the press (styles.css · .cr-header), and the Co stands at
// the front (Header.tsx · hasTrafficLights is false). It has no caption
// buttons at all, which is the Electron window's bug on Windows (W4's survey).
//
// The MyGo window keeps that shape with a hidden title bar whose own buttons
// are hidden (main · windowOptions): the bar is still the title bar, and the
// three buttons are drawn here, Windows 11's, over its right end. They take
// 138 DIPs — three of 46, as Windows draws them — and everything the bar draws
// on the right moves left by that room. The buttons are elements of the view,
// so they carry accessible names (Minimize, Maximize or Restore, Close) and
// scale with the window's DPI as every element does; the maximize one is
// marked MaximizeButton, which is how MyGo puts Windows 11's snap layouts over
// a button the view draws (internal/windows/titlebar.go · SetMaximizeButton).
//
// The bar drags the window and a double click on it maximizes (ui's
// DragWindow); a right click opens the window's system menu (Move, Size,
// Minimize, Maximize, Close), the menu of its icon on Windows; and the Co
// opens the app's menu, which on Windows is a popup under it (mygo has no menu
// bar there, docs/menus.md).

// Windows 11's caption buttons are 46 DIPs wide and as tall as the title bar,
// with 10 DIP glyphs. The bar's last row is its rule, which the buttons leave
// showing, as Windows leaves the window's edge.
const (
	p7CaptionButtonW = 46
	p7CaptionH       = HeaderH - 1
	p7CaptionRoom    = p7CaptionButtonW * 3
)

// WinChrome is the window's part where the bar is its title bar: what the
// bar's buttons and its menus do in the window, and what the window tells the
// bar back.
type WinChrome struct {
	Minimize   func() // the window's minimize
	Maximize   func() // maximize, or restore while maximized
	Close      func() // the window's close, through its OnClose and the app's quit
	FullScreen func()
	// Menu shows the app's menu with its top-left corner at x, y, in the
	// window's DIPs: under the Co, or under the bar for F10.
	Menu func(x, y float32)
	// SystemMenu shows the window's system menu at x, y, as a right click on
	// a title bar does.
	SystemMenu func(x, y float32)
	// Maximized reports the window's state now, for the middle button's glyph.
	Maximized func() bool
	// Dark tells the window the bar's skin turned dark or light: Windows'
	// border and its system menus follow it (the dark title bar).
	Dark func(dark bool)

	// textFocus is whether the focus takes text, as of the last frame: a lone
	// F10 must not open the menu over a terminal or a field (W4's rule).
	textFocus      atomic.Bool
	full           atomic.Bool
	told, toldDark bool
}

// TextFocus reports whether the focus took text as of the last frame.
func (w *WinChrome) TextFocus() bool { return w.textFocus.Load() }

// SetFullScreen records the window's full screen, where it draws no buttons:
// the bar's room goes with them.
func (w *WinChrome) SetFullScreen(v bool) { w.full.Store(v) }

// FullScreenNow reports the full screen SetFullScreen recorded.
func (w *WinChrome) FullScreenNow() bool { return w.full.Load() }

// p7Bar is the room the window's buttons take over the bar, 0 where the
// window has a title bar of its own (a Mac, a guest, full screen).
func (s *Store) p7Bar() float32 {
	w := s.WinChrome
	if w == nil || s.p6.guestIn || w.FullScreenNow() {
		return 0
	}
	return p7CaptionRoom
}

// p7ChromeFrame tells the window what this frame's skin and focus make of it:
// the border and the system's menus dark or light, and whether the focus takes
// text (the lone F10 rule). A window call, made off the frame that found the
// change.
func (s *Store) p7ChromeFrame(c *ui.Context, k Ink) {
	w := s.WinChrome
	if w == nil {
		return
	}
	w.textFocus.Store(c.FocusTakesText())
	if w.Dark != nil && (!w.told || w.toldDark != k.Dark) {
		w.told, w.toldDark = true, k.Dark
		go w.Dark(k.Dark)
	}
}

// p7BarMark is the Co at the front of the bar (header.css · .cr-mark): on
// Windows also the button of the app's menu, under it at its left.
func (s *Store) p7BarMark(c *ui.Context, k Ink) {
	mark := ui.Icon(c, IconOf("mark")).Size(20, 25).TextColor(k.Ink)
	w := s.WinChrome
	if w == nil || w.Menu == nil {
		At(mark, 16, 11.5)
		return
	}
	// The press takes the bar's height around the mark, so the drag region
	// does not take a press meant for it.
	At(ui.Box(c).Size(36, HeaderH-1).Role(ui.RoleButton).Label("Cookrew menu").Tooltip("Menu (F10)").OnClick(func() {
		w.Menu(8, HeaderH-1)
	}).Children(func() {
		At(mark, 8, 11.5)
	}), 8, 0)
}

// p7CaptionButtons draws the window's three buttons over the bar's right end,
// above everything the view draws (a sheet's dimming included): a window's
// buttons stay where they are whatever the page shows.
func (s *Store) p7CaptionButtons(c *ui.Context, k Ink, ww float32) {
	w := s.WinChrome
	if s.p7Bar() == 0 || w == nil {
		return
	}
	ink := ui.RGBA(0, 0, 0, 0xE4/255.0) // Windows' text color, light
	if k.Dark {
		ink = ui.RGBA(0xFF, 0xFF, 0xFF, 1)
	}
	if !c.WindowActive() {
		ink.A = 0x72
	}
	maximized := w.Maximized != nil && w.Maximized()
	ui.Row(c).Absolute().Right(0).Top(0).Size(p7CaptionRoom, p7CaptionH).ZIndex(500).Children(func() {
		s.p7CaptionButton(c, "Minimize", "min", ink, false, w.Minimize)
		if maximized {
			s.p7CaptionButton(c, "Restore", "restore", ink, false, w.Maximize).MaximizeButton()
		} else {
			s.p7CaptionButton(c, "Maximize", "max", ink, false, w.Maximize).MaximizeButton()
		}
		s.p7CaptionButton(c, "Close", "close", ink, true, w.Close)
	})
}

// p7CaptionButton is one of them: Windows 11's colors — the glyph in the
// window's text color, fainter while the window is inactive; on hover and
// press a backplate of the glyph's color at 10% and 20%, or red behind a white
// glyph for close.
func (s *Store) p7CaptionButton(c *ui.Context, label, glyph string, ink ui.Color, close bool, fn func()) ui.Element {
	b := ui.Box(c).Size(p7CaptionButtonW, p7CaptionH).Role(ui.RoleButton).Label(label).Tooltip(label).OnClick(func() {
		if fn != nil {
			fn()
		}
	})
	hot, down := b.Hovered(), b.Pressed()
	back, fore := ui.Transparent, ink
	white := ui.RGBA(0xFF, 0xFF, 0xFF, 1)
	switch {
	case close && hot && down:
		back, fore = ui.RGBA(0xC4, 0x2B, 0x1C, 0xCC/255.0), white
	case close && hot:
		back, fore = ui.RGBA(0xC4, 0x2B, 0x1C, 1), white
	case hot && down:
		back = ink
		back.A = 0x33
	case hot:
		back = ink
		back.A = 0x1A
	}
	if back.A > 0 {
		b.Background(back)
	}
	b.Children(func() {
		At(ui.Image(c, p7GlyphSVG(glyph, fore)), float64((p7CaptionButtonW-10)/2), float64((p7CaptionH-10)/2))
	})
	return b
}

// The glyphs, on a 10×10 grid as Windows draws them at 100%: a line for
// minimize, a frame for maximize, two frames for restore, a cross for close.
var p7Glyphs = map[string]string{
	"min":     `<rect x="0" y="4.5" width="10" height="1"/>`,
	"max":     `<rect x="0.5" y="0.5" width="9" height="9" fill="none" stroke-width="1"/>`,
	"restore": `<rect x="0.5" y="2.5" width="7" height="7" fill="none" stroke-width="1"/><path d="M2.5 2.5V0.5H9.5V7.5H7.5" fill="none" stroke-width="1"/>`,
	"close":   `<path d="M0.5 0.5L9.5 9.5M9.5 0.5L0.5 9.5" stroke-width="1"/>`,
}

var (
	p7GlyphMu    sync.Mutex
	p7GlyphCache = map[string]*ui.SVG{}
)

// p7GlyphSVG is one of the glyphs in a color: an icon paints its shapes as a
// mask, which fills a glyph made of strokes instead, so it is an image with
// the color in it (as Glyph does).
func p7GlyphSVG(name string, col ui.Color) *ui.SVG {
	key := fmt.Sprintf("%s/%02x%02x%02x%02x", name, col.R, col.G, col.B, col.A)
	p7GlyphMu.Lock()
	defer p7GlyphMu.Unlock()
	if g, ok := p7GlyphCache[key]; ok {
		return g
	}
	hex := fmt.Sprintf("#%02x%02x%02x", col.R, col.G, col.B)
	src := `<svg viewBox="0 0 10 10" xmlns="http://www.w3.org/2000/svg"><g fill="` + hex + `" stroke="` + hex + `">` + p7Glyphs[name] + `</g></svg>`
	if col.A < 255 {
		src = strings.Replace(src, "<svg ", fmt.Sprintf(`<svg opacity="%.3f" `, float32(col.A)/255), 1)
	}
	g := ui.MustParseSVG([]byte(src))
	p7GlyphCache[key] = g
	return g
}
