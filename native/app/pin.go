package app

import (
	"context"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// The pin is the card's own `pinned` (POST /api/nodes/:id {pinned}). The card takes it
// at once, so the Shelf and the artifact pane answer in the same frame
// (artifact_pinned.go, artifact_pane.go). A pin the Mac refuses is taken back
// with the reason shown.

const (
	pinSize = 22
	// pinTapMin is a pin's press target where a finger presses it (a phone): 44 pt.
	pinTapMin = 44
)

// setPinned pins card id (first in the Shelf, the pane's own card), or takes the pin off.
func (s *Store) setPinned(id string, on bool) {
	card := s.itemCard(id)
	if card == nil || card.Pinned == on {
		return
	}
	st := &s.deep.arts
	if st.pinErrFor == id {
		st.pinErr, st.pinErrFor = "", "" // asked again: the old refusal is over
	}
	nodes, ok := s.src.(source.Nodes)
	if !ok || s.ctx == nil {
		st.err, st.errAgent = "This build cannot pin a card.", s.full
		st.pinErr, st.pinErrFor = st.err, id
		return
	}
	was := card.Pinned
	card.Pinned = on
	ctx := s.ctx
	go func() {
		ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
		defer cancel()
		err := nodes.UpdateNode(ctx, id, map[string]any{"pinned": on})
		if err == nil {
			return
		}
		s.update(func() {
			if c := s.itemCard(id); c != nil && c.Pinned == on {
				c.Pinned = was
			}
			verb := "pinned"
			if !on {
				verb = "unpinned"
			}
			st.err, st.errAgent = "That card could not be "+verb+": "+err.Error(), s.full
			// Its card says it under its head (artifact_card.go · pinRefusal).
			st.pinErr, st.pinErrFor = st.err, id
			s.Err = st.err
		})
	}()
}

// pinButton is the pin as a 22 button: outlined to pin, filled in the seal while pinned (a tap unpins).
func (s *Store) pinButton(c *ui.Context, k Ink, key, id, title string) ui.Element {
	return s.pinButtonIn(c, k, key, id, title, pinSize, slop{})
}

// pinButtonIn is the pin d square, taking its press as far past that as sl says (hit_slop.go).
func (s *Store) pinButtonIn(c *ui.Context, k Ink, key, id, title string, d float32, sl slop) ui.Element {
	card := s.itemCard(id)
	pinned := card != nil && card.Pinned
	label, tip, col := "Pin "+title, "Pin it: first in the Shelf, and shown beside the conversation", k.InkSoft
	if pinned {
		label, tip, col = "Unpin "+title, "Take the pin off", k.Seal
	}
	// Until the canvas holds the card there is nothing to pin: the pin shows, but does not take a press.
	button := slopBox(c.Key(key), d, d, sl).Radius(k.R(6)).Focusable().Label(label).Tooltip(tip).
		Disabled(card == nil).OnClick(func() { s.setPinned(id, !pinned) })
	return k.focusMarksIn(button, card != nil && button.Focused(), sl).Children(func() {
		slopFace(pinGlyph(c, k, col, 14, pinned))
	})
}

// pinGlyph is a pushpin size square: a round-shouldered head over its bar and needle, filled when pinned.
func pinGlyph(c *ui.Context, k Ink, col ui.Color, size float32, filled bool) ui.Element {
	return ui.Box(c).Size(size, size).PassThrough().Draw(func(p *ui.Painter, r ui.Rect) {
		u := r.W / 16
		at := func(x, y float32) (float32, float32) { return r.X + x*u, r.Y + y*u }
		head := new(ui.Path)
		head.MoveTo(at(5.5, 1.5)).LineTo(at(10.5, 1.5)).LineTo(at(10.5, 7.5)).LineTo(at(12.5, 9.5)).
			LineTo(at(3.5, 9.5)).LineTo(at(5.5, 7.5)).Close()
		lineCap, headWidth, needleWidth := ui.RoundCap, float32(1.3), float32(1.4)
		if k.squareChrome() {
			lineCap, headWidth, needleWidth = ui.ButtCap, 1.5, 1.5
		}
		if filled {
			p.FillPath(head, col)
		} else {
			p.StrokePath(head, headWidth*u, col)
		}
		needle := new(ui.Path).Cap(lineCap)
		needle.MoveTo(at(8, 9.5)).LineTo(at(8, 15))
		p.StrokePath(needle, needleWidth*u, col)
	})
}
