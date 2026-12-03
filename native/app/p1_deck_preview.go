package app

import (
	"time"

	"github.com/egoist/mygo/ui"
)

// p1DeckCards draws the deck as it stands now: the front card (drawn by front,
// at the origin) moved by its offset, and while it is off-centre the
// neighbours beside it as DeckPreview pictures (stage/DeckParts.tsx).
func (s *Store) p1DeckCards(c *ui.Context, k Ink, crew []FleetAgent, w, h, sw, sh float64, front func()) {
	d := &s.p1deck
	d.deck = s.deckOf(crew)
	d.at = s.deckAt(d.deck)
	d.reduced = c.Preferences().ReduceMotion
	// StageView.tsx: ⌥] and ⌥[ page the deck, by the key's position (on a Mac ⌥]
	// types a quote), unless a field takes the keys as text — the prompt, a
	// terminal — which keeps them.
	if len(d.deck) > 1 && !c.FocusTakesText() {
		if c.Shortcut(ui.Alt, ui.KeyBracketRight) {
			s.p1DeckStep(1)
		} else if c.Shortcut(ui.Alt, ui.KeyBracketLeft) {
			s.p1DeckStep(-1)
		}
	}
	if len(d.deck) == 0 {
		front()
		steadyGap(c)
		steadyGap(c)
		return
	}
	now := time.Now()
	off := d.offset(d.deck[d.at].key, now)
	if d.moving && now.Sub(d.since) < p1DeckSettleMs*time.Millisecond {
		c.After(16 * time.Millisecond)
	}
	x, _ := p1SheetPose(off, sw)
	ui.Box(c).Absolute().Left(0).Top(0).Size(float32(w), float32(h)).Translate(float32(x), 0).HitTest(p1PassEmpty).Children(front)
	// The two neighbour slots are always there: a picture while the card is off-centre,
	// steadyGap otherwise, so what follows in the stage keeps its ids (steady.go).
	for _, i := range []int{d.at - 1, d.at + 1} {
		if off == 0 || i < 0 || i >= len(d.deck) {
			steadyGap(c)
			continue
		}
		px, shown := p1SheetPose(float64(i-d.at)+off, sw)
		if !shown {
			steadyGap(c)
			continue
		}
		card := d.deck[i]
		ui.Box(c).Absolute().Left(0).Top(0).Size(float32(w), float32(h)).Translate(float32(px), 0).HitTest(p1PassEmpty).Key("deck-preview-" + card.key).Children(func() {
			s.p1DeckPreview(c, k, crew, card, sw, sh)
		})
	}
}

// p1PassEmpty lets presses through the deck's full-stage layers where nothing is drawn.
func p1PassEmpty(_, _ float32, _ ui.Rect) bool { return false }

// p1DeckPreview is DeckPreview: a neighbour's sheet with its head and latest
// words only — for an agent its face, name and state, what it was asked and
// what it said last (or "Nothing said yet."); for a subagent its head and
// brief. A picture of a card, not one to use: only a grip to drag by.
func (s *Store) p1DeckPreview(c *ui.Context, k Ink, crew []FleetAgent, card deckCard, sw, sh float64) {
	f := func(v float64) float32 { return float32(v) }
	a := s.crewAgent(crew, card.id)
	At(ui.Box(c).Size(f(sw), f(sh)).Background(k.Card).Radius(16).InsetShadow(0, 0, 0, 1, k.Hair2).Shadow(0, 14, 40, 0, k.Shadow).Clip().Children(func() {
		s.p1DeckGrip(c, card.key, f(sw), f(sh))
		// .zv-fv-head's rule under the head.
		At(ui.Box(c).Size(f(sw-2), 1).Background(k.Hair2), 1, 65)
		body := func(lines ...[2]string) {
			// .cr-deck-preview-body: 16/20 in, 10 apart, the serif at 15/1.55 in the soft ink.
			At(ui.Column(c).Width(f(sw-42)).Gap(10).Children(func() {
				for _, l := range lines {
					t := ui.Text(c, l[1]).Font(Serif).FontSize(15).LineHeight(1.55).Wrap().Width(f(sw - 42)).MaxLines(12)
					if l[0] == "ink" {
						t.TextColor(k.Ink).FontWeight(600)
					} else if l[0] == "brief" {
						t.TextColor(k.Ink)
					} else {
						t.TextColor(k.InkSoft)
					}
				}
			}), 21, 82)
		}
		if card.kind == "sub" {
			info := card.info
			At(ui.Box(c).Size(46, 46).Children(func() {
				Avatar(c, FaceOf("sub:"+info.ID, a.Harness, subFace[info.State], false, weightFor(46)), 46)
			}), 15, 11)
			At(ui.Column(c).Gap(3).Children(func() {
				ui.Text(c, a.Name+" › "+info.Type).Font(Serif).FontSize(21).FontWeight(600).LineHeight(1.15).TextColor(k.Ink).SingleLine().Width(f(sw - 120))
			}), 73, 14)
			lines := [][2]string{{"brief", info.Description}}
			if info.Latest != "" {
				lines = append(lines, [2]string{"line", info.Latest})
			}
			body(lines...)
			return
		}
		status := InkStatus(a.Phase)
		At(ui.Box(c).Size(46, 46).Children(func() {
			Avatar(c, FaceOf(a.ID, a.Harness, s.faceStatus(a.ID, status), a.Orch, weightFor(46)), 46)
			s.faceMarks(c, k, a.ID, status, 46, weightFor(46))
		}), 15, 11)
		At(ui.Column(c).Children(func() {
			ui.Text(c, a.Name).Font(Serif).FontSize(21).FontWeight(600).LetterSpacing(0.21).LineHeight(1.15).TextColor(k.Ink).SingleLine().Width(f(sw - 73 - 40))
			s.stateWord(c, k, &a, status)
		}), 73, 10)
		turn := TurnViewOf(s.activityOf(a))
		var lines [][2]string
		if turn.Ask != nil && *turn.Ask != "" {
			lines = append(lines, [2]string{"ink", *turn.Ask})
		}
		latest := "Nothing said yet."
		if turn.Latest != nil {
			latest = turn.Latest.Text
			if turn.Latest.Full != "" {
				latest = turn.Latest.Full
			}
		}
		body(append(lines, [2]string{"line", latest})...)
	}), deckInset, deckInset).Label(a.Name + " (next card)")
}
