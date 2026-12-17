package app

import (
	"github.com/egoist/mygo/ui"
)

// THE PHONE'S PINNED BUTTON SITS IN ITS BAR (owner 12-17, S24: 「这三块，改一下原生app的UI交互
// 逻辑改UX友好」). The pinned panel's « 📌 N tab floated over the first reply, a 28 high target
// half over the feed. On a phone the bar holds it instead: a button like the magnifier,
// the pin and how many, lit while the panel is open; a press opens or closes the panel.

// p6RouteNameRight is the bar's width that is not the workspace's name: the mark and the
// device step before it (≈100), and the buttons after it at their widest (More, the account,
// the magnifier, Pinned, with their gaps ≈152).
const p6RouteNameRight = 252

// p6HeaderPinsShown is whether the phone's bar holds the Pinned button this frame.
func (s *Store) p6HeaderPinsShown() bool {
	return s.stop == StopAgents && s.openWorkspace() != nil && len(s.railCards()) > 0
}

// p6HeaderPins draws the Pinned button right of `right` in the phone's bar, at its row's top
// (the magnifier's), and returns its width (0 when there is nothing pinned).
func (s *Store) p6HeaderPins(c *ui.Context, k Ink, right, top float32) float32 {
	s.p6.headerPins = s.p6HeaderPinsShown()
	if !s.p6.headerPins {
		steadyGap(c)
		return 0
	}
	n := len(s.railCards())
	ws := s.railWorkspace()
	open := s.rail.sheet != "" && s.rail.sheet == ws
	bg := k.Card
	if open {
		bg = k.GoldSoft
	}
	const w = 30
	label := "Open the pinned artifacts"
	if open {
		label = "Close the pinned artifacts"
	}
	tapFeel(ui.Box(c.Key("header-pins")).Absolute().Right(right).Top(top).Size(w, 28).Background(bg).Radius(k.R(6)).Border(1, k.Rule).
		Focusable().Label(label).OnClick(func() {
		if open {
			s.rail.sheet = ""
			return
		}
		// One sheet at a time on a phone: the pinned page takes the screen from the dock
		// and from a role's detail or review (as the old edge tab did).
		s.roles.detail, s.roles.review = nil, nil
		s.adock.open, s.adock.hot = false, false
		s.rail.sheet = ws
	}), k.Ink, k.R(6)).Children(func() {
		At(pinGlyph(c, k, k.Seal, 14, true), 8, 6)
		if n > 1 {
			ui.Text(c, itoa(n)).Font(Mono).FontSize(10).FontWeight(700).LineHeight(1.4).TextColor(k.Paper).TextAlign(ui.Center).
				Size(14, 14).Radius(k.R(7)).Background(k.InkSoft).Absolute().Right(-7).Top(-7).PassThrough()
		}
	})
	return w
}
