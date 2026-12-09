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
	// The bar's box as the last frame laid it out: where a picture flies to.
	barX, barY, barW, barH float64
	haveBar                bool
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
			}
			continue
		}
		// A new picture: the card has a command younger than the quiet window, and it did
		// not just leave (a card that just flew out is not brought back by an old signal).
		if now.Sub(c.ActedAt) > railPipQuiet {
			continue
		}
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
		}
	}
	s.railPip.items = out
}

// railPipView draws the pictures inside the rail's box, its bottom right corner, newest in front.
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
	// Inside the rail's own box (the caller draws this among its children): local coordinates.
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
		depth := 0
		if it.phase != railPipLeaving {
			depth = live - 1 - idx
			idx++
		}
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
		if it.phase == railPipLeaving {
			p := math.Min(1, float64(now.Sub(it.land))/float64(railPipLeave))
			ease := 1 - math.Pow(1-p, 3)
			tx, ty := baseX, baseY
			if s.railPip.haveBar {
				tx, ty = s.railPip.barX+16-float64(box.x), s.railPip.barY+2-float64(box.y)
			}
			x += (tx - x) * ease
			y += (ty - y) * ease
			scale *= 1 - 0.78*ease
			alpha *= 1 - 0.1*ease
		}
		s.railPipCard(c, k, it, x, y, float64(pw)*scale, float64(ph)*scale, alpha)
	}
	c.Invalidate()
}

// railPipCard is one picture: the rail's own cell for the card (its host line
// and its thumbnail), the agent's ring, the command it runs, and its cursor.
func (s *Store) railPipCard(c *ui.Context, k Ink, it *railPipItem, x, y, w, h, a float64) {
	card := s.itemCard(it.card)
	if card == nil || w < 40 || h < 32 {
		return
	}
	_, things, _ := s.itemDeck()
	t, ok := things[card.ID]
	if !ok {
		t = thing{FleetAttachment: FleetAttachment{ID: card.ID, Kind: card.Kind, Title: card.Name}}
	}
	// The rail's cell as it draws it (railCellView): host line, thumbnail, hairlines.
	// The front browser keeps its live cast inside the picture, as it always had.
	front := card.ID == railFrontID(s.railCards(), s.deep.arts.railFront)
	d := railCellDraw{cell: railCell{card: card, w: float32(w), h: float32(h)}, t: t, geo: railGeo{ctl: 0}, solo: true, front: front, cols: 1, n: 1}
	col := cursorInk(hueOf(it.agent))
	// The design's picture floats too: rounded, slightly see-through, a soft shadow (owner 12-09).
	At(ui.Box(c).Size(float32(w), float32(h)).Radius(k.R(10)).Background(withAlpha(k.Card, 0.92)).Border(1, k.Hair2).
		Shadow(0, 12, 30, 0, k.shadow(k.Shadow)).Opacity(float32(a)).Clip().Children(func() {
		// Its own picture, the keyframe captured while it is operated (owner 12-09); the rail's
		// cell only when no frame has come yet.
		if img := s.railPip.frames[it.card]; img != nil {
			ui.Image(c, img).Size(float32(w), float32(h)).Fit(ui.Cover)
		} else {
			s.railCellView(c, k, d)
		}
		// The agent's ring, top right.
		At(ui.Box(c).Size(16, 16).Radius(k.R(8)).Background(col).Border(1.5, k.Card).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
			ui.Text(c, pipInitial(it.agent)).Font(Mono).FontSize(7).FontWeight(700).TextColor(k.Card)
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
		// The agent's cursor on the point it acted at: over the artifact's own thumbnail.
		At(cursorArrow(c, col).Opacity(float32(math.Max(a, .25))), 4+it.x*(w-18), 20+it.y*(h-28))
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
