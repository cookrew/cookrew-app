package app

import (
	"fmt"
	"math"
	"strings"
	"unicode/utf16"

	"github.com/cookrew/cookrew-app/native/app/zoom"
	"github.com/egoist/mygo/ui"
)

// fitCam is zoom-camera.ts · deskCamera's fitAt: a box fitted to the stage.
func fitCam(b zoom.Box, w, h float64) cam {
	S := zoom.FitScale(b, w, h)
	return cam{S, w / 2, h/2 - b.CY*S}
}

func agentsOf(ws *FleetWorkspace) []zoom.Agent {
	out := make([]zoom.Agent, len(ws.Agents))
	for i, a := range ws.Agents {
		out[i] = zoom.Agent{ID: a.ID, Orch: a.Orch}
	}
	return out
}

// seatHead is the workspace's label over its crew and its artifacts: the
// seal with the crew's count, the name in capitals, the counts.
func (s *Store) seatHead(c *ui.Context, k Ink, ws *FleetWorkspace) ui.Element {
	return ui.Row(c).Gap(9).AlignItems(ui.Center).Children(func() {
		ui.Text(c, fmt.Sprint(len(ws.Agents))).Font(Serif).FontSize(14).FontWeight(600).TextColor(k.OnSeal).
			Size(26, 26).TextAlign(ui.Center).LineHeight(1.85).Radius(3).Background(k.SealFill)
		ui.Text(c, Caps(ws.Name)).Font(Mono).FontSize(10.5).LetterSpacing(2).TextColor(k.Ink).NoWrap()
		ui.Box(c).Size(1, 18).Background(k.Hair2)
		counts(c, k, ws.Counts, 11)
	})
}

// stopAgents is the crew (v = 1): the open workspace's agents in rows, its
// orchestrators on top, each a face, its name, and its things on its shoulder.
func (s *Store) stopAgents(c *ui.Context, k Ink, w, h float64) {
	ws := s.openWorkspace()
	if ws == nil {
		return
	}
	crew := zoom.CrewOf(agentsOf(ws), false, s.crewCols, s.tiesOf(ws))
	K := fitCam(crew.Box, w, h)
	ground(c, k, K, crew.Box, 0.55)
	top := 0.0
	for _, p := range crew.At {
		top = math.Min(top, p.Y)
	}
	At(s.seatHead(c, k, ws), K.X(-crew.Box.W/2+70)-1.2, K.Y(top-90)-1.1)

	for _, a := range ws.Agents {
		p := crew.At[a.ID]
		cx, cy := K.X(p.X), K.Y(p.Y)
		status := InkStatus(a.Phase)
		face := K.L(64)
		At(ui.Box(c).Size(face, face).Radius(face/2).Background(k.Paper).Shadow(0, 2, 8, 0, k.Shadow).Children(func() {
			Avatar(c, FaceOf(a.Harness, status, a.Orch), face)
		}), cx-float64(face)/2, cy-float64(face)/2).Key("av-" + a.ID).OnClick(func() { s.focusAgent(a.ID) })
		if status == "waiting" {
			d := K.L(12)
			At(ui.Box(c).Size(d, d).Radius(d/2).Background(k.Wait).Shadow(0, 0, 0, 3, k.Paper),
				cx+22*K.S-float64(d)/2, cy-22*K.S-float64(d)/2)
		}
		// Its things, as coins round its shoulder.
		for i := range a.Attachments {
			if i >= 4 {
				break
			}
			t := a.Attachments[len(a.Attachments)-1-i] // the newest nearest the top
			ang := (-28 + 32*float64(i)) * math.Pi / 180
			coin := K.L(22)
			x, y := cx+50*K.S*math.Cos(ang), cy+50*K.S*math.Sin(ang)
			At(s.coin(c, k, t, coin), x-float64(coin)/2, y-float64(coin)/2)
		}
		// Its name under the face, on a patch of paper.
		At(ui.Row(c).Width(K.L(200)).Justify(ui.Center).Children(func() {
			ui.Text(c, a.Name).Font(Serif).FontSize(K.L(15)).FontWeight(500).LineHeight(1.2).TextColor(k.Ink).
				Background(k.Paper).Radius(3).Shadow(0, 0, 0, 3, k.Paper).NoWrap()
		}), cx-100*K.S, cy+42*K.S)
	}
}

// coin is an attached thing on an agent's shoulder: a note's page, or a
// browser's initial on its tint (shared/item-look.ts · tintOf).
func (s *Store) coin(c *ui.Context, k Ink, t FleetAttachment, d float32) ui.Element {
	if t.Kind == "note" {
		return ui.Box(c).Size(d, d).Radius(d/2).Background(k.Card).Shadow(0, 1, 3, 0, k.Shadow).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
			ui.Text(c, "▤").FontSize(d * 0.5).TextColor(k.Ink)
		})
	}
	initial := strings.ToUpper(string([]rune(t.Title + " ")[0]))
	return ui.Box(c).Size(d, d).Radius(d/2).Background(tintOf(t.ID)).Border(1.5, k.Paper).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
		ui.Text(c, initial).Font(Mono).FontSize(d * 0.42).FontWeight(700).TextColor(k.Card)
	})
}

// tints are shared/item-look.ts · TINTS; tintOf picks one by the thing's id,
// so a thing keeps its colour wherever it is drawn.
var tints = []ui.Color{ui.Hex("#6f8a5c"), ui.Hex("#5d6b7a"), ui.Hex("#7d6a9a"), ui.Hex("#4f7f7a"), ui.Hex("#a8692b"), ui.Hex("#7a5c8a"), ui.Hex("#8a6a4f")}

func tintOf(id string) ui.Color {
	var h uint32
	for _, u := range utf16.Encode([]rune(id)) {
		h = h*31 + uint32(u)
	}
	return tints[h%uint32(len(tints))]
}

// stopArtifacts is the thumbs (items, v = 0): the shelf of faces over the
// workspace's browsers and notes, the most shared first.
func (s *Store) stopArtifacts(c *ui.Context, k Ink, w, h float64) {
	ws := s.openWorkspace()
	if ws == nil {
		return
	}
	items, things := itemsOf(ws)
	th := zoom.ThumbsOf(items, agentsOf(ws), false)
	K := fitCam(th.Box, w, h)
	ground(c, k, K, th.Box, 0.6)
	At(s.seatHead(c, k, ws), K.X(-th.Box.W/2+50), K.Y(-240))

	// The shelf: every agent, those carrying something first.
	row := zoom.ShelfRowOf(th.Shelf, 0, 1/K.S)
	byID := map[string]FleetAgent{}
	for _, a := range ws.Agents {
		byID[a.ID] = a
	}
	for _, id := range th.Shelf.Order {
		a := byID[id]
		At(Avatar(c, FaceOf(a.Harness, InkStatus(a.Phase), a.Orch), 36).Opacity(f32(row.O[id])), K.X(row.X[id])-18, K.Y(th.Shelf.Y)-18)
	}
	At(ui.Text(c, fmt.Sprint(len(ws.Agents))).Font(Serif).FontSize(11).FontWeight(600).TextColor(k.OnSeal).
		Size(18, 18).TextAlign(ui.Center).LineHeight(1.6).Radius(2).Background(k.SealFill), K.X(row.Seal), K.Y(th.Shelf.Y)-9)

	for _, id := range th.Order {
		t := things[id]
		p := th.At[id]
		cw, ch := K.L(168), K.L(109)
		x, y := K.X(p.X)-float64(cw)/2, K.Y(p.Y)-float64(ch)/2
		At(s.thumb(c, k, t, cw, ch, byID), x, y).Key("thumb-" + id)
		owner := ""
		for _, o := range t.owners {
			owner = byID[o].Name
		}
		kind := "note"
		if t.Kind == "browser" {
			kind = t.Title
			if t.Host != nil && *t.Host != "" {
				kind = *t.Host
			}
		}
		At(ui.Column(c).Width(cw).Gap(1).Children(func() {
			ui.Text(c, t.Title).Font(Serif).FontSize(13).FontWeight(600).TextColor(k.Ink).NoWrap().MaxLines(1)
			ui.Text(c, kind).Font(Mono).FontSize(9.5).TextColor(k.Muted).NoWrap().MaxLines(1)
			if owner != "" {
				ui.Text(c, owner).Font(Mono).FontSize(9.5).TextColor(k.Ink).NoWrap()
			}
		}), x, y+float64(ch)+5)
	}
}

type thing struct {
	FleetAttachment
	owners []string
}

// itemsOf is a workspace's browsers and notes with who holds each.
func itemsOf(ws *FleetWorkspace) ([]zoom.Item, map[string]thing) {
	things := map[string]thing{}
	var order []string
	add := func(t FleetAttachment, owner string) {
		got, ok := things[t.ID]
		if !ok {
			got = thing{FleetAttachment: t}
			order = append(order, t.ID)
		}
		if owner != "" {
			got.owners = append(got.owners, owner)
		}
		things[t.ID] = got
	}
	for _, a := range ws.Agents {
		for _, t := range a.Attachments {
			add(t, a.ID)
		}
	}
	for _, t := range ws.Loose {
		add(t, "")
	}
	items := make([]zoom.Item, len(order))
	for i, id := range order {
		items[i] = zoom.Item{ID: id, Owners: things[id].owners}
	}
	return items, things
}

// thumb is a thing's card: a browser's frame (its bar, a page sketched in its
// tint) or a note's page with its corner turned, the holder's face on it.
func (s *Store) thumb(c *ui.Context, k Ink, t thing, w, h float32, byID map[string]FleetAgent) ui.Element {
	return ui.Box(c).Size(w, h).Children(func() {
		if t.Kind == "note" {
			ui.Column(c).Size(w, h).Padding(10).Gap(4).Background(k.Card).Radius(4).Shadow(0, 1, 3, 0, k.Shadow).Children(func() {
				ui.Text(c, "▤").FontSize(12).TextColor(k.Ink)
				ui.Text(c, t.Title).Font(Serif).FontSize(12).FontWeight(600).TextColor(k.Ink).NoWrap().MaxLines(1)
				ui.Text(c, t.Title).Font(Mono).FontSize(9).TextColor(k.Muted).NoWrap().MaxLines(1)
				ui.Box(c).Height(1).FillWidth().Background(k.Hair2).MarginY(4)
				ui.Box(c).Height(1).FillWidth().Background(k.Hair2)
			})
			ui.Box(c).Absolute().Right(0).Top(0).Size(14, 14).Background(k.Paper3)
		} else {
			tint := tintOf(t.ID)
			ui.Column(c).Size(w, h).Background(k.Card).Radius(6).InsetShadow(0, 0, 0, 1, k.Hair2).Shadow(0, 1, 3, 0, k.ShadowSm).Clip().Children(func() {
				ui.Row(c).Height(16).Padding(0, 7).Gap(5).AlignItems(ui.Center).Background(k.Paper2).BorderWidth(0, 0, 1, 0).BorderColor(k.Hair).Children(func() {
					ui.Text(c, strings.ToUpper(string([]rune(t.Title + " ")[0]))).Font(Mono).FontSize(6).FontWeight(700).TextColor(k.Card).
						Size(9, 9).TextAlign(ui.Center).Radius(4.5).Background(tint)
					host := t.Title
					if t.Host != nil && *t.Host != "" {
						host = *t.Host
					}
					ui.Text(c, host).Font(Mono).FontSize(9).TextColor(k.InkSoft).NoWrap().MaxLines(1)
				})
				ui.Column(c).Padding(10, 9).Gap(7).Children(func() {
					ui.Box(c).Height(22).FillWidth().Radius(2).Background(tint)
					ui.Box(c).Height(4).FillWidth().Radius(2).Background(k.Hair2)
					ui.Box(c).Height(4).Width(w * 0.6).Radius(2).Background(k.Hair2)
				})
			})
		}
		if len(t.owners) > 0 {
			a := byID[t.owners[0]]
			ui.Box(c).Absolute().Right(-4).Bottom(-4).Size(24, 24).Radius(12).Background(k.Paper).Border(1, k.Hair2).
				AlignItems(ui.Center).Justify(ui.Center).Children(func() {
				Avatar(c, FaceOf(a.Harness, "idle", a.Orch), 20)
			})
		}
	})
}

// counts is a workspace's browsers and notes, each its glyph and its number.
func counts(c *ui.Context, k Ink, n FleetCounts, size float32) {
	ui.Row(c).Gap(6).AlignItems(ui.Center).Children(func() {
		for _, part := range []struct {
			icon string
			n    int
		}{{"browsers", n.Browsers}, {"notes", n.Notes}} {
			ui.Row(c).Gap(2).AlignItems(ui.Center).Children(func() {
				ui.Icon(c, IconOf(part.icon)).Size(size, size).TextColor(k.InkSoft)
				ui.Text(c, fmt.Sprint(part.n)).Font(Mono).FontSize(size).TextColor(k.InkSoft)
			})
		}
	})
}
