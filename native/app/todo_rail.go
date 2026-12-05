package app

import (
	"math"

	"github.com/egoist/mygo/ui"
)

// THE AGENTS VIEW'S RIGHT RAIL (owner 2026-12-05): the open workspace's pinned
// cards beside the crew. Cookrew pins the workspace's TODO board there
// (note.cookrew.dev: a page every agent writes its TODO to and holds a line of
// while it works), so the owner watches the crew and what each one holds at
// once. The page takes the owner's pointer and keys as it does in its own sheet.
//
// Two places to extend: pinnedCards says WHAT is pinned, railSections says
// WHERE each pinned card stands in the rail. A new kind of pinned card (a note)
// is a case in each and a body in todoRail.
//
// No pinned card: the Agents view is as it was. The crew keeps its desk
// layout: the rail stands only where the crew left of it is still wider than
// a phone's (p6Narrow), so a window too narrow for both shows the crew alone.
// TODO(phone): a phone gets no rail in this pass.

const (
	todoRailMin   = 360.0
	todoRailMax   = 560.0
	todoRailShare = 0.4
	todoRailHeadH = float32(40)
)

// pinnedCards is the open workspace's pinned cards in the canvas's order, when
// its cards are the ones in memory. Only browsers are pinned today.
func (s *Store) pinnedCards() []*Card {
	ws, front := s.openWorkspace(), s.frontWorkspace()
	if ws == nil || front == nil || front.ID != ws.ID || s.Workspace == nil {
		return nil
	}
	var out []*Card
	for i := range s.Workspace.Nodes {
		if n := &s.Workspace.Nodes[i]; n.Kind == "browser" && n.Pinned {
			out = append(out, n)
		}
	}
	return out
}

// railSection is one pinned card's place in the rail, in the rail's own coordinates.
type railSection struct {
	card *Card
	top  float32
	h    float32
}

// railSections lays the pinned cards out down a rail h tall. A card's page is
// one live stream, and the app holds one stream at a time (cast.go · s.cast),
// so the first pinned browser takes the whole rail; the rest wait their turn.
func railSections(cards []*Card, h float32) []railSection {
	if len(cards) == 0 {
		return nil
	}
	return []railSection{{card: cards[0], top: 0, h: h}}
}

// todoRailW is the rail's width on a stage w wide; 0 is no rail.
func (s *Store) todoRailW(w float64) float64 {
	if len(s.pinnedCards()) == 0 {
		return 0
	}
	rw := math.Max(todoRailMin, math.Min(todoRailMax, w*todoRailShare))
	if p6Narrow(w - rw) {
		return 0
	}
	return rw
}

// todoRail draws the rail in the stage's right rw, from x: a hairline at its
// left edge, and each section's card: a head with its name and host over its live page.
func (s *Store) todoRail(c *ui.Context, k Ink, x, rw, h float64) {
	sections := railSections(s.pinnedCards(), float32(h))
	if len(sections) == 0 {
		return
	}
	W := float32(rw)
	ui.Box(c.Key("todo-rail")).Absolute().Left(float32(x)).Top(0).Size(W, float32(h)).Background(k.Card).
		BorderWidth(0, 0, 0, 1).BorderColor(k.Hair2).ZIndex(5).Clip().Children(func() {
		for _, sec := range sections {
			At(ui.Box(c.Key("todo-rail-"+sec.card.ID)).Size(W, sec.h).Label("Pinned: "+sec.card.Name).Children(func() {
				s.railBrowser(c, k, sec.card, W, sec.h)
			}), 0, float64(sec.top))
		}
	})
}

// railBrowser is a pinned browser in its section: its head, then its live page.
func (s *Store) railBrowser(c *ui.Context, k Ink, card *Card, w, h float32) {
	active := activeBrowserTab(*card)
	ui.Row(c).Absolute().Left(0).Top(0).Size(w, todoRailHeadH).Padding(0, 12).Gap(8).AlignItems(ui.Center).
		Background(k.Paper2).BorderWidth(0, 0, 1, 0).BorderColor(k.Hair).Children(func() {
		ui.Box(c).Size(8, 8).Radius(4).Background(tintOf(card.ID)).Border(1.5, k.Rule)
		ui.Text(c, card.Name).Font(Sans).FontSize(12).FontWeight(600).TextColor(k.Ink).SingleLine().MaxWidth(w * 0.4)
		ui.Text(c, urlHost(active.URL)).Font(Mono).FontSize(10).TextColor(k.Muted).SingleLine().MaxWidth(w * 0.4)
		ui.Box(c).Grow(1)
		ui.Text(c, "PINNED").Font(Mono).FontSize(9).LetterSpacing(1).TextColor(k.Muted).NoWrap()
	})
	v := s.castFor(card.ID, active.ID)
	body := h - todoRailHeadH
	At(ui.Box(c).Size(w, body).Children(func() {
		v.viewWith(c, k, card.Name+"'s page", w, body, func() { s.m17ExternalButton(c, k, active.URL) })
	}), 0, float64(todoRailHeadH))
}

// leaveTodoRail ends the rail's streams when the Agents view is left: nothing else shows them.
func (s *Store) leaveTodoRail() {
	if s.cast == nil {
		return
	}
	for _, card := range s.pinnedCards() {
		if s.cast.id == card.ID {
			s.closeCast()
			return
		}
	}
}
