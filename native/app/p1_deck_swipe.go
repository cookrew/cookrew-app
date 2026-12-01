package app

import (
	"math"
	"time"

	"github.com/cookrew/cookrew-app/native/app/zoom"
	"github.com/egoist/mygo/ui"
)

// The agent's full view paged sideways (stage/use-deck-swipe.ts, deck.css; P1):
// a drag by a card's head moves it and brings its neighbour in beside it
// (DeckPreview), a release settles a card on or back (settleStep), and the
// pager's arrows step the same way. The settle is deck.css's transition —
// 360ms, cubic-bezier(.2, .8, .2, 1) — and none with reduced motion. The
// offset belongs to the card in front (dragFrom), so the card that arrives
// is never posed where the old one slid to.

var p1DeckEase = zoom.M15Bezier{X1: 0.2, Y1: 0.8, X2: 0.2, Y2: 1}

type p1Deck struct {
	key      string  // the front card the offset is for
	drag     float64 // card widths; negative is towards the next
	dragging bool
	// the press: where it began, its width (card + gap), whether it took
	press       bool
	x, y, width float64
	t0          time.Time
	active      bool
	from, to    float64 // the settle's transition
	since       time.Time
	moving      bool
	pendingKey  string // a settle that will move the front card
	pendingStep int
	deck        []deckCard // what the grips page (set as the view is built)
	at          int
	timer       *time.Timer
	reduced     bool
	grip        string // the grip the press is on: only it may end the press
}

// p1DeckOffset is the offset shown now for the card in front.
func (d *p1Deck) offset(front string, now time.Time) float64 {
	if d.key != front {
		return 0
	}
	if d.moving {
		t := float64(now.Sub(d.since)) / float64(p1DeckSettleMs*time.Millisecond)
		if t >= 1 {
			return d.to
		}
		return d.from + (d.to-d.from)*p1DeckEase.At(t)
	}
	return d.drag
}

// p1DeckFlush ends a settle that moves the front card: the next card is in
// front, its offset 0 (use-deck-swipe.ts · flush).
func (s *Store) p1DeckFlush() {
	d := &s.p1deck
	if d.timer != nil {
		d.timer.Stop()
		d.timer = nil
	}
	if d.pendingKey == "" {
		return
	}
	key, step := d.pendingKey, d.pendingStep
	d.pendingKey, d.pendingStep = "", 0
	for i, card := range d.deck {
		if card.key == key && i+step >= 0 && i+step < len(d.deck) {
			s.goDeck(d.deck, i+step)
			break
		}
	}
	d.key, d.drag, d.moving = "", 0, false
}

// p1DeckSettle is settle: the cards go to -step (0 is back where they were),
// and after the transition the front card moves.
func (s *Store) p1DeckSettle(step int) {
	d := &s.p1deck
	s.p1DeckFlush()
	if len(d.deck) == 0 {
		return
	}
	front := d.deck[d.at].key
	now := time.Now()
	from := d.offset(front, now)
	d.key, d.from, d.to, d.since, d.moving, d.drag = front, from, float64(-step), now, true, float64(-step)
	if step == 0 {
		return
	}
	d.pendingKey, d.pendingStep = front, step
	if d.reduced {
		s.p1DeckFlush()
		return
	}
	if up := s.update; up != nil {
		d.timer = time.AfterFunc(p1DeckSettleMs*time.Millisecond, func() { up(s.p1DeckFlush) })
	}
}

// p1DeckStep is the pager's arrows and the keys: no step past either end.
func (s *Store) p1DeckStep(by int) {
	d := &s.p1deck
	if d.at+by < 0 || d.at+by > len(d.deck)-1 {
		by = 0
	}
	s.p1DeckSettle(by)
}

// p1DeckGrip is where a drag may start: laid under a card's head (or over a
// whole preview), so the head's own presses keep theirs.
func (s *Store) p1DeckGrip(c *ui.Context, key string, w, h float32) {
	d := &s.p1deck
	grip := ui.Box(c.Key("deck-grip-"+key)).Absolute().Left(0).Top(0).Size(w, h)
	dx, dy, held := grip.Dragged()
	if d.press && d.grip != key {
		return // another card's grip holds the press
	}
	switch {
	case held && len(d.deck) > 1:
		if !d.press {
			d.grip = key
			d.press, d.active, d.x, d.y, d.t0 = true, false, 0, 0, time.Now()
			d.width = float64(w) + p1DeckGap
		}
		d.x += float64(dx) // the pointer's own move: Dragged does not follow the card under it
		d.y += float64(dy)
		if !d.active {
			if math.Abs(d.y) > 8 && math.Abs(d.y) > math.Abs(d.x) {
				d.press = false // a vertical drag is the page's, not the deck's
				return
			}
			if math.Abs(d.x) < 6 {
				return
			}
			s.p1DeckFlush()
			d.active, d.dragging, d.moving = true, true, false
			d.key = d.deck[d.at].key
		}
		beyond := (d.at == 0 && d.x > 0) || (d.at == len(d.deck)-1 && d.x < 0)
		v := d.x
		if beyond {
			v *= 0.35
		}
		d.drag = v / d.width
	case grip.PressCanceled():
		if d.active {
			d.drag = 0
		}
		d.press, d.active, d.dragging = false, false, false
	case d.press:
		// Let go.
		d.press, d.dragging = false, false
		if !d.active {
			return
		}
		d.active = false
		speed := d.x / math.Max(1, float64(time.Since(d.t0).Milliseconds()))
		flick := 0
		if math.Abs(speed) > p1FlickPxMs {
			flick = 1
			if speed < 0 {
				flick = -1
			}
		}
		s.p1DeckSettle(p1SettleStep(d.x/d.width, flick, d.at, len(d.deck)))
	}
}
