package app

import (
	"context"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// The pin is the card's own `pinned` (node:update {pinned}). The card takes it
// at once, so the Agents rail answers in the same frame. A pin the Mac refuses
// is taken back with the reason shown.

const (
	pinSize = 22
	// pinTapMin is a pin's press target where a finger presses it (a phone): 44 pt.
	pinTapMin = 44

	// railNoteH is a pinned note's height in a rail it shares with a live page.
	railNoteH = 220
	// railBrowserStackH is a browser waiting its turn: its head over its 108 thumb, 8 above and below.
	railBrowserStackH = 40 + 108 + 16
	// railLiveMin is the share of the rail the live page keeps however many cards stack over it.
	railLiveMin = 0.4
)

// setPinned pins card id into the Agents view's rail, or takes it out.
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
	if !on {
		// The page was warm for the rail: unpinning ends its stream at once,
		// wherever the app stands (todo_rail.go · closeCastUnlessPinned).
		if s.cast != nil && s.cast == s.railCast && s.cast.id == id {
			s.closeCast()
		}
		if st.railFront == id {
			st.railFront = ""
		}
	}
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
			// Its full view says it under its head (item.go); the Agents view has no artifacts column to say it in.
			st.pinErr, st.pinErrFor = st.err, id
			s.Err = st.err
		})
	}()
}

// pinButton is the pin as a 22 button: outlined to pin, filled in the seal while pinned (a tap unpins).
func (s *Store) pinButton(c *ui.Context, k Ink, key, id, title string) ui.Element {
	card := s.itemCard(id)
	pinned := card != nil && card.Pinned
	label, tip, col := "Pin "+title, "Pin it into the Agents view", k.InkSoft
	if pinned {
		label, tip, col = "Unpin "+title, "Take it out of the Agents view", k.Seal
	}
	// Until the canvas holds the card there is nothing to pin: the pin shows, but does not take a press.
	button := ui.Box(c.Key(key)).Size(pinSize, pinSize).Radius(k.R(6)).AlignItems(ui.Center).Justify(ui.Center).Focusable().Label(label).Tooltip(tip).
		Disabled(card == nil).OnClick(func() { s.setPinned(id, !pinned) })
	return k.focusMarks(button, card != nil && button.Focused()).Children(func() {
		pinGlyph(c, k, col, 14, pinned)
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

// firstBrowser is the index of the first browser among cards, -1 for none.
func firstBrowser(cards []*Card) int {
	for i, c := range cards {
		if c.Kind == "browser" {
			return i
		}
	}
	return -1
}

// railSections lays the pinned cards down a rail h tall. The app holds one live page at a time (cast.go ·
// s.cast), so one browser is live: front, when it is a pinned browser (tapped live in the rail), else the
// first pinned one. It takes what is left at the foot; the other cards stack over it in the canvas's order,
// a note railNoteH tall and a browser as its thumb, squeezed alike when they would leave the live page less
// than railLiveMin of the rail. With no browser pinned, the notes share the rail evenly.
func railSections(cards []*Card, front string, h float32) []railSection {
	if len(cards) == 0 {
		return nil
	}
	live := -1
	for i, c := range cards {
		if c.Kind == "browser" && c.ID == front {
			live = i
		}
	}
	if live < 0 {
		live = firstBrowser(cards)
	}
	out := make([]railSection, 0, len(cards))
	if live < 0 {
		each := h / float32(len(cards))
		for i, c := range cards {
			out = append(out, railSection{card: c, top: each * float32(i), h: each})
		}
		return out
	}
	top := float32(0)
	for i, c := range cards {
		if i == live {
			continue
		}
		sh := float32(railBrowserStackH)
		if c.Kind == "note" {
			sh = railNoteH
		}
		out = append(out, railSection{card: c, top: top, h: sh})
		top += sh
	}
	if most := h * (1 - railLiveMin); top > most {
		scale, at := most/top, float32(0)
		for i := range out {
			out[i].top, out[i].h = at, out[i].h*scale
			at += out[i].h
		}
		top = most
	}
	return append(out, railSection{card: cards[live], top: top, h: h - top, live: true})
}
