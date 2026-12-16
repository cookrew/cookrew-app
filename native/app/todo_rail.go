package app

import (
	"math"

	"fmt"

	"github.com/egoist/mygo/ui"
)

// THE AGENTS VIEW'S RIGHT RAIL (owner 2026-12-05): the open workspace's pinned
// cards beside the crew. Cookrew pins the workspace's TODO board there
// (note.cookrew.dev: a page every agent writes its TODO to and holds a line of
// while it works), so the owner watches the crew and what each one holds at
// once. The page takes the owner's pointer and keys as it does in its own sheet.
//
// Two places to extend: pinnedCards says WHAT is pinned (browsers and notes),
// railCards and railGrid (rail_grid.go) say in what order and WHERE each
// stands: a two-column grid of equal cells. Pinning and unpinning are pin.go's.
//
// NO FRAME (owner, 2026-12-06: "至少把外框什么都去掉"): a pinned artifact is
// the page itself. Three small controls sit in its cell's gutter (open in
// full, the pin, the move grip) so the full page, corners included, takes
// input. Hairlines part the cells. Every pinned page is live where the app
// can show it (railBody); a browser that cannot be shows its tappable thumb.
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

// todoRailW is the width the rail takes from the crew on a stage w wide: the
// open rail's, the folded strip's, or 0 (nothing pinned, or a narrow stage,
// where it stands over the crew as a tab or a sheet).
func (s *Store) todoRailW(w float64) float64 {
	return s.railLayoutAt(w).reserve
}

// railBox is where the rail is drawn: its controls' size, its box (in the
// stage, or in the sheet under its head), and whether its foot holds the fold
// (the rail beside the crew).
type railBox struct {
	geo        railGeo
	x, y, w, h float64
	fold       bool
}

// railCellDraw is one cell as the rail draws it: its card's name, whether it
// holds the app's cast (front) or may take a web view of its own (native),
// whether its controls stand in the sheet's head instead (solo), and the grid
// it is in, for its grip.
type railCellDraw struct {
	cell    railCell
	t       thing
	geo     railGeo
	slot    int
	front   bool
	native  bool
	solo    bool
	cols, n int
	gw, gh  float32
}

// todoRail draws the pinned grid in the stage's right rw, from x.
func (s *Store) todoRail(c *ui.Context, k Ink, x, rw, h float64) {
	s.todoRailAt(c, k, railBox{geo: deskRail, x: x, w: rw, h: h, fold: true})
}

// todoRailAt draws the pinned cards as a grid in box, the foot row under it
// when there is room for both.
func (s *Store) todoRailAt(c *ui.Context, k Ink, box railBox) {
	cards := s.railCards()
	if len(cards) == 0 {
		return
	}
	// The design's rail floats clear of the window's edges on a desk; a phone's
	// sheet is the page and keeps every pixel of its width.
	if box.geo.ctl == deskRail.ctl {
		const m = 8.0
		box.x, box.y, box.w, box.h = box.x+m, box.y+m, math.Max(120, box.w-2*m), math.Max(120, box.h-2*m)
	}
	W, H := float32(box.w), float32(box.h)
	footH := box.geo.footH()
	foot := H-footH >= railCellMinH
	gridH := H
	if foot {
		gridH = H - footH
	}
	// THE RAIL AS THE DESIGN DRAWS IT (owner 12-09: 「完全重构，还原设计稿UI」): a head naming it,
	// then its pinned cards one under another, each at the artifact thumbnail's own proportion
	// (300×220), the artifacts agents are operating rising in its bottom right corner.
	const railHeadH = 24.0
	head := H-railHeadH >= railCellMinH
	cellsH := gridH
	if head {
		cellsH = gridH - railHeadH
	}
	headOffset := float32(0)
	if head {
		headOffset = railHeadH
	}
	draws := s.railStackDraws(cards, box.geo, W, cellsH)
	// The design's rail floats: rounded, a little see-through, a soft shadow (owner 12-09).
	rail := ui.Box(c.Key("todo-rail")).Absolute().Left(float32(box.x)).Top(float32(box.y)).Size(W, H).
		Background(withAlpha(k.Paper, 0.88)).Border(1, k.Hair2).Radius(k.R(10)).
		Shadow(0, 10, 30, 0, k.shadow(k.Shadow)).ZIndex(5).Clip()
	// A file dropped on the rail is kept as a file artifact, pinned here (file_face.go).
	if files := rail.DroppedFiles(); files != nil {
		s.keepDropped(files)
	}
	rail.Children(func() {
		if head {
			ui.Row(c).Height(railHeadH).Padding(0, 9, 0, 9).Gap(6).AlignItems(ui.Center).Children(func() {
				pinGlyph(c, k, k.Seal, 12, true)
				ui.Text(c, "PINNED ARTIFACTS").Font(Mono).FontSize(8.5).LetterSpacing(.9).TextColor(k.InkSoft).NoWrap()
				ui.Text(c, fmt.Sprint(len(cards))).Font(Mono).FontSize(8.5).TextColor(k.Dim).Grow(1).TextAlign(ui.End).NoWrap()
			})
			ui.Box(c).Height(1).Background(k.Hair2)
		}
		for _, d := range draws {
			At(ui.Box(c.Key("todo-rail-"+d.cell.card.ID)).Size(d.cell.w, d.cell.h).Clip().Label("Pinned: "+d.t.Title).Children(func() {
				s.railCellView(c, k, d)
			}), float64(d.cell.x), float64(d.cell.y+headOffset))
		}
		s.railDropMark(c, k, draws)
		if foot {
			s.railFoot(c, k, box, W, gridH, footH, len(cards))
		}
		// The artifacts agents are operating, in this rail's bottom right (rail_pip.go).
		s.railPipView(c, k, box, W, gridH)
	})
}

// railCellDraws is each pinned card's cell in a grid w×h, and how it shows:
// the front browser holds the cast; up to railNativeMax-1 others may take web
// views of their own.
func (s *Store) railCellDraws(cards []*Card, geo railGeo, w, h float32) []railCellDraw {
	// The thumbs' names: a cell is named as its card is in the artifacts.
	_, things, _ := s.itemDeck()
	solo := s.rail.sheet != "" && len(cards) == 1
	cols := railCols(len(cards), w, geo.gutter())
	front := railFrontID(cards, s.deep.arts.railFront)
	natives := 0
	out := make([]railCellDraw, 0, len(cards))
	for i, cell := range railGrid(cards, cols, w, h) {
		card := cell.card
		t, ok := things[card.ID]
		if !ok {
			t = thing{FleetAttachment: FleetAttachment{ID: card.ID, Kind: card.Kind, Title: card.Name}}
		}
		d := railCellDraw{cell: cell, t: t, geo: geo, slot: i, front: card.ID == front, solo: solo, cols: cols, n: len(cards), gw: w, gh: h}
		if card.Kind == "browser" && !d.front && natives < railNativeMax-1 {
			d.native = true
			natives++
		}
		out = append(out, d)
	}
	return out
}

// railStackDraws is the design's rail: its cards one under another in one
// column, each at the artifact thumbnail's own proportion (300×220), with 8
// between them; too many for the height shrink to fit rather than overflow.
func (s *Store) railStackDraws(cards []*Card, geo railGeo, w, h float32) []railCellDraw {
	_, things, _ := s.itemDeck()
	n := len(cards)
	if n == 0 {
		return nil
	}
	const gap = 8
	cw := w - 16
	ch := cw * 220 / 300
	if fit := (h - float32(n-1)*gap) / float32(n); ch > fit {
		ch = fit
	}
	if ch < 48 {
		ch = 48
	}
	front := railFrontID(cards, s.deep.arts.railFront)
	solo := s.rail.sheet != "" && n == 1
	if solo {
		// A phone's sheet is the page itself: full width, no margins.
		cw, ch = w, w*220/300
	}
	natives := 0
	out := make([]railCellDraw, 0, n)
	y := float32(0)
	for i, card := range cards {
		t, ok := things[card.ID]
		if !ok {
			t = thing{FleetAttachment: FleetAttachment{ID: card.ID, Kind: card.Kind, Title: card.Name}}
		}
		d := railCellDraw{
			cell: railCell{card: card, x: map[bool]float32{true: 0, false: 8}[solo], y: y, w: cw, h: ch, col: 0, row: i},
			t:    t, geo: geo, slot: i, front: card.ID == front, solo: solo, cols: 1, n: n, gw: w, gh: h,
		}
		if card.Kind == "browser" && !d.front && natives < railNativeMax-1 {
			d.native = true
			natives++
		}
		out = append(out, d)
		y += ch + gap
	}
	return out
}

// railCellView shows a note, a live page or a thumb beside its controls, with
// the hairlines that part it from the cells right of and under it.
func (s *Store) railCellView(c *ui.Context, k Ink, d railCellDraw) {
	w, h := d.cell.w, d.cell.h
	if h <= 0 {
		return
	}
	gutter := float32(0)
	if !d.solo {
		// In the phone's sheet one card's controls live in its head, beside ×,
		// so the page is full width (QA m2, 12-06): no control column.
		gutter = s.railControls(c, k, d)
	}
	bodyW := w - gutter
	At(ui.Box(c).Size(bodyW, h).Clip().Children(func() { s.railBody(c, k, d, bodyW, h) }), float64(gutter), 0)
	ui.Box(c).Absolute().Left(0).Bottom(0).Size(w, 1).Background(k.Hair2).PassThrough()
	if d.cols > 1 && d.cell.col < d.cols-1 {
		ui.Box(c).Absolute().Right(0).Top(0).Size(1, h).Background(k.Hair2).PassThrough()
	}
}

// railBody is the cell's artifact: a note's page; the front browser on the
// app's cast (its web view where it has one); another browser in a web view of
// its own; else its thumb, which a tap makes the front.
func (s *Store) railBody(c *ui.Context, k Ink, d railCellDraw, w, h float32) {
	card, t := d.cell.card, d.t
	switch {
	case card.Kind == "note":
		s.noteBodyIn(c, k, t, card, w, h, false)
		return
	case isFileCard(card):
		s.fileFace(c, k, card, w, h)
		return
	case d.front:
		active := activeBrowserTab(*card)
		v := s.castFor(card.ID, active.ID)
		if s.cast == v {
			s.railCast = v
		}
		v.viewWith(c, k, t.Title+"'s page", w, h, func() { s.m17ExternalButton(c, k, active.URL) })
		return
	}
	if d.native && s.railNative(c, k, card, w, h) {
		return
	}
	tapFeel(ui.Box(c.Key("rail-wake-"+card.ID)).Size(w, h).AlignItems(ui.Center).Justify(ui.Center).
		Label("Show "+t.Title+" live here").Tooltip("Show its page here").
		OnClick(func() { s.deep.arts.railFront = card.ID }), k.Ink, 0).Children(func() {
		s.p2BigThumb(c, k, t)
	})
}

// railControls returns the width it reserves beside the artifact. Short
// cells put the buttons side by side so all three stay within the cell.
func (s *Store) railControls(c *ui.Context, k Ink, d railCellDraw) float32 {
	geo, card, title := d.geo, d.cell.card, d.t.Title
	controls := ui.Column(c)
	width := geo.gutter()
	row := d.cell.h < geo.span()
	if row {
		controls.Row()
		width = geo.span()
	}
	controls.Absolute().Left(0).Top(0).Width(width).Padding(railControlInset).Gap(railControlGap).Children(func() {
		tapFeel(ui.Box(c.Key("rail-full-"+card.ID)).Size(geo.ctl, geo.ctl).Radius(k.R(6)).
			AlignItems(ui.Center).Justify(ui.Center).Focusable().Label("Open "+title+" in full").Tooltip("Open it in full").
			OnClick(func() { s.openItem(card.ID) }), k.Ink, k.R(6)).Children(func() {
			ui.Text(c, "⤢").Font(Mono).FontSize(13).LineHeight(1).TextColor(k.InkSoft).PassThrough()
		})
		s.pinButton(c, k, "rail-pin-"+card.ID, card.ID, title).Size(geo.ctl, geo.ctl).Focusable()
		s.railMoveGrip(c, k, d, row)
	})
	return width
}

// railFoot is the rail's foot row: the fold (beside the crew) and the way to
// the workspace's other artifacts.
func (s *Store) railFoot(c *ui.Context, k Ink, box railBox, w, top, h float32, pinned int) {
	label := railMoreLabel(s.railMoreCount())
	ui.Row(c.Key("rail-foot")).Absolute().Left(0).Top(top).Size(w, h).BorderWidth(1, 0, 0, 0).BorderColor(k.Hair2).
		Padding(0, railControlInset).Gap(railControlGap).AlignItems(ui.Center).Children(func() {
		if box.fold {
			s.railFoldButton(c, k, min(box.geo.ctl, h-2))
		}
		more := ui.Row(c.Key("rail-more")).Grow(1).Height(h - 2).Radius(k.R(6)).AlignItems(ui.Center).Justify(ui.Center).
			Focusable().Label(label).Tooltip("Open the workspace's artifacts").OnClick(s.openRailArtifacts)
		k.focusMarks(more, more.Focused()).Children(func() {
			ui.Text(c, label).Font(Mono).FontSize(11).LineHeight(1).TextColor(k.InkSoft).SingleLine().PassThrough()
		})
	})
}

// railMoreLabel is the foot's words for n artifacts the rail does not show.
func railMoreLabel(n int) string {
	switch {
	case n <= 0:
		return "More artifacts"
	case n == 1:
		return "+ 1 more artifact"
	}
	return fmt.Sprintf("+ %d more artifacts", n)
}

// railMoreCount is how many of the open workspace's artifacts are not pinned.
func (s *Store) railMoreCount() int {
	ids, _, _ := s.itemDeck()
	pinned := make(map[string]bool)
	for _, c := range s.pinnedCards() {
		pinned[c.ID] = true
	}
	n := 0
	for _, id := range ids {
		if !pinned[id] {
			n++
		}
	}
	return n
}

// openRailArtifacts is the foot's press: the sheet gives the stage back, and the zoom walks
// to the Shelf — the artifacts page is gone (owner 12-15).
func (s *Store) openRailArtifacts() {
	s.rail.sheet = ""
	s.showShelf()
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
