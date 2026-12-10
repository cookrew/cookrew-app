package app

import (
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
//   - the state is a small machine (rising → live → leaving → gone), and only a
//     real command restarts it, after a short cooldown.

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
	railPipCooldown = 2 * time.Second
)

type railPipPhase int

const (
	railPipRising railPipPhase = iota
	railPipLive
	railPipLeaving
)

// railPipSnap asks the card's web view for a keyframe: the moment of a command.
func (s *Store) railPipSnap(card string) {
	if st, ok := s.Native.(NativeStills); ok && st != nil {
		st.Snap(card)
	}
}

// railPipFace is the picture before a keyframe exists: a note as the app draws it,
// else the page's look (the web view itself is the cell's, not the picture's).
func (s *Store) railPipFace(c *ui.Context, k Ink, card *Card, t thing, front bool, w, h float32) {
	if card.Kind == "note" {
		s.noteBodyIn(c, k, t, card, w, h, false)
		return
	}
	if img := s.railPip.frames[card.ID]; img != nil {
		ui.Image(c, img).Size(w, h).Fit(ui.Cover)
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
	card  string
	agent string
	verb  string
	x, y  float64
	acted time.Time
	first time.Time
	phase railPipPhase
	land  time.Time
	needs bool
	// Where it stood last frame while live, in the stage's coordinates: where its flight starts.
	sx, sy, sw, sh float64
	seen           bool
}

type railPipState struct {
	// The panel's hand: a card being dragged to another slot, and the edge resize.
	dragCard string
	dragFrom int
	dragDy   float32
	resizing bool
	resizeW  float64

	items []*railPipItem // oldest first; the last is the newest
	// frames are the artifacts' own pictures as last seen: the keyframe an operating
	// picture shows (the card's cast frame at the moment of a command).
	frames map[string]ui.ImageSource
	// The bar's box as the last frame laid it out, in the stage's coordinates: where a
	// picture flies to when the artifacts group has no face for its card.
	barX, barY, barW, barH float64
	haveBar                bool
	// retired is, per card, the command its last picture ended on: a picture starts again
	// only for a newer one (the rise-leave-rise loop of the phone recording, 12-09).
	retired map[string]time.Time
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

// railPipCommand is a card's newest command, from the use signals: the agent's
// point, its verb and when. Holds (the board's rows) are not commands.
func railPipCommand(s *Store, card string, cur *agentCursor) bool {
	return cur.Verb != "hold" && cur.ActedAt != (time.Time{})
}

// railPipUpdate advances the pictures with the commands heard so far (UI thread, once a frame).
func (s *Store) railPipUpdate(now time.Time) {
	// The newest command per card.
	latest := map[string]*agentCursor{}
	for card, list := range s.use.cursors {
		for i := range list {
			c := &list[i]
			if !railPipCommand(s, card, c) {
				continue
			}
			if cur, ok := latest[card]; !ok || c.ActedAt.After(cur.ActedAt) {
				latest[card] = c
			}
		}
	}
	for card, c := range latest {
		it := s.railPip.find(card)
		if it != nil {
			// A command on a card already shown: move it, say the verb, keep its life.
			if it.phase != railPipLeaving && c.ActedAt.After(it.acted) {
				it.agent, it.verb, it.x, it.y, it.acted = c.Agent, c.Verb, c.X, c.Y, c.ActedAt
				it.needs = false
				s.railPipSnap(card)
			}
			continue
		}
		// A new picture: the card has a command younger than the quiet window, and it did
		// not just leave (a card that just flew out is not brought back by an old signal).
		if now.Sub(c.ActedAt) > railPipQuiet {
			continue
		}
		if r, ok := s.railPip.retired[card]; ok && !c.ActedAt.After(r) {
			continue // the command its last picture already ended on
		}
		s.railPipSnap(card)
		s.railPip.items = append(s.railPip.items, &railPipItem{
			card: card, agent: c.Agent, verb: c.Verb, x: c.X, y: c.Y, acted: c.ActedAt, first: now, phase: railPipRising,
		})
	}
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
		if it.phase != railPipLeaving || now.Sub(it.land) < railPipLeave {
			out = append(out, it)
			continue
		}
		if s.railPip.retired == nil {
			s.railPip.retired = map[string]time.Time{}
		}
		s.railPip.retired[it.card] = it.acted
	}
	s.railPip.items = out
}

// railPipView draws the live pictures inside the panel's box, its bottom right corner,
// newest in front. A leaving picture is not drawn here: it flies over the whole
// stage, out of the panel, to the bar (railPipFlights).
func (s *Store) railPipView(c *ui.Context, k Ink, box railBox, w, h float32) {
	now := c.Now()
	s.railPipUpdate(now)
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
	c.Invalidate()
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
	if len(s.railPip.items) > 0 {
		c.Invalidate()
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
	front := card.ID == railFrontID(s.railCards(), s.deep.arts.railFront)
	col := cursorInk(hueOf(it.agent))
	// The design's picture (agents-pip-demo · .pip): rounded 8, the artifact's own picture
	// filling it — its keyframe, the front page live, or its page's look — never a note's text.
	At(ui.Box(c).Size(float32(w), float32(h)).Radius(k.R(8)).Background(k.Card).Border(1, k.Hair2).
		Shadow(0, 14, 40, 0, k.shadow(k.Shadow)).Opacity(float32(a)).Clip().Children(func() {
		// The keyframe the agent's command left (a still of its web view); the
		// artifact's own view only before one exists.
		if img := s.railDesignStill(card.ID); img != nil {
			ui.Image(c, img).Size(float32(w), float32(h)).Fit(ui.Cover)
		} else {
			s.railPipFace(c, k, card, t, front, float32(w), float32(h))
		}
		// The agent's ring, top right.
		At(ui.Box(c).Size(16, 16).Radius(k.R(8)).Background(col).Border(1.5, k.Card).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
			ui.Text(c, pipInitial(s.cursorName(it.agent))).Font(Mono).FontSize(7).FontWeight(700).TextColor(k.Card)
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
		// The agent's cursor on the point it acted at, its name beside it (the design's tag).
		cx, cy := 6+it.x*(w-60), 22+it.y*(h-44)
		At(cursorArrow(c, col).Opacity(float32(math.Max(a, .25))), cx, cy)
		At(ui.Row(c).Padding(2, 4).Radius(k.R(3)).Background(col).Children(func() {
			ui.Text(c, s.cursorName(it.agent)).Font(Mono).FontSize(7).FontWeight(700).TextColor(k.Card).NoWrap()
		}), cx+11, cy+14)
	}), x, y)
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
