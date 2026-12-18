package app

import (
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

// railFoldButton folds the open rail to its strip: the foot row's first control.
func (s *Store) railFoldButton(c *ui.Context, k Ink, side float32) {
	tapFeel(ui.Box(c.Key("rail-fold")).Size(side, side).Radius(k.R(6)).AlignItems(ui.Center).Justify(ui.Center).
		Focusable().Label("Fold the pinned rail").Tooltip("Fold it to the edge").OnClick(func() { s.foldRail(true) }), k.Ink, k.R(6)).Children(func() {
		ui.Text(c, "»").Font(Mono).FontSize(14).LineHeight(1).TextColor(k.InkSoft).PassThrough()
	})
}
