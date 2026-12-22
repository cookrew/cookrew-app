package app

import (
	"strings"
	"sync/atomic"

	"github.com/egoist/mygo/ui"
)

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

// THE FACE LOOK, IN ONE PLACE (owner 12-07: "改一处全部生效"). View sets it once a frame from the
// worn ink; every face drawn that frame reads it: FaceOf hides the disc, Avatar and avatarLive
// stand the face on its card. No call site decides how a face looks.
var faceLook atomic.Pointer[Ink]

func setFaceLook(k Ink) { faceLook.Store(&k) }

// squareFaces is the frame's ink when its faces stand on POI's square cards.
func squareFaces() (Ink, bool) {
	k := faceLook.Load()
	if k == nil || !k.machineBar() {
		return Ink{}, false
	}
	return *k, true
}

// poiLight is a POI state light at now (the face clock, ms): its colour, how far it has turned
// and how lit it is. Working turns in the accent, waiting blinks (pipMotion). The avatar's LED and
// the pager's squares both read it, so the two never drift apart (owner 12-07).
func (k Ink) poiLight(status string, now float64) (col ui.Color, turn, op float64) {
	turn, op = pipMotion(status, false, false, now)
	if status == "thinking" {
		turn, op = pipMotion("working", false, false, now)
	}
	return k.ledColor(status), turn, op
}

// faceCard is a face's cell: under POI a square card (the vendor's mark on it, nothing round)
// with its state light in the corner (poiLight); elsewhere the bare cell. now is the face clock
// (m15_face.go), 0 for a face that does not move.
func faceCard(c *ui.Context, size float32, status string, now float64, face func()) ui.Element {
	k, square := squareFaces()
	lit := square && status != "" && size >= 14
	cell := ui.Box(c).Size(size, size).Children(func() {
		face()
		if !lit {
			return
		}
		d := float32(max(3, int(size*0.14)))
		col, turn, op := k.poiLight(status, now)
		led := ui.Box(c).Absolute().Right(2).Bottom(2).Size(d, d).Background(col).Opacity(float32(op)).PassThrough()
		if turn != 0 {
			led.TransformOrigin(0.5, 0.5).Rotate(float32(turn))
		}
	})
	if square {
		cell = cell.Background(k.Card).Border(1, k.Rule)
	}
	return cell
}

// litBlock is a lit or counted block under POI: the accent as a pale wash on the card, a 1px
// accent edge and ink words. Colour stays in marks and words, never in a full slab (owner 12-07).
func (k Ink) litBlock() (bg, fg, edge ui.Color) {
	wash := float32(0.3)
	if k.Dark {
		wash = 0.14
	}
	return k.Card.Mix(k.Gold, wash), k.Ink, k.Gold.Mix(k.Ink, 0.2)
}

// facePlate is the round paper plate a small face sits on (a reply, the dock's groups, another
// machine's face). Under POI the face's own card is the plate (faceCard): the box stays bare,
// so a face is never a square in a square.
func (k Ink) facePlate(c *ui.Context, d, edge float32, line ui.Color) ui.Element {
	if _, square := squareFaces(); square {
		return ui.Box(c).Size(d, d)
	}
	return ui.Box(c).Size(d, d).Radius(k.R(d/2)).Background(k.Paper).Border(edge, line)
}

// poiHideDisc keeps a face whole but sets its disc's group to opacity 0, so the drawing keeps the
// groups m15_face.go knows; only the round plate under the mark goes.
func poiHideDisc(src string) string {
	outer := strings.Index(src, "<g>")
	if outer < 0 {
		return src
	}
	start := strings.Index(src[outer+3:], "<g")
	if start < 0 {
		return src
	}
	at := outer + 3 + start + 2
	return src[:at] + ` opacity="0"` + src[at:]
}

// ledColor is the square state light of a POI face.
func (k Ink) ledColor(status string) ui.Color {
	switch status {
	case "waiting", "failed":
		return k.Wait
	case "working", "thinking":
		return k.Gold
	case "done":
		return k.Moss
	case "monitoring":
		return k.Watch
	}
	return k.Muted
}

// quietFills is POI's colour discipline in one place (owner 12-07: icons and words keep their
// colour, a block of colour stays quiet): every filled badge, seal and tint is its colour washed
// into the card, its words in that colour or in ink. Other skins keep their fills.
func (k Ink) quietFills() Ink {
	if !k.machineBar() {
		return k
	}
	k.SealFill, k.OnSeal, _ = k.litBlock()
	k.WaitFill, k.OnWait = k.Card.Mix(k.Wait, 0.2), k.Wait.Mix(k.Ink, 0.55)
	k.BadgeFill, k.OnBadge = k.Card, k.Ink
	return k
}

// tintFill is a thing's colour as a fill (shared/item-look.ts · tintOf), quiet under POI.
func (k Ink) tintFill(id string) ui.Color {
	t := tintOf(id)
	if k.machineBar() {
		return k.Card.Mix(t, 0.28)
	}
	if k.Dark {
		return t.Mix(ui.RGB(0, 0, 0), 0.25) // deep enough for the night's light ink
	}
	return t
}

// onTint is the words on a tintFill: the card's paper on a full tint, the tint itself darkened on POI's wash.
func (k Ink) onTint(id string) ui.Color {
	if k.machineBar() {
		return tintOf(id).Mix(k.Ink, 0.55)
	}
	if k.Dark {
		return k.Ink // the night's card is as dark as the tint
	}
	return k.Card
}
