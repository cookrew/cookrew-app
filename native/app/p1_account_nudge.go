package app

import (
	"github.com/egoist/mygo/ui"
)

// accountNudgeView is AccountNudge.tsx's .fr-nudge: a paper pill fixed 96 above
// the window's foot and centred, as wide as its words and buttons (at most the
// window less 24): the sentence, Set one up in paper on an ink pill, Not now in
// muted. It wears the skin's ink tokens (zoom.css gives them to .fr-nudge, which
// App mounts beside .zv-root, not in it) and the app's mono.
func (s *Store) accountNudgeView(c *ui.Context, k Ink, w float32) {
	if !s.nudge.settled || !s.nudgeEligible() || (s.routing != nil && s.routing.open) {
		steadyGap(c) // it comes and goes by itself (steady.go)
		return
	}
	const (
		words = "No AI account yet, so agents have nothing to run on."
		goes  = "Set one up"
		later = "Not now"
	)
	text, _ := c.MeasureText(0, ui.Span{Text: words, Font: Mono, Size: 12.5})
	b1, _ := c.MeasureText(0, ui.Span{Text: goes, Font: Mono, Size: 12.5, Weight: 600})
	b2, _ := c.MeasureText(0, ui.Span{Text: later, Font: Mono, Size: 12.5})
	b1, b2 = b1+36, b2+20
	// padding 14 + 10, two gaps of 10
	box := min(text+b1+b2+44, w-24)
	button := func(label string, pad, width float32, fill, fg ui.Color, weight int, do func()) {
		tapFeel(ui.Box(c).Width(width).Height(36).Padding(0, pad).Radius(k.R(999)).Background(fill).AlignItems(ui.Center).Justify(ui.Center).Label(label).OnClick(do), k.Ink, k.R(999)).Children(func() {
			ui.Text(c, label).Font(Mono).FontSize(12.5).FontWeight(weight).LineHeight(1.3).TextColor(fg).NoWrap().Translate(0, -1)
		})
	}
	ui.Row(c).Absolute().Left((w-box)/2).Bottom(96).Width(box).ZIndex(60).Padding(8, 10, 8, 14).Gap(10).AlignItems(ui.Center).
		Radius(k.R(999)).Background(k.Paper).Shadow(0, 6, 24, 0, k.shadow(ui.RGB(0, 0, 0).Alpha(.18))).InsetShadow(0, 0, 0, 1, k.Hair2).
		Children(func() {
			// Mono sits a pixel lower in its line in MyGo than in Chrome: drawn one up.
			ui.Text(c, words).Font(Mono).FontSize(12.5).LineHeight(1.3).TextColor(k.Ink).Wrap().Width(max(0, box-44-b1-b2)).Translate(0, -1)
			button(goes, 18, b1, k.Ink, k.Paper, 600, s.openRouting)
			button(later, 10, b2, ui.Transparent, k.Muted, 400, func() { s.nudge.dismissed = true; s.syncAccountNudge() })
		})
}
