package app

import (
	"math"

	"github.com/egoist/mygo/ui"
)

// M17 · routing/SetupScreen.tsx (with routing/screen-fit.ts): a Setup card's
// line runs in a terminal of its own, in its PHOSPHOR palette, and the pane
// SHRINKS ITS TYPE TO SHOW THE SCREEN: `whole` for a question, `width` for a
// shell. It is its own screen because the first run has no other terminal on
// screen, and a young shell's prompt is far above the bottom of a tall grid
// (the pane keeps the cursor's row when the pane stops on a password prompt).

const (
	m17SetupBase  = 12.0 // SetupScreen.tsx · FONT_SIZE
	m17SetupSmall = 6.0  // screen-fit.ts · SMALLEST
	m17SetupStep  = 0.5  // screen-fit.ts · STEP
	// m17SetupScreen is the screen's palette in term-themes.json: SetupScreen.tsx ·
	// PHOSPHOR over xterm's defaults (parity/oracle/term-themes.mjs), not the skin
	// of that name.
	m17SetupScreen = "setup"
	// .cr-routing-screen's padding: 6px 0 6px 8px.
	m17SetupPadX, m17SetupPadY = 8.0, 6.0
	// What a row and a cell of JetBrains Mono take, per point of type: its advance
	// is 600/1000 em, and xterm sets a row at the face's ascent and descent.
	m17SetupAdvance, m17SetupRow = 0.6, 1.23
)

// m17FitFontSize is screen-fit.ts · fitFontSize.
func m17FitFontSize(screenW, screenH, boxW, boxH, current, base float64, whole bool) float64 {
	if screenW <= 0 || screenH <= 0 || boxW <= 0 || boxH <= 0 {
		return current
	}
	scale := boxW / screenW
	if whole {
		scale = math.Min(scale, boxH/screenH)
	}
	size := math.Floor((current*scale)/m17SetupStep) * m17SetupStep
	return math.Min(base, math.Max(m17SetupSmall, size))
}

// m17ShrunkFontSize is screen-fit.ts · shrunkFontSize: never larger than it was.
func m17ShrunkFontSize(screenW, screenH, boxW, boxH, current, base float64, whole bool) float64 {
	return math.Min(current, m17FitFontSize(screenW, screenH, boxW, boxH, current, base, whole))
}

// m17CursorScrollTop is screen-fit.ts · cursorScrollTop: how far a prompting
// pane scrolls so the cursor's row is in it.
func m17CursorScrollTop(cursorRow, rows, screenHeight, boxHeight, padding float64) float64 {
	if rows <= 0 || screenHeight <= 0 {
		return 0
	}
	foot := ((cursorRow+1)*screenHeight)/rows + padding
	return math.Max(0, foot-boxHeight)
}

// m17SetupPane is the line's terminal: its own screen, fitted to the box
// it stands in, its own keys.
func (s *Store) m17SetupPane(c *ui.Context, k Ink, terminalID string, w, h float32, prompting bool) ui.Element {
	t := s.termOfSkin(&FleetAgent{ID: terminalID}, k, m17SetupScreen)
	if t.Err != nil {
		return ui.Text(c, s.setupRunLast(terminalID)).Font(k.mono()).FontSize(12).TextColor(k.Ink).Padding(12)
	}
	// The size it shows the screen at: `whole` while it asks something, the
	// width alone for a shell (SetupScreen.tsx · fit).
	if f, ok := t.Scr.(interface{ SetFont(float32) }); ok {
		cols, rows := t.Scr.Size()
		whole := prompting || s.setupRunAsking(terminalID)
		// The screen as drawn at full size, against the box inside its padding:
		// screen-fit.ts measures pixels, not cells.
		screenW, screenH := float64(cols)*m17SetupAdvance*m17SetupBase, float64(rows)*m17SetupRow*m17SetupBase
		size := m17ShrunkFontSize(screenW, screenH, float64(w)-m17SetupPadX, float64(h)-2*m17SetupPadY, m17SetupBase, m17SetupBase, whole)
		f.SetFont(float32(size))
	}
	return t.Scr.View(c.Key("setup-term-"+terminalID), "Setup pane")
}

// setupRunLast is the line's last words, for a pane with no screen.
func (s *Store) setupRunLast(terminalID string) string {
	if r := s.setupRun; r != nil && r.card == terminalID {
		return r.lastLine
	}
	return "Running…"
}

// setupRunAsking is whether the line's pane waits on a question (a menu, or a
// password), which is the moment the whole screen has to be in the box.
func (s *Store) setupRunAsking(terminalID string) bool {
	act, ok := s.Activity[terminalID]
	if !ok {
		return false
	}
	return act.Phase == "waiting" || waitChoiceOf(act) != nil
}
