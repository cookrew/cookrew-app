package app

import (
	"strings"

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
	s.daemonRefused, s.daemonWords = false, ""
}

// DaemonLog adds what a stopped daemon said last (the end of its stderr) and the
// version that stopped. Before it, a Windows person whose app never opened read
// "exit status 1" and one button, Quit: not which version, not why, not what to do.
func (s *Store) DaemonLog(version, words string) {
	s.daemonVersion, s.daemonWords = version, strings.TrimSpace(words)
}

// DaemonRefused puts the sheet up for a start cookrewd declined: exit 78
// (core/daemon · ExitRefused, src/main/daemon/exit-refused.ts). Not a crash,
// so no report is asked for (crash_desktop.go · refusalOf). words are its own,
// the last of its stderr ("Refusing to start: this shell is a Cookrew terminal
// …"), shown as they are: "Start Cookrew again" from the same place is refused
// again, so the way out is the one they name (crash issue #141).
func (s *Store) DaemonRefused(words string) {
	s.daemonDown = "refused to start"
	s.daemonRefused, s.daemonWords = true, strings.TrimSpace(words)
}

// daemonSheet is the sheet itself: the title, the sentence, and one way out.
func (s *Store) daemonSheet(c *ui.Context, k Ink, w, h float32) {
	if s.daemonDown == "" {
		return
	}
	title := "Cookrew stopped"
	say := "Cookrew's background process " + s.daemonDown + ". Start Cookrew again."
	if s.daemonRefused {
		title, say = "Cookrew didn't start", s.daemonWords
		if say == "" {
			say = "Cookrew's background process refused to start."
		}
	}
	sw := min(float32(420), w-40)
	quit := func() {
		if s.Quit != nil {
			s.Quit()
		}
	}
	ui.Box(c).Absolute().Left(0).Top(0).Size(w, h).ZIndex(300).Background(ui.RGB(0, 0, 0).Alpha(.55)).
		Key("daemon-gone").Label(title).OnClick(func() {}).Children(func() {
		ui.Column(c).Width(sw).Padding(20, 22).Gap(10).Background(k.Card).Radius(k.R(12)).
			Shadow(0, 14, 36, 0, k.shadow(k.Shadow)).Attach(ui.AnchorCenter, ui.AnchorCenter).Children(func() {
			ui.Text(c, title).Font(k.face()).FontSize(18).FontWeight(600).TextColor(k.Ink)
			ui.Text(c, say).
				Font(Sans).FontSize(12.5).LineHeight(1.45).TextColor(k.InkSoft).Wrap().Width(sw - 44)
			if !s.daemonRefused {
				small := func(text string) {
					ui.Text(c, text).Font(Sans).FontSize(11.5).LineHeight(1.45).TextColor(k.InkSoft).Wrap().Width(sw - 44)
				}
				small("If it stops again, install the latest version from cookrew.dev/download.")
				if s.daemonVersion != "" {
					small("This is Cookrew " + s.daemonVersion + ".")
				}
				if s.daemonWords != "" {
					small("It said last: " + s.daemonWords)
				}
			}
			ui.Row(c).Gap(8).Justify(ui.End).Width(sw - 44).Children(func() {
				frButton(c, k, "Quit Cookrew", true, false, quit)
			})
		})
	})
}
