package app

import (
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
// the page itself. Two small controls sit beside it along the crew edge so
// the full page, including its corners, takes input. The rail keeps one
// hairline against the crew. A waiting browser shows its tappable thumb.
//
// No pinned card: the Agents view is as it was. The crew keeps its desk
// layout: the rail stands beside it only where the crew left of it is still
// wider than a phone's (p6Narrow). It folds to an edge strip, and on a phone or
// a window too narrow for both it is a tab that opens as a sheet over the
// stage (rail_fold.go).

const (
	todoRailMin      = 360.0
	todoRailMax      = 560.0
	todoRailShare    = 0.4
	railControlSize  = 24
	railControlInset = 4
	railControlGap   = 4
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

// railFill is the rail's ground: the card (tinted on glass) on the stage, and nothing of its
// own inside the phone's sheet, which already is that layer.
func (s *Store) railFill(k Ink) ui.Color {
	if s.rail.sheet != "" {
		return ui.Transparent
	}
	return k.GlassCard()
}

// railSection is one pinned card's place in the rail, in the rail's own
// coordinates; live is the one browser whose page streams (pin.go · railSections).
type railSection struct {
	card *Card
	top  float32
	h    float32
	live bool
}

// todoRailW is the width the rail takes from the crew on a stage w wide: the
// open rail's, the folded strip's, or 0 (nothing pinned, or a narrow stage,
// where it stands over the crew as a tab or a sheet).
func (s *Store) todoRailW(w float64) float64 {
	return s.railLayoutAt(w).reserve
}

// todoRail draws the pinned sections in the stage's right rw, from x.
func (s *Store) todoRail(c *ui.Context, k Ink, x, rw, h float64) {
	s.todoRailAt(c, k, deskRail, x, 0, rw, h)
}

// todoRailAt draws the pinned sections in an rw×h box at (x, y), their controls geo's size.
func (s *Store) todoRailAt(c *ui.Context, k Ink, geo railGeo, x, y, rw, h float64) {
	sections := railSections(s.pinnedCards(), s.deep.arts.railFront, float32(h))
	if len(sections) == 0 {
		return
	}
	// The thumbs' titles: a section is named as its cell in the artifacts is.
	_, things, _ := s.itemDeck()
	W := float32(rw)
	rail := ui.Box(c.Key("todo-rail")).Absolute().Left(float32(x)).Top(float32(y)).Size(W, float32(h)).Background(s.railFill(k)).
		BorderWidth(0, 0, 0, 1).BorderColor(k.Hair2)
	if s.rail.sheet == "" {
		// On the stage the rail is one of the theme's glass layers (no marks: it runs along
		// an edge); inside the phone's sheet the sheet is that layer already.
		rail = k.Panel(rail, "rail")
	}
	rail.ZIndex(5).Clip().Children(func() {
		for _, sec := range sections {
			t, ok := things[sec.card.ID]
			if !ok {
				t = thing{FleetAttachment: FleetAttachment{ID: sec.card.ID, Kind: sec.card.Kind, Title: sec.card.Name}}
			}
			At(ui.Box(c.Key("todo-rail-"+sec.card.ID)).Size(W, sec.h).Clip().Label("Pinned: "+t.Title).Children(func() {
				s.railSection(c, k, geo, sec, t, W)
			}), 0, float64(sec.top))
		}
	})
}

// railSection shows a note, a live page or a thumb beside its controls.
func (s *Store) railSection(c *ui.Context, k Ink, geo railGeo, sec railSection, t thing, w float32) {
	card, h := sec.card, sec.h
	if h <= 0 {
		return
	}
	gutter := float32(0)
	if s.rail.sheet == "" {
		// In the phone's sheet the two controls live in its head, beside ×, so
		// the page is full width (QA m2, 12-06): no full-height control column.
		gutter = s.railControls(c, k, geo, card, t.Title, h)
	}
	bodyW := w - gutter
	At(ui.Box(c).Size(bodyW, h).Clip().Children(func() {
		switch {
		case card.Kind == "note":
			s.noteBodyIn(c, k, t, card, bodyW, h, false)
		case sec.live:
			active := activeBrowserTab(*card)
			v := s.castFor(card.ID, active.ID)
			if s.cast == v {
				s.railCast = v
			}
			v.viewWith(c, k, t.Title+"'s page", bodyW, h, func() { s.m17ExternalButton(c, k, active.URL) })
		default:
			ui.Box(c.Key("rail-wake-"+card.ID)).Size(bodyW, h).AlignItems(ui.Center).Justify(ui.Center).
				Label("Show " + t.Title + " live here").Tooltip("Show its page here").
				OnClick(func() { s.deep.arts.railFront = card.ID }).Children(func() {
				s.p2BigThumb(c, k, t)
			})
		}
	}), float64(gutter), 0)
	// The hairline between sections, and none under the foot's.
	ui.Box(c).Absolute().Left(0).Bottom(0).Size(w, 1).Background(k.Hair2).PassThrough()
}

// railControls returns the width it reserves beside the artifact. Short
// sections put the buttons side by side so both stay within the section.
func (s *Store) railControls(c *ui.Context, k Ink, geo railGeo, card *Card, title string, h float32) float32 {
	controls := ui.Column(c)
	width := geo.gutter()
	if h < geo.span() {
		controls.Row()
		width = geo.span()
	}
	controls.Absolute().Left(0).Top(0).Width(width).Padding(railControlInset).Gap(railControlGap).Children(func() {
		ui.Box(c.Key("rail-full-"+card.ID)).Size(geo.ctl, geo.ctl).Radius(k.R(6)).
			AlignItems(ui.Center).Justify(ui.Center).Focusable().Label("Open " + title + " in full").Tooltip("Open it in full").
			OnClick(func() { s.openItem(card.ID) }).Children(func() {
			ui.Text(c, "⤢").Font(Mono).FontSize(13).LineHeight(1).TextColor(k.InkSoft).PassThrough()
		})
		s.pinButton(c, k, "rail-pin-"+card.ID, card.ID, title).Size(geo.ctl, geo.ctl).Focusable()
	})
	return width
}

// closeCastUnlessPinned keeps the rail's page WARM while its card stays pinned:
// leaving the Agents view no longer closes the stream, so coming back shows the
// page it was on, with no reload and no blank. It closes only when the card is
// no longer pinned in the open workspace (an unpin, a removed card, another
// workspace, or a page the other cast took over).
func (s *Store) closeCastUnlessPinned() {
	if s.cast == nil || s.railCast != s.cast {
		// A stream the rail does not own (a card's full view) is not the rail's
		// to close: WorkspaceChanged runs on every workspace event.
		return
	}
	for _, card := range s.pinnedCards() {
		if s.cast.id == card.ID {
			return
		}
	}
	s.closeCast()
}
