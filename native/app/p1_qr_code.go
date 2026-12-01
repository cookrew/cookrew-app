package app

import (
	"github.com/egoist/mygo/ui"
)

// p1QrCode is QrCode.tsx as .cr-acct-qr draws it: white, 200 across (at most the
// width it has), a 2px line round it, 12 above and 6 under, centred. The
// modules are qrSVG's, so the picture is the renderer's to the module.
func p1QrCode(c *ui.Context, k Ink, rows []string, label string, w float32) {
	if len(rows) == 0 {
		return
	}
	svg, err := ui.ParseSVG([]byte(qrSVG(qrRows(rows))))
	if err != nil {
		return
	}
	side := min(w, 200)
	ui.Box(c).Width(w).Margin(12, 0, 6, 0).AlignItems(ui.Center).Children(func() {
		ui.Box(c).Size(side, side).Background(ui.RGB(255, 255, 255)).Border(2, k.Rule).Label(label).Children(func() {
			ui.Image(c, svg).Size(side-4, side-4).Fit(ui.Contain)
		})
	})
}

// p1Secret is .cr-acct-secret: the secret as text, mono 13 at .12em, centred.
// Its 10 under collapses into the .gs-label's 16 that always follows (MyGo adds
// margins rather than collapsing them), so it carries none here.
func p1Secret(c *ui.Context, k Ink, secret string, w float32) {
	ui.Box(c).Width(w).AlignItems(ui.Center).Children(func() {
		ui.Text(c, secret).Font(Mono).FontSize(13).LetterSpacing(1.56).TextColor(k.Ink).Wrap().MaxWidth(w).TextAlign(ui.Center)
	})
}
