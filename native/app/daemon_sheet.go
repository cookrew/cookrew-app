package app

import (
	"github.com/egoist/mygo/ui"
)

// THE DAEMON WENT AWAY, SAID IN THE WINDOW (shell/index.ts · daemonGone).
//
// Under the Electron shell the app could not run without cookrewd: its line
// closing showed a box — "Cookrew stopped" / "Cookrew's background process
// {reason}. Start Cookrew again." — and then quit. The same words here, as a
// sheet over the last frame: the app has nothing to drive without it, and a
// silent log line left a window that looked alive and did nothing.

// DaemonGone puts that sheet up. reason is the daemon's own: "exited (1)",
// "closed its line to the app", "refused to start (exit 78: see its log)".
func (s *Store) DaemonGone(reason string) {
	s.daemonDown = reason
}

// daemonSheet is the sheet itself: the title, the sentence, and one way out.
func (s *Store) daemonSheet(c *ui.Context, k Ink, w, h float32) {
	if s.daemonDown == "" {
		return
	}
	sw := min(float32(420), w-40)
	quit := func() {
		if s.Quit != nil {
			s.Quit()
		}
	}
	ui.Box(c).Absolute().Left(0).Top(0).Size(w, h).ZIndex(300).Background(ui.RGB(0, 0, 0).Alpha(.55)).
		Key("daemon-gone").Label("Cookrew stopped").OnClick(func() {}).Children(func() {
		ui.Column(c).Width(sw).Padding(20, 22).Gap(10).Background(k.Card).Radius(12).
			Shadow(0, 14, 36, 0, k.Shadow).Attach(ui.AnchorCenter, ui.AnchorCenter).Children(func() {
			ui.Text(c, "Cookrew stopped").Font(Serif).FontSize(18).FontWeight(600).TextColor(k.Ink)
			ui.Text(c, "Cookrew's background process "+s.daemonDown+". Start Cookrew again.").
				Font(Sans).FontSize(12.5).LineHeight(1.45).TextColor(k.InkSoft).Wrap().Width(sw - 44)
			ui.Row(c).Gap(8).Justify(ui.End).Width(sw - 44).Children(func() {
				frButton(c, k, "Quit Cookrew", true, false, quit)
			})
		})
	})
}
