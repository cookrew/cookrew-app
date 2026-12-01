package app

import (
	"unicode/utf8"

	"github.com/egoist/mygo/ui"
)

// accountNudgeView is AccountNudge.tsx's .fr-nudge as App mounts it: outside
// .zv-root, so every --zv-* token falls back (#f4efe4 paper, #1d1a16 ink,
// ui-monospace, a hairline of black at .12, and .fr-go with no background at all).
//
// It is fixed at left 50% with no width of its own, so it shrinks to the half of
// the window right of its left edge: the sentence and both buttons shrink in
// proportion to their natural widths (flex-shrink 1) and wrap. That is how the
// renderer draws it on a desktop window, and so it is drawn here.
func (s *Store) accountNudgeView(c *ui.Context, k Ink, w float32) {
	if !s.nudge.settled || !s.nudgeEligible() || (s.routing != nil && s.routing.open) {
		steadyGap(c) // it comes and goes by itself (steady.go)
		return
	}
	const (
		words = "No AI account yet, so agents have nothing to run on."
		goes  = "Set one up"
		later = "Not now"
		// The renderer lays this out in ui-monospace, SF Mono on a Mac: 0.568em
		// (7.1px at 12.5, from the renderer's own widths), so the widths are its.
		adv = 12.5 * 0.568
	)
	text := float32(utf8.RuneCountInString(words)) * adv
	b1 := 36 + float32(utf8.RuneCountInString(goes))*adv
	b2 := 20 + float32(utf8.RuneCountInString(later))*adv
	natural := text + b1 + b2
	// padding 14 + 10, two gaps of 10
	box := min(w/2, natural+44, w-24)
	if inner := box - 44; natural > inner {
		f := inner / natural
		text, b1, b2 = text*f, b1*f, b2*f
	}
	paper, ink := ui.Hex("#f4efe4"), ui.Hex("#1d1a16")
	button := func(label string, pad, width float32, bold bool, do func()) {
		weight := 400
		if bold {
			weight = 700 // 600 asks for a face the mono family has only at 700
		}
		ui.Box(c).Width(width).MinHeight(36).Padding(0, pad).AlignItems(ui.Center).Justify(ui.Center).Label(label).OnClick(do).Children(func() {
			ui.Text(c, label).Font(Mono).FontSize(12.5).FontWeight(weight).LineHeight(1.3).TextColor(ink).Wrap().Width(width-2*pad).TextAlign(ui.Center).Translate(0, -1)
		})
	}
	ui.Row(c).Absolute().Left((w-box)/2).Bottom(96).Width(box).ZIndex(60).Padding(8, 10, 8, 14).Gap(10).AlignItems(ui.Center).
		Radius(999).Background(paper).Shadow(0, 6, 24, 0, ui.RGB(0, 0, 0).Alpha(.18)).InsetShadow(0, 0, 0, 1, ui.RGB(0, 0, 0).Alpha(.12)).
		Children(func() {
			// Mono sits a pixel lower in its line in MyGo than in Chrome: drawn one up.
			ui.Text(c, words).Font(Mono).FontSize(12.5).LineHeight(1.3).TextColor(ink).Wrap().Width(text).Translate(0, -1)
			button(goes, 18, b1, true, s.openRouting)
			button(later, 10, b2, false, func() { s.nudge.dismissed = true; s.syncAccountNudge() })
		})
}
