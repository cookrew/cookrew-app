package app

import (
	"math"
	"strings"
	"time"

	"github.com/egoist/mygo/ui"
)

// THE ARTIFACTS AGENTS ARE OPERATING, IN THE PINNED RAIL (owner 12-09: the demo's
// version, in the product). A card an agent is working rises as a picture in the
// pinned rail's bottom right, the newest in front; the newest is drawn with the
// rail's own cell (railCellView: its host line and thumbnail), and the agent's
// ring and cursor sit on it. When the agent finishes or begins waiting on the
// owner, the picture flies to the bar's artifacts group and goes: the HITL box's
// artifact faces are the products' own record of what changed, so nothing is
// said twice.
//
// The source is what the app already has (the use signals and each card's
// picture); nothing new is recorded.

const (
	railPipMax     = 3
	railPipW       = 236
	railPipH       = 150
	railPipStep    = 10
	railPipAppear  = 420 * time.Millisecond
	railPipLiveFor = 60 * time.Second
	railPipQuiet   = 25 * time.Second
	railPipLandFor = 650 * time.Millisecond
)

type railPipItem struct {
	card  string
	agent string
	verb  string  // the last command on it (click, scroll, snapshot…), as the picture says
	x, y  float64 // the agent's point in the card's viewport, as fractions
	acted time.Time
	first time.Time
	// landAt: zero while operated; set when it leaves (done, or waiting on the owner).
	landAt time.Time
	needs  bool
}

type railPipState struct {
	items []*railPipItem // oldest first; the last is the newest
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

// railPipUpdate folds the use signals into the rail's pictures (UI thread, once a frame).
func (s *Store) railPipUpdate(now time.Time) {
	latest := map[string]*agentCursor{}
	for card, list := range s.use.cursors {
		for i := range list {
			c := &list[i]
			if cur, ok := latest[card]; !ok || c.ActedAt.After(cur.ActedAt) {
				latest[card] = c
			}
		}
	}
	for card, c := range latest {
		if c.Verb == "hold" { // the board's holds are not a command on an artifact
			continue
		}
		if now.Sub(c.ActedAt) > railPipLiveFor {
			continue
		}
		if it := s.railPip.find(card); it != nil {
			if it.landAt.IsZero() {
				it.agent, it.x, it.y, it.acted, it.verb = c.Agent, c.X, c.Y, c.ActedAt, c.Verb
			}
			continue
		}
		s.railPip.items = append(s.railPip.items, &railPipItem{card: card, agent: c.Agent, x: c.X, y: c.Y, acted: c.ActedAt, verb: c.Verb, first: now})
	}
	for _, it := range s.railPip.items {
		if !it.landAt.IsZero() {
			continue
		}
		// A turn's phase flaps between turns (thinking → idle → thinking), and leaving on that
		// blip made the picture flicker in and out (owner 12-09, the screen recording). It goes
		// when the owner is waited on, or when its card has been quiet long enough — never on a
		// momentary rest.
		needs := false
		if a, ok := s.Activity[it.agent]; ok && a.Phase == "waiting" {
			needs = true
		}
		if needs || now.Sub(it.acted) > railPipQuiet {
			it.needs, it.landAt = needs, now
		}
	}
	live := 0
	for _, it := range s.railPip.items {
		if it.landAt.IsZero() {
			live++
		}
	}
	for _, it := range s.railPip.items {
		if live <= railPipMax {
			break
		}
		if it.landAt.IsZero() {
			it.landAt, live = now, live-1
		}
	}
	out := s.railPip.items[:0]
	for _, it := range s.railPip.items {
		if it.landAt.IsZero() || now.Sub(it.landAt) < railPipLandFor {
			out = append(out, it)
		}
	}
	s.railPip.items = out
}

// railPipView draws the rail's pictures inside its box, bottom right, newest in
// front. Called after the rail's cells so they sit on it.
func (s *Store) railPipView(c *ui.Context, k Ink, box railBox, w, h float32) {
	now := c.Now()
	s.railPipUpdate(now)
	if len(s.railPip.items) == 0 {
		return
	}
	// Where the dock stands: the rail's inner bottom-right corner.
	dw := float32(math.Min(float64(w)-16, railPipW))
	dh := float32(math.Min(float64(h)*0.42, railPipH))
	baseX := box.x + float64(w-dw-8)
	baseY := box.y + float64(h-dh-8)
	live := 0
	for _, it := range s.railPip.items {
		if it.landAt.IsZero() {
			live++
		}
	}
	idx := 0
	for _, it := range s.railPip.items {
		depth := 0
		if it.landAt.IsZero() {
			depth = live - 1 - idx
			idx++
		}
		x, y := baseX+float64(depth)*railPipStep, baseY-float64(depth)*railPipStep
		sc, a := 1-float64(depth)*0.05, 1-float64(depth)*0.12
		if it.landAt.IsZero() {
			if p := float64(now.Sub(it.first)) / float64(railPipAppear); p < 1 {
				sc *= 0.88 + 0.12*p
				a *= p
				x += (1 - p) * 10
				y += (1 - p) * 10
			}
		} else {
			// The flight to the bar's artifacts group.
			p := math.Min(1, float64(now.Sub(it.landAt))/float64(railPipLandFor))
			ease := 1 - math.Pow(1-p, 3)
			tx, ty := baseX, baseY
			if s.railPip.haveBar {
				tx, ty = s.railPip.barX+18, s.railPip.barY+2
			}
			x += (tx - x) * ease
			y += (ty - y) * ease
			sc *= 1 - 0.72*ease
			a *= 1 - 0.15*ease
		}
		s.railPipCard(c, k, it, x, y, float64(dw)*sc, float64(dh)*sc, a)
	}
	if len(s.railPip.items) > 0 {
		c.Invalidate()
	}
}

// railPipCard is one picture: the rail's own cell for the card, the agent's ring
// and state, and its cursor where it acted.
func (s *Store) railPipCard(c *ui.Context, k Ink, it *railPipItem, x, y, w, h, a float64) {
	card := s.itemCard(it.card)
	if card == nil || w < 30 || h < 20 {
		return
	}
	// The cell the rail draws for a pinned card, solo: its host line and its thumbnail.
	_, things, _ := s.itemDeck()
	t, ok := things[card.ID]
	if !ok {
		t = thing{FleetAttachment: FleetAttachment{ID: card.ID, Kind: card.Kind, Title: card.Name}}
	}
	d := railCellDraw{cell: railCell{card: card, w: float32(w), h: float32(h)}, t: t, geo: railGeo{ctl: 0}, solo: true, cols: 1, n: 1}
	col := cursorInk(hueOf(it.agent))
	At(ui.Box(c).Size(float32(w), float32(h)).Radius(k.R(8)).Background(k.Card).Border(1, k.Hair2).
		Shadow(0, 8, 22, 0, k.shadow(k.Shadow)).Opacity(float32(a)).Clip().Children(func() {
		s.railCellView(c, k, d)
		// Its ring, top right: the agent's hue and initial.
		At(ui.Box(c).Size(15, 15).Radius(8).Background(col).Border(1.5, k.Card).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
			ui.Text(c, pipInitial(it.agent)).Font(Mono).FontSize(7).FontWeight(700).TextColor(k.Card)
		}), w-19, 3)
		// Its state, bottom left.
		label := "WORKING"
		if it.verb != "" && it.verb != "navigate" {
			label = strings.ToUpper(it.verb)
		}
		bg := withAlpha(k.Seal, 0.9)
		if it.needs {
			label, bg = "NEEDS YOU", withAlpha(k.Wait, 0.92)
		}
		ui.Row(c).Absolute().Left(5).Bottom(4).Padding(2, 4).Radius(k.R(3)).Background(bg).Children(func() {
			ui.Text(c, label).Font(Mono).FontSize(7).LetterSpacing(.5).TextColor(k.Card).NoWrap()
		})
		// Its cursor, where it last acted in the page.
		At(cursorArrow(c, col).Opacity(float32(math.Max(a, .25))), 4+it.x*(w-16), 18+it.y*(h-26))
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
