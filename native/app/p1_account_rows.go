package app

import (
	"github.com/egoist/mygo/ui"
)

// The account sheet's rows as the renderer draws them: .cr-acct-device /
// .cr-acct-secrow (9px 0, a hairline under, 10 apart), .cr-acct-kind (mono 11,
// 58 wide, muted), .cr-acct-seclabel (body 13, ink, takes the room) and
// .cr-acct-secstate (pixel 8 in a 1px box on the card).

// p1RowHead is one .cr-acct-device line; acts draws its verbs at the right.
func p1RowHead(c *ui.Context, k Ink, w float32, kind, label string, acts func()) {
	ui.Row(c).Width(w).Gap(10).AlignItems(ui.Center).Children(func() {
		ui.Text(c, kind).Font(k.mono()).FontSize(11).TextColor(k.Muted).MinWidth(58).NoWrap()
		ui.Text(c, label).Font(Sans).FontSize(13).TextColor(k.Ink).Grow(1).SingleLine()
		acts()
	})
}

// p1State is .cr-acct-secstate; thimac is its amber-deep, semibold variant.
func p1State(c *ui.Context, k Ink, label string, thimac bool) {
	fg := k.Ink
	if thimac {
		fg = k.SealText
	}
	b := ui.Box(c).Padding(1, 6).Border(1, k.Rule).Background(k.Card).Children(func() {
		// text-transform: uppercase is a look; the words stay what they were.
		t := ui.Text(c, k.caps(label)).Label(label).Font(k.mono()).FontSize(8).LetterSpacing(k.track(.48)).TextColor(fg).NoWrap()
		if thimac {
			t.FontWeight(600)
		}
	})
	if thimac {
		b.BorderColor(k.Rule)
	}
}

// p1DeviceRow is one device: its line, and the step-up under it when open.
func p1DeviceRow(c *ui.Context, k Ink, w float32, kind, label, state string, thimac bool, acts func(), stepUp func()) {
	ui.Column(c).Width(w).Padding(9, 0).Children(func() {
		p1RowHead(c, k, w, kind, label, func() {
			if state != "" {
				p1State(c, k, state, thimac)
			}
			acts()
		})
		if stepUp != nil {
			// .cr-acct-stepup: its own line under the row.
			ui.Column(c).Width(w).Margin(6, 0, 0, 0).Gap(8).Children(stepUp)
		}
	})
	ui.Box(c).Width(w).Height(1).Background(k.Hair2)
}

// p1Heading is .cr-acct-devices-heading.
func p1Heading(c *ui.Context, k Ink, label string) {
	ui.Box(c).Margin(14, 0, 6, 0).Children(func() {
		ui.Text(c, k.caps(label)).Font(k.mono()).FontSize(9).LetterSpacing(k.track(.9)).TextColor(k.Muted)
	})
}

// p1Hint is .gs-hint (or .gs-foot-note) on a sheet: 11px body in muted.
func p1Hint(c *ui.Context, k Ink, text string, w float32) {
	ui.Box(c).Margin(5, 0, 0, 0).Width(w).Children(func() {
		ui.Text(c, text).Font(Sans).FontSize(11).LineHeight(1.27).TextColor(k.Muted).Wrap().Width(w)
	})
}

// p1FootNote is .gs-foot-note on a sheet: the hint's face, 10 under what is above it.
func p1FootNote(c *ui.Context, k Ink, text string, w float32) {
	ui.Box(c).Margin(10, 0, 0, 0).Width(w).Children(func() {
		ui.Text(c, text).Font(Sans).FontSize(11).LineHeight(1.27).TextColor(k.Muted).Wrap().Width(w)
	})
}
