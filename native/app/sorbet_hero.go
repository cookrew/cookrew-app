package app

import (
	"fmt"

	"github.com/egoist/mygo/ui"
)

// The phone's Active card names the agent whose block the feed shows most of;
// a press brings the next active agent's block to the top of the feed.

// chatHero is the agent a press on the Active card brought up, and where the feed stood after.
// It stands until the feed moves from there.
type chatHero struct {
	pick string
	y    float32
}

const heroFeedGap = 10 // chat-turns-body's gap between rows (agents_chat.go)

// heroAgents is the feed's agents once each, in feed order.
func heroAgents(feed []FleetAgent) []FleetAgent {
	seen := make(map[string]bool, len(feed))
	out := make([]FleetAgent, 0, len(feed))
	for _, a := range feed {
		if !seen[a.ID] {
			seen[a.ID] = true
			out = append(out, a)
		}
	}
	return out
}

// heroRowTops is where each feed row starts in the scroll, from the heights the rows had when
// last built; a row not built yet counts as 200, as chatFeed does.
func heroRowTops(feed []FleetAgent, rowH map[string]float32) []float64 {
	tops := make([]float64, len(feed))
	y := 0.0
	for i, a := range feed {
		tops[i] = y
		h := float64(rowH[a.ID])
		if h <= 0 {
			h = 200
		}
		y += h + heroFeedGap
	}
	return tops
}

// heroInView is the feed agent with the most of its block in [at, at+view); "" for an empty feed.
func heroInView(feed []FleetAgent, rowH map[string]float32, at, view float64) string {
	tops := heroRowTops(feed, rowH)
	best, most := "", 0.0
	for i, a := range feed {
		h := float64(rowH[a.ID])
		if h <= 0 {
			h = 200
		}
		seen := min(tops[i]+h, at+view) - max(tops[i], at)
		if best == "" || seen > most {
			best, most = a.ID, seen
		}
	}
	return best
}

// heroAt is where the feed stands, clamped to where it can be.
func (s *Store) heroAt() float32 {
	return min(s.chatScroll.Y, max(0, s.chatScroll.MaxY))
}

// heroShown is the agent the Active card names and its place among the active agents.
func (s *Store) heroShown(feed []FleetAgent) (FleetAgent, int, bool) {
	agents := heroAgents(feed)
	id := ""
	if s.hero.pick != "" {
		want := min(s.hero.y, max(0, s.chatScroll.MaxY))
		if d := s.heroAt() - want; d > -2 && d < 2 {
			id = s.hero.pick
		} else {
			s.hero = chatHero{}
		}
	}
	if id == "" {
		id = heroInView(feed, s.chatRowH, float64(s.heroAt()), s.chatViewH)
	}
	for i, a := range agents {
		if a.ID == id {
			return a, i, true
		}
	}
	if len(agents) > 0 {
		return agents[len(agents)-1], len(agents) - 1, true
	}
	return FleetAgent{}, 0, false
}

// heroNext brings the active agent after the one shown to the top of the feed.
func (s *Store) heroNext(feed []FleetAgent, shown string) {
	agents := heroAgents(feed)
	if len(agents) == 0 {
		return
	}
	next := agents[0]
	for i, a := range agents {
		if a.ID == shown {
			next = agents[(i+1)%len(agents)]
		}
	}
	tops := heroRowTops(feed, s.chatRowH)
	for i, a := range feed {
		if a.ID == next.ID {
			y := float32(tops[i])
			s.chatScroll.Y = y
			s.hero = chatHero{pick: next.ID, y: y}
			return
		}
	}
}

// sorbetHero is the Active card naming one agent: its face, its name, what it is doing and
// which of the active agents it is. A press moves on to the next.
func (s *Store) sorbetHero(c *ui.Context, k Ink, width float32, compact bool, feed []FleetAgent, hitl []FleetAgent) {
	a, at, ok := s.heroShown(feed)
	if !ok {
		sorbetActive(c, k, width, compact, 0, hitl)
		return
	}
	total := len(heroAgents(feed))
	status, watching := s.chatBlockStatus(a)
	word, _ := s.shownWord(a.ID, status, agentWord(a, status))
	if watching {
		word, _ = s.chatWatchWords(a)
	}
	label := fmt.Sprintf("%s, %d of %d active. Next active agent", a.Name, at+1, total)
	hero := sorbetCard(c, k, width, compact, label, func() { s.heroNext(feed, a.ID) }, func(art float32) {
		t := k.sorbet
		d, titleSize := float32(46), heroNameSize(a.Name)
		if compact {
			d, titleSize = 32, min(titleSize, 20)
		}
		// The name before the picture: where both do not fit, the picture goes, then the name is set smaller.
		room := max(1, width-2*tiltMargin) - 10 - sorbetMargin - d - 12
		if art > 55 && wordsWidth(c, a.Name, sorbetHeavy, min(titleSize, 20), 800) > room-art-12 {
			art = 0
		}
		if art > 55 {
			room -= art + 12
		}
		titleSize = sizeToFit(c, a.Name, sorbetHeavy, titleSize, 15, 800, room-2)
		ui.Box(c.Key("hero-face-"+a.ID)).Size(d, d).Radius(k.FaceR(d / 2)).Background(k.Card).Shrink(0).IgnoreInput(true).Children(func() {
			s.agentFace(c, k, a.ID, a.Harness, inkStatusOf(s.chatFaceStatus(a, status, watching)), a.Orch, d, weightFor(d))
		})
		ui.Column(c).Grow(1).Shrink(1).MinWidth(0).Gap(3).IgnoreInput(true).Children(func() {
			ui.Row(c).AlignItems(ui.Center).Gap(7).Children(func() {
				ui.Text(c, a.Name).Font(sorbetHeavy).FontSize(titleSize).FontWeight(800).LetterSpacing(-.3).
					LineHeight(1.15).TextColor(t.black).SingleLine().Shrink(1)
			})
			ui.Row(c).AlignItems(ui.Center).Gap(7).Children(func() {
				ui.Text(c, word).Font(k.Face).FontSize(sorbetMeta).FontWeight(700).TextColor(t.black).SingleLine().Shrink(1)
				heroPlace(c, k, at+1, total)
			})
		})
		if art > 55 {
			ui.Image(c, sorbetArt).Size(art, art*108/154).IgnoreInput(true)
		}
	})
	s.agentHold(hero, a.ID, a.Name)
}

// heroNameSize keeps a long name on one line: the display size for short names, smaller after.
func heroNameSize(name string) float32 {
	if n := len([]rune(name)); n > 8 {
		return max(17, sorbetDisplay-1.5*float32(n-8))
	}
	return sorbetDisplay
}

// heroPlace is "2/3": which of the active agents the card names.
func heroPlace(c *ui.Context, k Ink, at, total int) {
	ui.Row(c).MinWidth(20).Height(20).Padding(0, 7).Radius(k.R(10)).AlignItems(ui.Center).Justify(ui.Center).
		Background(k.sorbet.black).Shrink(0).Children(func() {
		ui.Text(c, fmt.Sprintf("%d/%d", at, total)).Font(k.Face).FontWeight(800).FontSize(sorbetBadge).TextColor(k.sorbet.white).NoWrap()
	})
}
