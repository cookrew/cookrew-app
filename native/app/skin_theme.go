package app

import "github.com/egoist/mygo/ui"

// THE SKIN IS THE THEME. MyGo's theme follows the system's appearance, and
// every text, field, menu, tooltip and scroll bar that names no color of its
// own wears it. The skin decides the paper, so on a Mac in Dark mode under a
// light skin those defaults drew near-white on cream: an agent's name on the
// board, the field's typed text, the scroll thumb. wearInk makes the frame's
// theme the skin's: its ink for text, and the light or dark controls of its
// scheme. The window's background (the material under Glass) is kept.

type skinThemeKey struct {
	base              *ui.Theme
	dark              bool
	ink, muted, paper ui.Color
}

var skinThemeMemo struct {
	key   skinThemeKey
	theme *ui.Theme
}

// wearInk makes k the frame's theme, for the root and everything built after.
// Call it once k is known, before anything is drawn with it.
func wearInk(c *ui.Context, k Ink) {
	c.SetTheme(skinTheme(c.Theme(), k))
}

// skinTheme is base worn by the skin k. The same base and skin give the same
// theme, so a frame does not allocate one.
func skinTheme(base *ui.Theme, k Ink) *ui.Theme {
	key := skinThemeKey{base: base, dark: k.Dark, ink: k.Ink, muted: k.Muted, paper: k.Paper}
	if skinThemeMemo.theme != nil && skinThemeMemo.key == key {
		return skinThemeMemo.theme
	}
	t := *base
	if k.Dark != base.Dark {
		t = schemeColors(t, k.Dark)
	}
	if k.sorbet != nil {
		t.Font = k.Face
	}
	t.Text = k.Ink
	t.TextMuted = k.Muted
	// Tooltips and toasts are the skin turned over: its ink, lettered in its
	// paper. Left zero, MyGo fills them with Text and letters them in the
	// window's Background, which is the system's: dark on dark on a light skin
	// in Dark mode (a black pill with no words).
	t.Inverse, t.InverseText = k.Ink, k.Paper
	skinThemeMemo.key, skinThemeMemo.theme = key, &t
	return &t
}

// schemeColors is t with the controls' colors of the other scheme (dark or
// light): its fonts, metrics, background and accent stay.
func schemeColors(t ui.Theme, dark bool) ui.Theme {
	s := ui.LightTheme()
	if dark {
		s = ui.DarkTheme()
	}
	t.Dark = dark
	t.Surface, t.SurfaceHover, t.SurfacePressed = s.Surface, s.SurfaceHover, s.SurfacePressed
	t.Border = s.Border
	t.Danger, t.Warning, t.Success = s.Danger, s.Warning, s.Success
	t.Selection, t.Focus = s.Selection, s.Focus
	t.Inverse, t.InverseText = s.Inverse, s.InverseText
	t.Scrollbar = s.Scrollbar
	return t
}
