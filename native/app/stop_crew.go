package app

import (
	"fmt"
	"slices"
	"sort"
	"strings"
	"unicode/utf16"

	"github.com/cookrew/cookrew-app/native/app/zoom"
	"github.com/egoist/mygo/ui"
)

// stopAgents is the Agents page (owner 12-15: the old crew canvas and the slips over it are gone).
func (s *Store) stopAgents(c *ui.Context, k Ink, w, h float64) {
	ws := s.openWorkspace()
	if ws == nil {
		return
	}
	s.stopAgentsChat(c, k, ws, w, h, p6Narrow(w))
}

// coin is an attached thing on an agent's shoulder: a note's page, or a
// browser's initial on its tint (shared/item-look.ts · tintOf).
func (s *Store) coin(c *ui.Context, k Ink, t FleetAttachment, d float32) ui.Element {
	if t.Kind == "note" {
		note := ui.Box(c).Size(d, d).Radius(k.FaceR(d / 2)).Background(k.Card)
		if k.squareChrome() {
			note = note.Border(1, k.Rule)
		} else {
			note = note.Shadow(0, 1, 3, 0, k.shadow(k.Shadow))
		}
		return note.AlignItems(ui.Center).Justify(ui.Center).Children(func() {
			k.Glyph(c, "note", k.Ink, d*0.5)
		})
	}
	initial := strings.ToUpper(string([]rune(t.Title + " ")[0]))
	return ui.Box(c).Size(d, d).Radius(k.FaceR(d/2)).Background(k.tintFill(t.ID)).Border(1.5, k.Paper).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
		ui.Text(c, initial).Font(Mono).FontSize(d * 0.42).FontWeight(700).TextColor(k.onTint(t.ID))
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

type thing struct {
	FleetAttachment
	owners []string
}

// itemsOf is a workspace's browsers and notes with who holds each, in the
// thumbs' order (zoom-model.ts): the carried first, newest first within each.
// canvas is the workspace's cards in the canvas's order when it is in memory.
func itemsOf(ws *FleetWorkspace, canvas []string) ([]zoom.Item, map[string]thing) {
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
	if len(canvas) > 0 {
		// The canvas's order when it is known; things it lacks keep the feed's.
		at := map[string]int{}
		for i, id := range canvas {
			at[id] = i
		}
		sort.SliceStable(order, func(i, j int) bool {
			ai, aok := at[order[i]]
			aj, bok := at[order[j]]
			return aok && bok && ai < aj
		})
	}
	slices.Reverse(order)
	var carried, loose []string
	for _, id := range order {
		if len(things[id].owners) > 0 {
			carried = append(carried, id)
		} else {
			loose = append(loose, id)
		}
	}
	order = append(carried, loose...)
	items := make([]zoom.Item, len(order))
	for i, id := range order {
		items[i] = zoom.Item{ID: id, Owners: things[id].owners}
	}
	return items, things
}

// canvasOrder is the workspace's card ids in the canvas's order, when it is the one in memory.
func (s *Store) canvasOrder(ws *FleetWorkspace) []string {
	front := s.frontWorkspace()
	if s.Workspace == nil || front == nil || front.ID != ws.ID {
		return nil
	}
	ids := make([]string, len(s.Workspace.Nodes))
	for i, n := range s.Workspace.Nodes {
		ids[i] = n.ID
	}
	return ids
}

// thumb is a thing's card (zoom.css · .zv-th): a browser's frame, its bar
// with its initial on its tint, a page sketched in the tint; or a note's page
// with its corner turned. The holder's face sits on its corner.
func (s *Store) thumb(c *ui.Context, k Ink, t thing, K cam, byID map[string]FleetAgent) ui.Element {
	L := K.L
	w, h := L(168), L(108)
	return ui.Box(c).Size(w, h).Children(func() {
		if t.Kind == "note" {
			s.p1NoteThumb(c, k, t, L, w, h)
		} else {
			tint := k.tintFill(t.ID)
			frame := ui.Column(c).Size(w, h).Background(k.Paper).Radius(k.R(L(8)))
			if k.squareChrome() {
				frame = frame.Border(1, k.Rule)
			} else {
				frame = frame.Shadow(0, L(6), L(18), 0, k.shadow(k.Shadow))
			}
			frame.Clip().Children(func() {
				ui.Row(c).Height(L(20)).Padding(0, L(8)).Gap(L(5)).AlignItems(ui.Center).Background(k.Paper2).Children(func() {
					ui.Text(c, strings.ToUpper(string([]rune(t.Title + " ")[0]))).Font(Mono).FontSize(L(7.3)).FontWeight(600).TextColor(k.onTint(t.ID)).
						Size(L(12), L(12)).TextAlign(ui.Center).LineHeight(1.65).Radius(k.R(L(6))).Background(tint)
					host := t.Title
					if t.Host != nil && *t.Host != "" {
						host = *t.Host
					}
					ui.Text(c, host).Font(Mono).FontSize(L(9.9)).TextColor(k.InkSoft).SingleLine()
				})
				ui.Column(c).Padding(L(9), L(10)).Children(func() {
					ui.Box(c).Height(L(24)).FillWidth().Radius(k.R(L(2))).Background(tint).Opacity(0.85)
					ui.Box(c).Height(L(5)).FillWidth().Radius(k.R(L(2))).Background(k.Hair2).Margin(L(7), 0, 0, 0)
					ui.Box(c).Height(L(5)).WidthPercent(70).Radius(k.R(L(2))).Background(k.Hair2).Margin(L(7), 0, 0, 0)
				})
			})
		}
		if len(t.owners) > 0 {
			a := byID[t.owners[0]]
			d := L(26)
			ui.Box(c).Absolute().Left(w-L(29)).Top(h-L(21)).Size(d, d).Radius(k.FaceR(d/2)).Background(k.Paper).
				Shadow(0, 0, 0, L(2), k.shadow(k.Paper)).InsetShadow(0, 0, 0, 1, k.Hair2).Children(func() {
				Avatar(c, FaceOf(a.ID, a.Harness, "idle", a.Orch, weightFor(d)), d)
			})
		}
	})
}

// counts is a workspace's browsers and notes, each its glyph and its number.
func counts(c *ui.Context, k Ink, n FleetCounts, size float32) {
	countsSpaced(c, k, n, size, 6, 2, 0, false)
}

// countsSpaced is page-parts.tsx · Counts in its container's spacing: apart
// between the two, in between a glyph and its number, track the letter
// spacing; drop leaves a zero count out, as Counts does (the older callers
// still draw both).
func countsSpaced(c *ui.Context, k Ink, n FleetCounts, size, apart, in, track float32, drop bool) ui.Element {
	return ui.Row(c).Gap(apart).AlignItems(ui.Center).Children(func() {
		for _, part := range []struct {
			icon string
			n    int
		}{{"browsers", n.Browsers}, {"notes", n.Notes}} {
			if drop && part.n == 0 {
				steadyGap(c)
				continue
			}
			ui.Row(c).Gap(in).AlignItems(ui.Center).Children(func() {
				// page-parts.tsx · PAGE_GLYPH and NOTE_GLYPH: 12 viewBox, 1.3 stroke
				// (the theme's own page and note icons are drawn smaller, and a rule short).
				icon := p4PageGlyph(k.InkSoft)
				if part.icon == "notes" {
					icon = p4NoteGlyph(k.InkSoft)
				}
				ui.Image(c, icon).Size(size, size)
				ui.Text(c, fmt.Sprint(part.n)).Font(Mono).FontSize(size).LetterSpacing(track).TextColor(k.InkSoft).Translate(0, p4CntNumLift)
			})
		}
	})
}
