package app

import (
	"fmt"
	"math"

	"github.com/egoist/mygo/ui"
)

// THE RAIL TAKES NO SPACE UNTIL ASKED (note-qa F1, F2, 2026-12-06): "pin
// artifacts smooth, switching cards simple, takes no space".
//
// Beside the crew (a desk wide enough for both) the rail folds to a slim edge
// strip with one press (its › at the gutter's foot) and opens with one press
// anywhere on the strip. Folded or open is remembered PER WORKSPACE, and so is
// a width the owner dragged; both keep in the shell's prefs file
// (shell_state.go · cookrew.agents-rail) when the app has one.
//
// Where the rail cannot stand beside the crew (a phone, or a window too narrow
// for both) it is a TAB on the stage's right edge; a tap opens it as a sheet
// over the stage (full width on a phone) with its page and the agents'
// cursors, and its × (or Escape) gives the crew back. The sheet is a look, not
// a setting: it is not remembered.

const (
	// railStripW is the folded rail: the crew gets the rest.
	railStripW = 28.0
	// railTabW, railTabH is the tab's press target on a narrow stage (its face is railTabFaceW wide).
	railTabW, railTabH = 44.0, 72.0
	railTabFaceW       = 24.0
	// railSheetHeadH is the sheet's head: its title and its ×, a thumb's height.
	railSheetHeadH = 44.0
	// railPhoneControl is a control's side in the phone's sheet (a thumb's target).
	railPhoneControl = 44
	// railDragMin is the narrowest a dragged rail goes; railGripW is the grip's press target on its edge.
	railDragMin = 280.0
	railDragMax = 900.0
	railGripW   = 8.0
	// railKeyStep is how far an arrow key moves the grip.
	railKeyStep = 16.0
)

// railPref is one workspace's rail as the owner left it: folded, its dragged
// width, and the order its cards were moved into (rail_grid.go).
type railPref struct {
	Folded bool     `json:"folded,omitempty"`
	Width  float64  `json:"width,omitempty"`
	Order  []string `json:"order,omitempty"`
	// Layout is its groups, tabs and windows (pinned_groups.go); nil until the owner moves one.
	Layout *pdLayout `json:"layout,omitempty"`
}

func (p railPref) empty() bool {
	return !p.Folded && p.Width == 0 && len(p.Order) == 0 && p.Layout == nil
}

// railState is the rail's hands: the prefs by workspace id, the sheet open
// over a narrow stage (the workspace it is open for, "" closed), the edge
// grip's drag, and a cell's grip being dragged (rail_grid.go).
type railState struct {
	prefs map[string]railPref
	sheet string
	// allPins: the new Agents page shows every pinned card, not only the coboard (rail_grid.go).
	allPins bool
	drag    *railDrag
	move    *railMove
	// The pinned groups' hands (pinned_groups_view.go): the tab dragged, the tab whose
	// drag just ended (its click is no click), the sash or window handle held, and where
	// the groups stood (pd, built this frame; pdLast, the frame before: where a drop lands).
	tab        *pdTabDrag
	tabDropped string
	handle     string
	pd, pdLast pdGeo
}

type railDrag struct {
	ws         string
	fromX, rw0 float64
}

// railMode is how the rail stands this frame.
type railMode int

const (
	railNone  railMode = iota // nothing pinned
	railSide                  // open beside the crew
	railStrip                 // folded to the edge strip beside the crew
	railTab                   // a tab over a narrow stage
	railSheet                 // open as a sheet over a narrow stage
)

// railLayout is the rail on a stage w wide: its mode, the width it takes from
// the crew (reserve), and the width it is drawn at (open).
type railLayout struct {
	mode    railMode
	reserve float64
	open    float64
	phone   bool
}

// railGeo is the gutter's controls' size: a pointer's on a desk, a thumb's on a phone.
type railGeo struct{ ctl float32 }

var deskRail = railGeo{ctl: railControlSize}

// railCellControls is a cell's controls: open in full, the pin, the move grip.
const railCellControls = 3

func (g railGeo) gutter() float32 { return g.ctl + 2*railControlInset }
func (g railGeo) span() float32 {
	return railCellControls*g.ctl + (railCellControls-1)*railControlGap + 2*railControlInset
}

// footH is the foot row's height: a desk's, or a thumb's on a phone.
func (g railGeo) footH() float32 { return max(railFootH, g.ctl) }

// railWorkspace is the open workspace's id, when its pinned cards are the ones in memory.
func (s *Store) railWorkspace() string {
	if ws := s.openWorkspace(); ws != nil {
		return ws.ID
	}
	return ""
}

func (s *Store) railPrefOf(ws string) railPref { return s.rail.prefs[ws] }

// setRailPref keeps ws's rail as p, in a new map (the old one may be read
// elsewhere this frame), and writes the prefs file.
func (s *Store) setRailPref(ws string, p railPref) {
	s.holdRailPref(ws, p)
	s.saveShellPrefs()
}

// holdRailPref is setRailPref without the write: a drag writes once, as it ends.
func (s *Store) holdRailPref(ws string, p railPref) {
	if ws == "" {
		return
	}
	next := make(map[string]railPref, len(s.rail.prefs)+1)
	for id, v := range s.rail.prefs {
		next[id] = v
	}
	if p.empty() {
		delete(next, ws)
	} else {
		next[ws] = p
	}
	s.rail.prefs = next
}

// foldRail folds (or opens) the open workspace's rail beside the crew.
func (s *Store) foldRail(folded bool) {
	ws := s.railWorkspace()
	p := s.railPrefOf(ws)
	p.Folded = folded
	s.setRailPref(ws, p)
}

// railOpenW is the rail's width when open beside a crew on a stage w wide:
// the width dragged for this workspace, else 40% between 360 and 560.
func (s *Store) railOpenW(w float64) float64 {
	if dragged := s.railPrefOf(s.railWorkspace()).Width; dragged > 0 {
		return math.Max(railDragMin, math.Min(railDragMax, dragged))
	}
	return math.Max(todoRailMin, math.Min(todoRailMax, w*todoRailShare))
}

// railLayoutAt is how the rail stands on a stage w wide this frame.
func (s *Store) railLayoutAt(w float64) railLayout {
	if len(s.pinnedCards()) == 0 {
		return railLayout{}
	}
	rw := s.railOpenW(w)
	phone := p6Narrow(w)
	if !phone && !p6Narrow(w-rw) {
		if s.railPrefOf(s.railWorkspace()).Folded {
			return railLayout{mode: railStrip, reserve: railStripW, open: rw}
		}
		return railLayout{mode: railSide, reserve: rw, open: rw}
	}
	open := math.Min(w, rw)
	if phone {
		open = w
	}
	if s.rail.sheet != "" && s.rail.sheet == s.railWorkspace() {
		return railLayout{mode: railSheet, open: open, phone: phone}
	}
	return railLayout{mode: railTab, open: open, phone: phone}
}

// railView draws the rail as it stands on a stage w×h.
func (s *Store) railView(c *ui.Context, k Ink, lay railLayout, w, h float64) {
	switch lay.mode {
	case railNone:
		s.rail.sheet = "" // the last card unpinned: the next pin starts at the tab
	case railSide:
		s.todoRail(c, k, w-lay.open, lay.open, h) // its foot holds the fold (todo_rail.go · railFoot)
		s.railGrip(c, k, w, lay.open, h)
	case railStrip:
		s.railEdgeStrip(c, k, w, h)
	case railTab:
		s.railEdgeTab(c, k, w, h)
	case railSheet:
		s.railSheetView(c, k, lay, w, h)
	}
}

// railName is what the strip and the tab say they open: the rail's front card
// (its live browser, else its first card), and how many more.
func (s *Store) railName() string {
	cards := s.railCards()
	if len(cards) == 0 {
		return ""
	}
	front := cards[0]
	frontID := railFrontID(cards, s.deep.arts.railFront)
	for _, c := range cards {
		if c.ID == frontID {
			front = c
		}
	}
	_, things, _ := s.itemDeck()
	name := front.Name
	if t, ok := things[front.ID]; ok {
		name = t.Title
	}
	if more := len(cards) - 1; more > 0 {
		return fmt.Sprintf("%s and %d more", name, more)
	}
	return name
}

// railFoldButton folds the open rail to its strip: the foot row's first control.
func (s *Store) railFoldButton(c *ui.Context, k Ink, side float32) {
	tapFeel(ui.Box(c.Key("rail-fold")).Size(side, side).Radius(k.R(6)).AlignItems(ui.Center).Justify(ui.Center).
		Focusable().Label("Fold the pinned rail").Tooltip("Fold it to the edge").OnClick(func() { s.foldRail(true) }), k.Ink, k.R(6)).Children(func() {
		ui.Text(c, "»").Font(Mono).FontSize(14).LineHeight(1).TextColor(k.InkSoft).PassThrough()
	})
}

// railEdgeStrip is the folded rail: the stage's right 28, one press anywhere opens it again.
func (s *Store) railEdgeStrip(c *ui.Context, k Ink, w, h float64) {
	n := len(s.pinnedCards())
	tapFeel(ui.Column(c.Key("rail-strip")).Absolute().Left(float32(w-railStripW)).Top(0).Size(railStripW, float32(h)).
		Background(k.GlassCard()).BorderWidth(0, 0, 0, 1).BorderColor(k.Hair2).ZIndex(5).AlignItems(ui.Center).Padding(10, 0).Gap(6).
		Focusable().Label("Open the pinned "+s.railName()).Tooltip("Open the pinned rail").OnClick(func() { s.foldRail(false) }), k.Ink, 0).Children(func() {
		pinGlyph(c, k, k.Seal, 14, true)
		if n > 1 {
			ui.Text(c, fmt.Sprint(n)).Font(Mono).FontSize(10).TextColor(k.InkSoft).PassThrough()
		}
		ui.Box(c).Grow(1).PassThrough()
		ui.Text(c, "«").Font(Mono).FontSize(14).LineHeight(1).TextColor(k.InkSoft).PassThrough()
		ui.Box(c).Grow(1).PassThrough()
	})
}

// railEdgeTab is the rail on a narrow stage: a tab on its right edge, a thumb's target; a tap opens the sheet.
func (s *Store) railEdgeTab(c *ui.Context, k Ink, w, h float64) {
	top := math.Max(0, (h-railTabH)/2)
	ws := s.railWorkspace()
	tapFeel(ui.Row(c.Key("rail-tab")).Absolute().Left(float32(w-railTabW)).Top(float32(top)).Size(railTabW, railTabH).ZIndex(6).
		Justify(ui.End).Focusable().Label("Open the pinned "+s.railName()).Tooltip("Open the pinned rail").
		OnClick(func() {
			// One sheet at a time on a phone: the pinned page takes the screen
			// from a role's detail or review (role_sheet.go closes this one the
			// other way, with s.rail.sheet = "").
			s.roles.detail, s.roles.review = nil, nil
			s.rail.sheet = ws
		}), k.Ink, 0).Children(func() {
		ui.Column(c).Size(railTabFaceW, railTabH).Background(k.GlassCard()).Border(1, k.Hair2).Radius(k.R(12)).
			Shadow(0, 4, 12, 0, k.shadow(k.ShadowSm)).AlignItems(ui.Center).Justify(ui.Center).Gap(6).PassThrough().Children(func() {
			pinGlyph(c, k, k.Seal, 14, true)
			ui.Text(c, "«").Font(Mono).FontSize(13).LineHeight(1).TextColor(k.InkSoft).PassThrough()
		})
	})
}

// railSheetView is the rail open over a narrow stage: a head with its name and ×, then the rail's sections.
func (s *Store) railSheetView(c *ui.Context, k Ink, lay railLayout, w, h float64) {
	close := func() { s.rail.sheet = "" }
	if c.Shortcut(0, ui.KeyEscape) {
		close()
	}
	x, W := float32(w-lay.open), float32(lay.open)
	geo := deskRail
	if lay.phone {
		geo = railGeo{ctl: railPhoneControl}
	}
	// No border of its own: the rail inside draws the hairline along its left.
	ui.Box(c.Key("rail-sheet")).Absolute().Left(x).Top(0).Size(W, float32(h)).Background(k.GlassCard()).
		Shadow(0, 10, 28, 0, k.shadow(k.Shadow)).ZIndex(60).Label("Pinned").
		OnClick(func() {}).Children(func() {
		ui.Row(c).Absolute().Left(0).Top(0).Size(W, railSheetHeadH).Padding(0, 4, 0, 12).Gap(6).AlignItems(ui.Center).Children(func() {
			pinGlyph(c, k, k.Seal, 14, true)
			ui.Text(c, s.railName()).Font(k.face()).FontSize(14).FontWeight(600).TextColor(k.Ink).SingleLine().Grow(1).Shrink(1)
			// One card: its two controls sit here, not in a column over the page.
			// More: each cell keeps its own (railSheetSolo).
			if cards := s.railCards(); len(cards) == 1 {
				front := cards[0]
				ctl := float32(railSheetHeadH)
				tapFeel(ui.Box(c.Key("rail-full-"+front.ID)).Size(ctl, ctl).Radius(k.R(6)).AlignItems(ui.Center).Justify(ui.Center).
					Focusable().Label("Open "+front.Name+" in full").Tooltip("Open it in full").
					OnClick(func() { s.openItem(front.ID) }), k.Ink, k.R(6)).Children(func() {
					ui.Text(c, "⤢").Font(Mono).FontSize(15).LineHeight(1).TextColor(k.InkSoft).PassThrough()
				})
				s.pinButton(c, k, "rail-pin-"+front.ID, front.ID, front.Name).Size(ctl, ctl).Focusable()
			}
			tapFeel(ui.Box(c.Key("rail-sheet-close")).Size(railSheetHeadH, railSheetHeadH).AlignItems(ui.Center).Justify(ui.Center).
				Focusable().Label("Back to the crew").Tooltip("Back to the crew").OnClick(close), k.Ink, 0).Children(func() {
				ui.Text(c, "×").Font(Mono).FontSize(18).LineHeight(1).TextColor(k.Ink).PassThrough()
			})
		})
		ui.Box(c).Absolute().Left(0).Top(railSheetHeadH).Size(W, 1).Background(k.Hair2)
		s.todoRailAt(c, k, railBox{geo: geo, x: 0, y: railSheetHeadH + 1, w: float64(W), h: h - railSheetHeadH - 1})
	})
}

// railGrip is the open rail's left edge: dragged (or moved with the arrow keys
// while focused) it sets this workspace's width, the crew keeping a desk's.
func (s *Store) railGrip(c *ui.Context, k Ink, w, rw, h float64) {
	ws := s.railWorkspace()
	maxW := math.Min(railDragMax, w-p6NarrowW-1)
	sized := func(v float64) railPref {
		p := s.railPrefOf(ws)
		p.Width = math.Round(math.Max(railDragMin, math.Min(maxW, v)))
		return p
	}
	dragging := s.rail.drag != nil && s.rail.drag.ws == ws
	col := ui.Transparent
	if dragging {
		col = k.Seal
	}
	// The event's X is in the grip's box as this frame laid it; the drag runs in the stage's.
	left := w - rw - railGripW/2
	grip := ui.Box(c.Key("rail-grip")).Absolute().Left(float32(left)).Top(0).Size(railGripW, float32(h)).ZIndex(7).
		Cursor(ui.CursorResizeColumn).Role(ui.RoleSeparator).Focusable().Label("Resize the pinned rail").Tooltip("Drag to resize the rail").
		HandleInput(func(ev ui.InputEvent) bool {
			at := left + float64(ev.X)
			switch ev.Kind {
			case ui.InputPointerDown:
				s.rail.drag = &railDrag{ws: ws, fromX: at, rw0: rw}
				return true
			case ui.InputPointerMove:
				if d := s.rail.drag; d != nil && d.ws == ws {
					s.holdRailPref(ws, sized(d.rw0-(at-d.fromX)))
					return true
				}
			case ui.InputPointerUp:
				if s.rail.drag != nil {
					s.rail.drag = nil
					s.saveShellPrefs()
					return true
				}
			case ui.InputKeyDown:
				switch ev.Key {
				case ui.KeyLeft:
					s.setRailPref(ws, sized(rw+railKeyStep))
					return true
				case ui.KeyRight:
					s.setRailPref(ws, sized(rw-railKeyStep))
					return true
				}
			}
			return false
		})
	if grip.Focused() {
		s.ak.ownArrows = true // its arrows are its own (agent_keys.go · akKeys)
	}
	grip.Draw(func(p *ui.Painter, r ui.Rect) {
		p.Fill(ui.Rect{X: r.X + r.W/2 - 1, Y: r.Y, W: 2, H: r.H}, col, 0)
	})
}
