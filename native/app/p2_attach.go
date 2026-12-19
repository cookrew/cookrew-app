package app

import "github.com/egoist/mygo/ui"

// An agent's browser or note opened under its transcript (AttachPanel.tsx,
// attach-view.ts; agent-roster.css · .popout-main.split): a thumb in the
// sheet's artifacts column toggles it, the panel takes the lower part of the
// body and the transcript the rest, and Minimize folds it away. A note reads
// as the item page's note does (noteBody) with its glyph and name at the head;
// a browser is the page with its own chrome (browserBody).

// p2ToggleAttach opens item under agent's transcript, or folds it if it is the one showing.
func (s *Store) p2ToggleAttach(agent, item string) {
	st := &s.deep.arts
	if st.open == item && st.openFor == agent {
		st.open, st.openFor = "", ""
		return
	}
	st.open, st.openFor = item, agent
}

// p2Minimize folds the page or note away from wherever it shows: the split under a
// transcript, or its own sheet.
func (s *Store) p2Minimize() {
	if s.item == "" && s.deep.arts.open != "" {
		s.deep.arts.open, s.deep.arts.openFor = "", ""
		return
	}
	s.openItem("")
}

// p2Attached is the artifact shown under a's transcript, while it is still a's.
func (s *Store) p2Attached(a *FleetAgent) *thing {
	st := &s.deep.arts
	if st.open == "" || st.openFor != a.ID {
		return nil
	}
	for _, t := range s.artsOf(a) {
		if t.ID == st.open {
			t := t
			return &t
		}
	}
	return nil
}

// p2Cut is the transcript's share of a body h tall: both halves flex 1 1 0, the transcript's
// basis carrying its 40 at the foot and the panel's head 6 more (measured: 285 of 524).
func p2Cut(h float32) float32 { return h - (h-46)/2 }

// p2AttachPanel draws the open artifact in the lower part of a body w×h, and the status
// line over it (it floats at the body's foot, over whatever is there: TerminalOverlay).
func (s *Store) p2AttachPanel(c *ui.Context, k Ink, a *FleetAgent, t *thing, w, h float32) {
	if t == nil {
		return
	}
	cut := s.deep.arts.cut
	ph := h - cut
	ui.Box(c).Absolute().Left(0).Top(cut).Size(w, ph).Background(k.Card).Key("attach-" + t.ID).Children(func() {
		card := s.itemCard(t.ID)
		// Its small head carries the card's keys: open it in full, full screen, fold it away (art_full.go).
		agent, item := a.ID, t.ID
		s.pageAt = pageKeys{open: true, away: func() { s.p2ToggleAttach(agent, item) }}
		defer func() { s.pageAt = pageKeys{} }()
		if t.Kind == "note" {
			s.noteBody(c, k, *t, card, w, ph)
			// .attach-note-head: the note's glyph and its name, 600 12px in the sheet's serif.
			ui.Row(c).Absolute().Left(10).Top(0).Height(31).Gap(6).AlignItems(ui.Center).PassThrough().Children(func() {
				k.CrGlyph(c, "note", k.Ink, 14)
				ui.Text(c, t.Title).Font(k.face()).FontSize(12).FontWeight(600).LineHeight(1.2).TextColor(k.Ink).NoWrap()
			})
			return
		}
		s.browserBody(c, k, *t, card, w, ph)
	})
	act := s.activityOf(*a)
	phase := a.Phase
	if act != nil {
		phase = act.Phase
	}
	if s.lookOf(a) != LookLive && (phase == "thinking" || phase == "waiting") {
		s.chatStatus(c, k, a, act, phase, w, h-31.5)
	}
}

// p2Grounded is a screen that draws its grid's ground itself (the desktop's, p2_term_ground.go): the
// body paints it under the terminal. The browser's cell grid paints its own.
type p2Grounded interface {
	Ground(p *ui.Painter, r ui.Rect, around ui.Color)
}
