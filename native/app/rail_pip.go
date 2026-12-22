package app

import (
	"encoding/json"
	"math"
	"strings"
	"time"

	"github.com/egoist/mygo/ui"
)

// THE ARTIFACTS AGENTS ARE OPERATING (owner 12-09, the approved demo, in the
// product): while an agent runs commands on an artifact, that artifact shows as
// a picture inside the pinned rail's bottom right corner — the artifact's own
// thumbnail (the rail's cell), the agent's ring, its cursor on the point it
// acted at, and the command it is running. The newest is in front; three at
// most. When the agent finishes or begins waiting on the owner, the picture
// flies to the bar's artifacts group and goes — the HITL box's own faces are
// what records that an artifact changed.
//
// REWRITE, 12-09 (the first one flickered). Rules that keep it still:
//   - a picture appears on a command and lives at least railPipMinDwell, so a
//     turn's phase flapping or a signal's ageing can never make it blink;
//   - it leaves only for a wait (after its dwell), or after railPipQuiet with no
//     command at all — never because a turn ended;
//   - a new command updates the same picture, including during its flight.

const (
	railPipMax      = 3
	railPipRatio    = 300.0 / 220.0 // the rail cell's own proportion (300×220)
	railPipMaxW     = 240
	railPipMinW     = 96
	railPipStack    = 10
	railPipRise     = 420 * time.Millisecond
	railPipMinDwell = 5 * time.Second
	railPipQuiet    = 30 * time.Second
	railPipLeave    = 650 * time.Millisecond
)

type railPipPhase int

const (
	railPipRising railPipPhase = iota
	railPipLive
	railPipLeaving
)

// railPipFace is what the preview shows while its first screenshot is pending.
func (s *Store) railPipFace(c *ui.Context, k Ink, card *Card, t thing, w, h float32) {
	if card.Kind == "note" {
		s.noteBodyIn(c, k, t, card, w, h, false)
		return
	}
	railDesignFace(c, k, t, card, w, h)
}

// railPipKeep keeps the newest picture of a card for its operating picture (called as frames arrive).
func (s *Store) railPipKeep(card string, img ui.ImageSource) {
	if img == nil {
		return
	}
	if s.railPip.frames == nil {
		s.railPip.frames = map[string]ui.ImageSource{}
	}
	s.railPip.frames[card] = img
	for len(s.railPip.frames) > 12 {
		for k := range s.railPip.frames {
			delete(s.railPip.frames, k)
			break
		}
	}
}

type railPipItem struct {
	card    string
	agent   string
	verb    string
	x, y    float64
	pointed bool
	acted   time.Time
	stepAt  int64
	still   ui.ImageSource // the newest step screenshot that arrived
	shotAt  int64          // the step still is of: until it is stepAt, the page may have moved
	first   time.Time
	phase   railPipPhase
	land    time.Time
	needs   bool
	// Where it stood last frame while live, in the stage's coordinates: where its flight starts.
	sx, sy, sw, sh float64
	seen           bool
}

type railPipState struct {
	// The panel's edge resize.
	resizing bool
	resizeW  float64

	items  []*railPipItem            // oldest first; the last is the newest
	frames map[string]ui.ImageSource // cached cast frames used until a step's own screenshot arrives
	// The bar's box as the last frame laid it out, in the stage's coordinates: where a
	// picture flies to when the artifacts group has no face for its card.
	barX, barY, barW, barH float64
	haveBar                bool
}

// railPipHolds is whether a picture of card is up or in flight: its face in the bar's
// artifacts group waits for it to land (dock.go).
func (s *Store) railPipHolds(card string) bool {
	for _, it := range s.railPip.items {
		if it.card == card {
			return true
		}
	}
	return false
}

func (p *railPipState) find(card string) *railPipItem {
	for _, it := range p.items {
		if it.card == card {
			return it
		}
	}
	return nil
}

// railPipActed starts or updates the card's preview, even when there is no cursor to draw.
func (s *Store) railPipActed(sig useSignalIn, cursors []agentCursor, now time.Time) {
	if s.itemCard(sig.Card) == nil {
		return
	}
	it := s.railPip.find(sig.Card)
	if it == nil {
		it = &railPipItem{card: sig.Card, first: now, phase: railPipRising}
		s.railPip.items = append(s.railPip.items, it)
	} else if it.phase == railPipLeaving {
		// Called back mid-flight: it comes back in front, rising from where it was.
		it.phase, it.first, it.seen = railPipRising, now, false
	}
	s.railPipToFront(it)
	it.agent, it.verb, it.acted, it.stepAt = sig.Agent, sig.Verb, now, sig.At
	it.needs, it.pointed = false, false
	// Only a step that pointed somewhere draws a cursor: a read or a scroll would put
	// the last point on a page that has moved under it.
	if sig.Point == nil {
		return
	}
	for _, cur := range cursors {
		if cur.Agent == sig.Agent {
			it.x, it.y, it.pointed = cur.X, cur.Y, true
			break
		}
	}
}

// railPipToFront makes it the newest picture: drawn in front, the last to leave.
func (s *Store) railPipToFront(it *railPipItem) {
	items := make([]*railPipItem, 0, len(s.railPip.items))
	for _, other := range s.railPip.items {
		if other != it {
			items = append(items, other)
		}
	}
	s.railPip.items = append(items, it)
}

// railPipStepFrame accepts the screenshot only for the command this preview is showing.
func (s *Store) railPipStepFrame(raw json.RawMessage) {
	var frame struct {
		Card string `json:"card"`
		At   int64  `json:"at"`
		JPEG []byte `json:"jpeg"`
	}
	if len(raw) > 512<<10 || json.Unmarshal(raw, &frame) != nil || frame.At <= 0 {
		return
	}
	it := s.railPip.find(frame.Card)
	if it == nil || it.stepAt != frame.At {
		return
	}
	if img, err := ui.DecodeBitmap(frame.JPEG); err == nil {
		it.still, it.shotAt = img, frame.At
	}
}

// railPipUpdate advances the pictures through their dwell and flight.
func (s *Store) railPipUpdate(now time.Time) {
	for _, it := range s.railPip.items {
		switch it.phase {
		case railPipRising:
			if now.Sub(it.first) >= railPipRise {
				it.phase = railPipLive
			}
		case railPipLive:
			// A wait on the owner, once it has had its dwell; or a card with no command for the
			// whole quiet window. Never a turn's end, never an idle blip.
			needs := false
			if a, ok := s.Activity[it.agent]; ok && a.Phase == "waiting" {
				needs = true
			}
			settled := now.Sub(it.first) >= railPipMinDwell
			if settled && (needs || now.Sub(it.acted) > railPipQuiet) {
				it.needs, it.phase, it.land = needs, railPipLeaving, now
			}
		}
	}
	// At most three live: the oldest goes, after its dwell.
	live := 0
	for _, it := range s.railPip.items {
		if it.phase != railPipLeaving {
			live++
		}
	}
	for _, it := range s.railPip.items {
		if live <= railPipMax {
			break
		}
		if it.phase != railPipLeaving && now.Sub(it.first) >= railPipMinDwell {
			it.phase, it.land = railPipLeaving, now
			live--
		}
	}
	out := s.railPip.items[:0]
	for _, it := range s.railPip.items {
		if s.itemCard(it.card) != nil && (it.phase != railPipLeaving || now.Sub(it.land) < railPipLeave) {
			out = append(out, it)
		}
	}
	clear(s.railPip.items[len(out):])
	s.railPip.items = out
}

// railPipDue is what the pictures need of the frames to come: one each refresh while a
// picture rises or flies, else one when the next of them changes phase (wait; 0 with
// nothing due). A picture at rest moves nothing, and asks for nothing until then.
func railPipDue(items []*railPipItem, now time.Time) (moving bool, wait time.Duration) {
	var next time.Time
	for _, it := range items {
		var at time.Time
		switch {
		case it.phase == railPipRising, it.phase == railPipLeaving && it.seen:
			moving = true
			continue
		case it.phase == railPipLeaving:
			at = it.land.Add(railPipLeave) // never drawn: nothing flies, it is let go then
		case now.Sub(it.first) < railPipMinDwell:
			at = it.first.Add(railPipMinDwell)
		default:
			at = it.acted.Add(railPipQuiet + time.Millisecond)
		}
		if next.IsZero() || at.Before(next) {
			next = at
		}
	}
	if moving || next.IsZero() {
		return moving, 0
	}
	return false, max(next.Sub(now), time.Millisecond)
}

// railPipWake asks for those frames (after railPipUpdate, once a frame). Before, every
// frame with a picture up asked for the next: a crew that kept writing to one card kept
// the whole page building, a core's worth.
func (s *Store) railPipWake(c *ui.Context) {
	switch moving, wait := railPipDue(s.railPip.items, c.Now()); {
	case moving:
		c.Invalidate()
	case wait > 0:
		c.After(wait)
	}
}

// railPipView draws the live pictures inside the panel's box, its bottom right corner,
// newest in front. A leaving picture is not drawn here: it flies over the whole
// stage, out of the panel, to the bar (railPipFlights).
func (s *Store) railPipView(c *ui.Context, k Ink, box railBox, w, h float32) {
	now := c.Now()
	if len(s.railPip.items) == 0 {
		return
	}
	pw := float32(math.Min(float64(w)-20, railPipMaxW))
	if pw < railPipMinW {
		pw = float32(math.Max(float64(w)-12, 60))
	}
	ph := pw / railPipRatio
	baseX := float64(w) - float64(pw) - 10
	baseY := float64(h) - float64(ph) - 10
	live := 0
	for _, it := range s.railPip.items {
		if it.phase != railPipLeaving {
			live++
		}
	}
	idx := 0
	for _, it := range s.railPip.items {
		if it.phase == railPipLeaving {
			continue
		}
		depth := live - 1 - idx
		idx++
		x, y := baseX+float64(depth*railPipStack), baseY-float64(depth*railPipStack)
		scale, alpha := 1-float64(depth)*0.05, 1-float64(depth)*0.12
		if it.phase == railPipRising {
			if p := float64(now.Sub(it.first)) / float64(railPipRise); p < 1 {
				scale *= 0.9 + 0.1*p
				alpha *= p
				x += (1 - p) * 8
				y += (1 - p) * 8
			}
		}
		cw, ch := float64(pw)*scale, float64(ph)*scale
		it.sx, it.sy, it.sw, it.sh, it.seen = box.x+x, box.y+y, cw, ch, true
		s.railPipCard(c, k, it, x, y, cw, ch, alpha)
	}
}

// railPipFlights draws the leaving pictures over the stage (after the bar, above it):
// each flies from where it stood to its card's face in the bar's artifacts group —
// or the group itself while the face is not there yet — shrinking to a face's 36×24.
func (s *Store) railPipFlights(c *ui.Context, k Ink) {
	now := c.Now()
	for _, it := range s.railPip.items {
		if it.phase != railPipLeaving || !it.seen {
			continue
		}
		tx, ty, tw, th := it.sx, it.sy+it.sh, 36.0, 24.0
		// Only while the bar is on show: the box in its place leaves the faces' last places stale.
		if f, ok := s.m17.face[it.card]; ok && s.m17.faceSeen[it.card] && s.railPip.haveBar {
			tx, ty = f.X, f.Y
		} else if s.railPip.haveBar {
			tx, ty = s.railPip.barX+s.railPip.barW/2-18, s.railPip.barY+s.railPip.barH/2-12
		}
		p := math.Min(1, float64(now.Sub(it.land))/float64(railPipLeave))
		e := 1 - math.Pow(1-p, 3)
		x, y := it.sx+(tx-it.sx)*e, it.sy+(ty-it.sy)*e
		w, h := it.sw+(tw-it.sw)*e, it.sh+(th-it.sh)*e
		ui.Box(c).Absolute().Left(0).Top(0).Size(1, 1).ZIndex(90).PassThrough().Children(func() {
			s.railPipCard(c, k, it, x, y, w, h, 1-0.15*e)
		})
	}
}

// railPipCard is one picture: the rail's own cell for the card (its host line
// and its thumbnail), the agent's ring, the command it runs, and its cursor.
func (s *Store) railPipCard(c *ui.Context, k Ink, it *railPipItem, x, y, w, h, a float64) {
	card := s.itemCard(it.card)
	if card == nil || w < 30 || h < 20 {
		return
	}
	_, things, _ := s.itemDeck()
	t, ok := things[card.ID]
	if !ok {
		t = thing{FleetAttachment: FleetAttachment{ID: card.ID, Kind: card.Kind, Title: card.Name}}
	}
	col := cursorInk(hueOf(it.agent))
	img := it.still
	// The design's picture (agents-pip-demo · .pip): rounded 8, the screenshot of the
	// agent's newest step whole, else the card's live cast frame, else its page's look.
	At(ui.Box(c).Size(float32(w), float32(h)).Radius(k.R(8)).Background(k.Card).Border(1, k.Hair2).
		Shadow(0, 14, 40, 0, k.shadow(k.Shadow)).Opacity(float32(a)).Clip().Children(func() {
		switch cast := s.railPip.frames[card.ID]; {
		case img != nil:
			ui.Image(c, img).Size(float32(w), float32(h)).Fit(ui.Contain)
		case cast != nil:
			ui.Image(c, cast).Size(float32(w), float32(h)).Fit(ui.Cover)
		default:
			s.railPipFace(c, k, card, t, float32(w), float32(h))
		}
		// The agent's ring, top right.
		At(ui.Box(c).Size(16, 16).Radius(k.R(8)).Background(col).Border(1.5, k.Card).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
			ui.Text(c, pipInitial(s.cursorName(it.agent))).Font(Mono).FontSize(7).FontWeight(700).TextColor(k.onHue(col))
		}), w-20, 3)
		// The command it is running (or the wait), bottom left.
		label, bg := "WORKING", withAlpha(k.Seal, 0.9)
		if it.verb != "" {
			label = strings.ToUpper(it.verb)
		}
		if it.needs {
			label, bg = "NEEDS YOU", withAlpha(k.Wait, 0.92)
		}
		ui.Row(c).Absolute().Left(5).Bottom(4).Padding(2, 4).Radius(k.R(3)).Background(bg).Children(func() {
			ui.Text(c, label).Font(Mono).FontSize(7).LetterSpacing(.4).TextColor(k.Card).NoWrap()
		})
		// The cursor is drawn on the screenshot of its own step, never on the one before it.
		if it.pointed && (img == nil || it.shotAt == it.stepAt) {
			cx, cy := pipCursorPoint(img, it.x, it.y, w, h)
			At(cursorArrow(c, col).Opacity(float32(math.Max(a, .25))), cx, cy)
			name := s.cursorName(it.agent)
			At(ui.Row(c).Padding(2, 4).Radius(k.R(3)).Background(col).Children(func() {
				ui.Text(c, name).Font(Mono).FontSize(7).FontWeight(700).TextColor(k.onHue(col)).NoWrap()
			}), min(cx+11, max(0, w-chipWidth(name))), min(cy+14, h-16))
		}
	}), x, y)
}

func pipCursorPoint(img ui.ImageSource, x, y, w, h float64) (float64, float64) {
	iw, ih := ui.ImageSize(img)
	if iw <= 0 || ih <= 0 {
		return 6 + x*(w-60), 22 + y*(h-44)
	}
	fit := min(w/float64(iw), h/float64(ih))
	fw, fh := float64(iw)*fit, float64(ih)*fit
	return (w-fw)/2 + max(0, min(x, 1))*fw, (h-fh)/2 + max(0, min(y, 1))*fh
}

// pipInitial is the first letter a ring wears (a CJK name keeps its first character).
func pipInitial(name string) string {
	r := []rune(name)
	if len(r) == 0 {
		return "?"
	}
	if r[0] >= 'a' && r[0] <= 'z' {
		r[0] -= 'a' - 'A'
	}
	return string(r[:1])
}
