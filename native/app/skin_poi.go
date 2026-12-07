package app

import "github.com/egoist/mygo/ui"

// POI Machine (poi-theme 0.1.0, MIT), by pseudoyu. Keep the native swatches
// in step with renderer/src/skins/poi-machine.ts; the oracle checks both.
const (
	poiAccent = "#f2e02a"
	poiFace   = "'IBM Plex Sans', Inter, 'PingFang SC', sans-serif"
)

var poiLook = skinLook{
	Display: poiFace,
	Body:    poiFace,
	Light: &skinPal{
		Paper: "#d4ccb8", Paper2: "#c9c1ac", Card: "#f7f3e8", Sheet: "#efe9da",
		Ink: "#1d1b17", Ink2: "#3f3a31", Mute: "#5a5447", Faint: "#8c8471",
		Signal: "#a3261c", Good: "#2a6436", Warn: "#6e4f00",
		Blue: "#1f3a8a", AI: "#5a2f84", Media: "#5a5447", Dev: "#2a6436",
	},
	Dark: &skinPal{
		Dark: true, Paper: "#050505", Paper2: "#101010", Card: "#141414", Sheet: "#1c1c1b",
		Ink: "#e2e2df", Ink2: "#c9c9c6", Mute: "#8b8b88", Faint: "#3c3c3a",
		Signal: "#ff453a", Good: "#5ec98b", Warn: "#e3c04a",
		Blue: "#7daeff", AI: "#c3a9ec", Media: "#8b8b88", Dev: "#8fd3d9",
	},
	Texture: func(skinPal) []skinLayer { return []skinLayer{{Image: "none"}} },
}

// poiHead paints the monitor title strip without changing the sheet's content palette.
func poiHead(c *ui.Context, k Ink, w, h float32) {
	ui.Box(c).Absolute().Left(1).Top(1).Size(w-2, h-1).Background(ui.Hex(poiLook.Dark.Paper2)).PassThrough()
	ui.Box(c).Absolute().Left(0).Top(h).Size(w, 1).Background(k.Dim).PassThrough()
}

// poiFrame keeps the cream or black sheet, with only a one-point edge.
func poiFrame(sheet ui.Element, k Ink) ui.Element {
	return sheet.Background(k.Card).Border(1, k.Dim)
}

// machineBar is the MACHINE pantry of the POI theme: a black bar, one yellow
// thing in focus, 1px outlines elsewhere. Only the square theme wears it.
func (k Ink) machineBar() bool { return k.VI != nil && k.VI.Shape.Square }

// Monitor is the ink a screen is read in: the navy field of every POI terminal,
// whatever the room around it. Elsewhere it is the theme itself.
func (k Ink) Monitor() Ink {
	if !k.machineBar() {
		return k
	}
	k.Paper = ui.Hex("#0c1a3d")
	k.Paper2 = ui.Hex("#0a1733")
	k.Paper3 = ui.Hex("#12234c")
	k.Card = ui.Hex("#0c1a3d")
	k.Ink = ui.Hex("#ece4cf")
	k.InkSoft = ui.Hex("#d8d2c0")
	k.Muted = ui.Hex("#8d93a8")
	k.Dim = ui.Hex("#3a4560")
	k.Hair = ui.RGBA(236, 228, 207, 0.14)
	k.Hair2 = ui.RGBA(236, 228, 207, 0.24)
	k.Rule = ui.RGBA(236, 228, 207, 0.42)
	k.Seal = ui.Hex(poiAccent)
	k.SealFill = k.Seal
	k.SealText = k.Seal
	k.OnSeal = ui.Hex("#0a0a0a")
	k.Gold = k.Seal
	k.OnGold = k.OnSeal
	k.GoldSoft = ui.Hex("#34310c")
	k.Note = ui.Hex("#1a2a4a")
	k.NoteText = k.Ink
	k.Wash = ui.RGBA(242, 224, 42, 0.1)
	k.Scrim = ui.RGBA(0, 0, 0, 0.62)
	k.Shadow, k.ShadowSm = ui.Transparent, ui.Transparent
	k.Dark = true
	return k
}

// screenBox is a small display: the theme's monitor field inside a 1px bezel,
// the status as a square LED. It replaces the bare plate a face stood on.
func (k Ink) screenBox(el ui.Element, size float32, status string) ui.Element {
	if !k.machineBar() {
		return el
	}
	led := k.Muted
	switch status {
	case "waiting", "failed":
		led = k.Wait
	case "working", "thinking":
		led = k.Gold
	case "done":
		led = k.Moss
	}
	d := float32(max(3, int(size*0.14)))
	return el.Background(k.Monitor().Paper).Border(1, k.Rule).
		InsetShadow(0, 0, 0, 1, ui.RGBA(236, 228, 207, 0.10)).
		DrawOver(func(p *ui.Painter, r ui.Rect) {
			p.Fill(ui.Rect{X: r.X + r.W - d - 2, Y: r.Y + r.H - d - 2, W: d, H: d}, led, 0)
		})
}
