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
// Two places to extend: pinnedCards says WHAT is pinned (browsers and notes),
// railSections (pin.go) says WHERE each stands in the rail. Pinning and
// unpinning are pin.go's.
//
// NO FRAME (owner, 2026-12-06: "至少把外框什么都去掉"): a pinned artifact is
// the page itself, edge to edge. There is no head bar, no paper band, no title
// and no host line; only two small controls float in the top-right corner (⤢
// and the unpin), and the rail keeps one hairline against the crew. A note or
// a waiting browser fills the same way: the thumb, tappable for live.
//
// No pinned card: the Agents view is as it was. The crew keeps its desk
// layout: the rail stands only where the crew left of it is still wider than
// a phone's (p6Narrow), so a window too narrow for both shows the crew alone.
// TODO(phone): a phone gets no rail in this pass.

const (
	todoRailMin   = 360.0
	todoRailMax   = 560.0
	todoRailShare = 0.4
)

// pinnedCards is the open workspace's pinned browsers and notes in the canvas's
// order, when its cards are the ones in memory.
func (s *Store) pinnedCards() []*Card {
	ws, front := s.openWorkspace(), s.frontWorkspace()
	if ws == nil || front == nil || front.ID != ws.ID || s.Workspace == nil {
		return nil
	}
	var out []*Card
	for i := range s.Workspace.Nodes {
		if n := &s.Workspace.Nodes[i]; (n.Kind == "browser" || n.Kind == "note") && n.Pinned {
			out = append(out, n)
		}
	}
	return out
}

// railSection is one pinned card's place in the rail, in the rail's own
// coordinates; live is the one browser whose page streams (pin.go · railSections).
type railSection struct {
	card *Card
	top  float32
	h    float32
	live bool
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
// left edge, and each section: its head over its body.
func (s *Store) todoRail(c *ui.Context, k Ink, x, rw, h float64) {
	sections := railSections(s.pinnedCards(), s.deep.arts.railFront, float32(h))
	if len(sections) == 0 {
		return
	}
	// The thumbs' titles: a section is named as its cell in the artifacts is.
	_, things, _ := s.itemDeck()
	W := float32(rw)
	ui.Box(c.Key("todo-rail")).Absolute().Left(float32(x)).Top(0).Size(W, float32(h)).Background(k.Card).
		BorderWidth(0, 0, 0, 1).BorderColor(k.Hair2).ZIndex(5).Clip().Children(func() {
		for _, sec := range sections {
			t, ok := things[sec.card.ID]
			if !ok {
				t = thing{FleetAttachment: FleetAttachment{ID: sec.card.ID, Kind: sec.card.Kind, Title: sec.card.Name}}
			}
			At(ui.Box(c.Key("todo-rail-"+sec.card.ID)).Size(W, sec.h).Clip().Label("Pinned: "+t.Title).Children(func() {
				s.railSection(c, k, sec, t, W)
			}), 0, float64(sec.top))
		}
	})
}

// railSection is one pinned card: its head, then its live page, its thumb (a browser waiting its turn: a tap
// makes it the live one), or its note.
func (s *Store) railSection(c *ui.Context, k Ink, sec railSection, t thing, w float32) {
	card := sec.card
	body := sec.h
	if body <= 0 {
		return
	}
	at := func(e ui.Element) { At(e, 0, 0) }
	switch {
	case card.Kind == "note":
		at(ui.Box(c).Size(w, body).Clip().Children(func() { s.noteBodyIn(c, k, t, card, w, body, false) }))
	case sec.live:
		active := activeBrowserTab(*card)
		v := s.castFor(card.ID, active.ID)
		at(ui.Box(c).Size(w, body).Children(func() {
			v.viewWith(c, k, t.Title+"'s page", w, body, func() { s.m17ExternalButton(c, k, active.URL) })
		}))
	default:
		at(ui.Box(c.Key("rail-wake-"+card.ID)).Size(w, body).AlignItems(ui.Center).Justify(ui.Center).
			Label("Show " + t.Title + " live here").Tooltip("Show its page here").
			OnClick(func() { s.deep.arts.railFront = card.ID }).Children(func() {
			s.p2BigThumb(c, k, t)
		}))
	}
	s.railControls(c, k, card, t, w)
	// The hairline between sections, and none under the foot's.
	ui.Box(c).Absolute().Left(0).Bottom(0).Size(w, 1).Background(k.Hair2).PassThrough()
}

// railControls floats a section's two controls over its top-right corner: ⤢
// to open it in full, and the filled pin that takes it out of the rail. No
// bar behind them: the page is edge to edge.
func (s *Store) railControls(c *ui.Context, k Ink, card *Card, t thing, w float32) {
	ui.Row(c).Absolute().Left(w - 54).Top(6).Gap(4).Children(func() {
		ui.Box(c.Key("rail-full-"+card.ID)).Size(22, 22).Radius(6).AlignItems(ui.Center).Justify(ui.Center).
			Background(withAlpha(k.Card, 0.78)).Label("Open " + t.Title + " in full").Tooltip("Open it in full").
			OnClick(func() { s.openItem(card.ID) }).Children(func() {
			ui.Text(c, "⤢").Font(Mono).FontSize(13).LineHeight(1).TextColor(k.InkSoft).PassThrough()
		})
		s.pinButton(c, k, "rail-pin-"+card.ID, card.ID, t.Title)
	})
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
