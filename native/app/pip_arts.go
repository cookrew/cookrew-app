package app

import (
	"math"
	"net/url"
	"time"

	"github.com/egoist/mygo/ui"
)

// THE ARTIFACT AN AGENT IS OPERATING, AS A PICTURE-IN-PICTURE (owner 12-09:
// 「agent在操作artifacts卡片的时候自动把在操作的卡片弹出画中画（在pinned artifacts的右下角堆叠）…
// 最新在操作的在最上面一层，当操作完之后可以交给人处理了，悬浮窗飞入HITL artifacts box的最左侧」).
//
// The source is what the app already has: the use signals (agent, card, point,
// when) and each card's own picture. Nothing new is recorded. A card is "being
// operated" while an agent is running and acted on it in the last pipLiveFor;
// its PiP sits in the pinned rail's bottom right, newest in front, and the
// agent's own cursor moves inside it. When the agent stops (rest, or quiet for
// pipQuietFor), or begins waiting on the owner, the PiP flies to the bar's
// artifacts group and is gone: the HITL box's own artifact inbox takes it from
// there, so nothing is said twice.

const (
	pipW, pipH  = 238, 148
	pipStack    = 12
	pipMax      = 3
	pipAppear   = 420 * time.Millisecond
	pipLiveFor  = 60 * time.Second
	pipQuietFor = 25 * time.Second
	pipLandFor  = 650 * time.Millisecond
)

type pipItem struct {
	card  string
	agent string
	x, y  float64 // the agent's point in the card's viewport, as fractions
	acted time.Time
	first time.Time
	// landAt: zero while it is being operated; set when it leaves (done or waiting).
	landAt time.Time
	needs  bool
}

type pipState struct {
	items []*pipItem // oldest first; the last is the newest
	// The bar's box as the last frame drew it: where a PiP flies to.
	barX, barY, barW, barH float64
	haveBar                bool
}

func (p *pipState) find(card string) *pipItem {
	for _, it := range p.items {
		if it.card == card {
			return it
		}
	}
	return nil
}

// pipRunning is an agent whose turn is going (or waiting on the owner).
func (s *Store) pipRunning(agent string) bool {
	a, ok := s.Activity[agent]
	return ok && (a.Phase == "thinking" || a.Phase == "waiting")
}

// pipUpdate folds the use signals into the dock's items (on the UI thread, once a frame).
func (s *Store) pipUpdate(now time.Time) {
	// What each card's newest action is.
	latest := map[string]*agentCursor{}
	for card, list := range s.use.cursors {
		for i := range list {
			c := &list[i]
			cur, ok := latest[card]
			if !ok || c.ActedAt.After(cur.ActedAt) {
				latest[card] = c
			}
		}
	}
	for card, c := range latest {
		if now.Sub(c.ActedAt) > pipLiveFor || !s.pipRunning(c.Agent) {
			continue
		}
		if it := s.pip.find(card); it != nil && it.landAt.IsZero() {
			it.agent, it.x, it.y, it.acted = c.Agent, c.X, c.Y, c.ActedAt
			continue
		}
		if it := s.pip.find(card); it != nil {
			continue // already leaving: the flight is not interrupted
		}
		s.pip.items = append(s.pip.items, &pipItem{card: card, agent: c.Agent, x: c.X, y: c.Y, acted: c.ActedAt, first: now})
	}
	// Leaving: the agent stopped, went quiet, or began waiting on the owner.
	for _, it := range s.pip.items {
		if !it.landAt.IsZero() {
			continue
		}
		needs := false
		if a, ok := s.Activity[it.agent]; ok && a.Phase == "waiting" {
			needs = true
		}
		if needs || !s.pipRunning(it.agent) || now.Sub(it.acted) > pipQuietFor {
			it.needs, it.landAt = needs, now
		}
	}
	// Keep it small: the oldest one leaves to make room.
	live := 0
	for _, it := range s.pip.items {
		if it.landAt.IsZero() {
			live++
		}
	}
	for _, it := range s.pip.items {
		if live <= pipMax {
			break
		}
		if it.landAt.IsZero() {
			it.landAt, live = now, live-1
		}
	}
	// Let the flown ones go once they land.
	out := s.pip.items[:0]
	for _, it := range s.pip.items {
		if it.landAt.IsZero() || now.Sub(it.landAt) < pipLandFor {
			out = append(out, it)
		}
	}
	s.pip.items = out
}

// pipView draws the dock: the pinned rail's bottom right, newest in front.
func (s *Store) pipView(c *ui.Context, k Ink, railReserve, w, h float64) {
	now := c.Now()
	s.pipUpdate(now)
	if len(s.pip.items) == 0 {
		return
	}
	baseX := w - railReserve - pipW - 16
	baseY := h - pipH - 18
	// Newest on top: draw the oldest first, each further back.
	live := 0
	for _, it := range s.pip.items {
		if it.landAt.IsZero() {
			live++
		}
	}
	idx := 0
	for _, it := range s.pip.items {
		// Depth: 0 is the newest among the ones being operated.
		depth := 0
		if it.landAt.IsZero() {
			depth = live - 1 - idx
			idx++
		}
		x, y, sc, a := baseX+float64(depth)*pipStack, baseY-float64(depth)*pipStack, 1-float64(depth)*0.06, 1-float64(depth)*0.12
		if it.landAt.IsZero() {
			if p := float64(now.Sub(it.first)) / float64(pipAppear); p < 1 {
				sc *= 0.85 + 0.15*p
				a *= p
				x += (1 - p) * 12
				y += (1 - p) * 12
			}
		} else {
			// The flight to the bar's artifacts group.
			p := math.Min(1, float64(now.Sub(it.landAt))/float64(pipLandFor))
			ease := 1 - math.Pow(1-p, 3)
			tx, ty := baseX, baseY
			if s.pip.haveBar {
				tx, ty = s.pip.barX+20, s.pip.barY+4
			}
			x += (tx - x) * ease
			y += (ty - y) * ease
			sc *= 1 - 0.6*ease
			a *= 1 - 0.2*ease
		}
		s.pipCard(c, k, it, x, y, pipW*sc, pipH*sc, a, depth == 0)
	}
	if len(s.pip.items) > 0 {
		c.Invalidate() // the flight and the cursor need the next frame
	}
}

// pipCard is one picture: its head, the artifact's own face, the agent's ring and its cursor.
func (s *Store) pipCard(c *ui.Context, k Ink, it *pipItem, x, y, w, h, a float64, front bool) {
	card := s.itemCard(it.card)
	if card == nil || w < 40 || h < 30 {
		return
	}
	title := card.Name
	host := ""
	if card.Kind == "browser" {
		tab := activeBrowserTab(*card)
		title = tab.Title
		if title == "" {
			title = tab.URL
		}
		host = tab.URL
	}
	col := cursorInk(hueOf(it.agent))
	alpha := func(col ui.Color) ui.Color { return withAlpha(col, a) }
	At(ui.Box(c).Size(float32(w), float32(h)).Radius(k.R(9)).Background(k.Card).Border(1, k.Hair2).
		Shadow(0, 10, 28, 0, k.shadow(k.Shadow)).Opacity(float32(a)).Clip().Children(func() {
		// Head: its glyph and name.
		ui.Row(c).Height(20).Padding(0, 6, 0, 6).Gap(5).AlignItems(ui.Center).BorderWidth(0, 0, 1, 0).BorderColor(k.Hair).Children(func() {
			k.Glyph(c, map[string]string{"note": "note", "browser": "browsers"}[card.Kind], k.InkSoft, 9)
			ui.Text(c, title).Font(Mono).FontSize(8.5).TextColor(k.InkSoft).SingleLine().Grow(1).Basis(0)
			if it.needs {
				ui.Text(c, "NEEDS YOU").Font(Mono).FontSize(7).LetterSpacing(.5).TextColor(k.Wait).NoWrap()
			}
		})
		// The artifact's own face: from its cast when one is on screen, else its page in miniature.
		pw, ph := float32(w-2), float32(h-22)
		At(ui.Box(c).Size(pw, ph).Clip().Children(func() {
			if s.cast != nil && s.cast.id == it.card && (s.cast.frame != nil || s.cast.still != nil) {
				img := s.cast.frame
				if img == nil {
					img = s.cast.still
				}
				ui.Image(c, img).Size(pw, ph).Fit(ui.Cover)
				return
			}
			ui.Box(c).Size(pw, ph).Background(k.Paper).Children(func() {
				ui.Row(c).Height(12).Padding(0, 5, 0, 5).Background(k.Paper2).AlignItems(ui.Center).Children(func() {
					ui.Text(c, hostLabel(host, title)).Font(Mono).FontSize(6.5).TextColor(k.Dim).SingleLine()
				})
				ui.Column(c).Padding(6, 6, 0, 6).Gap(3).Children(func() {
					for i := 0; i < 5; i++ {
						wid := float32(pw-12) * []float32{.86, .62, .74, .5, .68}[i]
						ui.Box(c).Size(wid, 3).Radius(1.5).Background(k.Hair2)
					}
				})
			})
		}), 1, 21)
		// The agent's ring, top right.
		At(ui.Box(c).Size(16, 16).Radius(8).Background(alpha(col)).Border(1.5, k.Card).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
			ui.Text(c, initials(it.agent)).Font(Mono).FontSize(7).FontWeight(700).TextColor(k.Card)
		}), w-21, 2)
		// The agent's cursor, where it last acted in the page.
		cx, cy := 6+it.x*(w-12), 22+it.y*(h-24)
		At(cursorArrow(c, alpha(col)).Opacity(float32(math.Max(a, .2))), cx, cy)
	}), x, y)
}

// initials is the two-letter mark a ring wears; a CJK name keeps its first word.
func initials(name string) string {
	r := []rune(name)
	if len(r) == 0 {
		return "?"
	}
	if r[0] > 0x2e80 {
		return string(r[:1])
	}
	return stringsFoldUpper(string(r[:1]))
}

func stringsFoldUpper(s string) string {
	if s == "" {
		return s
	}
	r := []rune(s)
	if r[0] >= 'a' && r[0] <= 'z' {
		r[0] -= 32
	}
	return string(r)
}

// hostLabel is a browser's host, or a note's first words.
func hostLabel(host, title string) string {
	if host != "" {
		if u, err := url.Parse(host); err == nil && u.Host != "" {
			return u.Host
		}
		return host
	}
	return title
}
