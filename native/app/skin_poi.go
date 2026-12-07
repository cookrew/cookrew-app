package app

import "github.com/egoist/mygo/ui"

// POI Machine (poi-theme 0.1.0, MIT), by pseudoyu. Keep the native swatches
// in step with renderer/src/skins/poi-machine.ts; the oracle checks both.
const (
	poiAccent = "#e6bb3b"
	poiFace   = "'IBM Plex Sans', Inter, 'PingFang SC', sans-serif"
)

var poiLook = skinLook{
	Display: poiFace,
	Body:    poiFace,
	Light: &skinPal{
		Paper: "#d8cfb9", Paper2: "#c6bca6", Card: "#e8dfc9", Sheet: "#e2d8c1",
		Ink: "#201d18", Ink2: "#4b4538", Mute: "#6f6757", Faint: "#9a8f78",
		Signal: "#a7503f", Good: "#5d7f57", Warn: "#b07c2f",
		Blue: "#6d84a3", AI: "#8f7c9e", Media: "#a7503f", Dev: "#5d7f57",
	},
	Dark: &skinPal{
		Dark: true, Paper: "#171611", Paper2: "#1f1d17", Card: "#26231c", Sheet: "#2c2820",
		Ink: "#ebe3d0", Ink2: "#cfc6b2", Mute: "#968c78", Faint: "#4a443a",
		Signal: "#c4705e", Good: "#84a27a", Warn: "#c19a4a",
		Blue: "#8fa6c2", AI: "#b19ab8", Media: "#c4705e", Dev: "#84a27a",
	},
	Texture: func(skinPal) []skinLayer { return []skinLayer{{Image: "none"}} },
}

// poiHead paints the monitor title strip without changing the sheet's content palette.
func poiHead(c *ui.Context, k Ink, w, h float32) {
	ui.Box(c).Absolute().Left(1).Top(1).Size(w-2, h-1).Background(k.Paper2).PassThrough()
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
	k.Paper = ui.Hex("#16264a")
	k.Paper2 = ui.Hex("#1f3157")
	k.Paper3 = ui.Hex("#1f3157")
	k.Card = ui.Hex("#16264a")
	k.Ink = ui.Hex("#f1e8d2")
	k.InkSoft = ui.Hex("#e6ddc7")
	k.Muted = ui.Hex("#93a5c3")
	k.Dim = ui.Hex("#93a5c3")
	k.Hair = ui.RGBA(230, 221, 199, 0.14)
	k.Hair2 = ui.RGBA(230, 221, 199, 0.24)
	k.Rule = ui.RGBA(230, 221, 199, 0.42)
	k.Seal = ui.Hex(poiAccent)
	k.SealFill = k.Seal
	k.SealText = k.Seal
	k.OnSeal = ui.Hex("#201d18")
	k.Gold = k.Seal
	k.OnGold = k.OnSeal
	k.GoldSoft = ui.Hex("#1f3157")
	k.Note = ui.Hex("#1f3157")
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
