package app

import "github.com/egoist/mygo/ui"

// THE BANNER WHILE SOMEONE IS ON THIS MACHINE (RemotePanel.tsx ·
// RemoteHostBannerView, remote.css · .rp-host): a #7a2e1d pill fixed 8 from
// the window's top and centred over the header, a peach dot, who is on in
// 600 and the awake line at 0.85, and a white Stop. Measured off ref-p3.mjs ·
// host-banner.

var (
	rpHostRust = ui.Hex("#7a2e1d")
	rpHostDot  = ui.Hex("#ffd9cf")
)

func (s *Store) p3HostBanner(c *ui.Context, k Ink, ww float32, words *hostWordsOut) {
	bar := ui.Row(c).Absolute().Top(8).Left(0).Width(ww).Justify(ui.Center).ZIndex(120).PassThrough()
	bar.Children(func() {
		ui.Row(c).MaxWidth(ww-24).Padding(7, 8, 7, 12).Gap(10).AlignItems(ui.Center).Radius(k.R(12)).Background(rpHostRust).
			Shadow(0, 4, 16, 0, k.shadow(ui.RGBA(0, 0, 0, .3))).Role(ui.RoleStatus).Label("remote host").Children(func() {
			ui.Box(c).Size(8, 8).Radius(k.R(4)).Background(rpHostDot)
			// MyGo sets a line 1px lower than Chrome: the words give it back. The pill is
			// centred by translateX(-50%) on a fractional width, which MyGo snaps: Chrome's
			// title starts .5 in, its awake line .2 (each line on its own sub-pixel origin).
			ui.Column(c).MinWidth(0).Children(func() {
				ui.Text(c, words.Line).Font(rpFace).FontSize(12.5).FontWeight(600).LineHeight(1.3).TextColor(ui.RGB(255, 255, 255)).NoWrap().Margin(-1, -0.5, 1, 0.5)
				if words.Awake != nil {
					ui.Text(c, *words.Awake).Font(rpFace).FontSize(11).FontWeight(500).LineHeight(1.3).TextColor(ui.RGB(255, 255, 255)).Opacity(.85).NoWrap().Margin(-1, -0.2, 1, 0.2)
				}
			})
			tapFeel(ui.Box(c).MinHeight(32).Padding(0, 12).AlignItems(ui.Center).Justify(ui.Center).Radius(k.R(8)).Background(ui.RGB(255, 255, 255)).
				Label("Stop").OnClick(s.stopRemote), k.Ink, k.R(8)).Children(func() {
				ui.Text(c, "Stop").Font(rpFace).FontSize(12.5).FontWeight(700).LineHeight(1.2).TextColor(rpHostRust)
			})
		})
	})
}
