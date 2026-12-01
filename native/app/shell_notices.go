package app

import (
	"context"
	"fmt"
	"log"
	"runtime/debug"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// The cards that stay until answered (door-moved.css): a door of this Mac
// another Mac now serves (DoorMovedNotice.tsx · D14), and terminals from an
// earlier macOS login (TerminalSessionNotice.tsx). Both sit at the top right
// under the toasts' column, the old-login card under a moved door's.

func (s *Store) shellNotices(c *ui.Context, k Ink, w float32) {
	sh := &s.shell
	width := min(300, w-32)
	top := float32(60)
	if len(sh.doors) > 0 {
		ui.Column(c).Absolute().Top(top).Right(16).Width(width).Gap(8).ZIndex(119).Children(func() {
			for _, door := range sh.doors {
				s.doorMovedCard(c, k, door, width)
			}
		})
		top = 190
	} else {
		steadyGap(c)
	}
	notice := false
	if st := sh.session; st != nil {
		sentence := oldLoginSentence(st.Stale, st.ServerPid, st.ServerStartedAt, st.LoginAt)
		if sentence != "" && sh.later != laterFor(st) {
			notice = true
			ui.Column(c).Absolute().Top(top).Right(16).Width(width).ZIndex(118).Children(func() {
				noticeCard(c, k, "⏻", width, func() {
					noticeSentence(c, k, sentence)
					ui.Row(c).Gap(6).Children(func() {
						noticeButton(c, k, "LATER", false, false, func() {
							sh.later = laterFor(st)
							s.saveShellPrefs()
						})
					})
				})
			})
		}
	}
	if !notice {
		steadyGap(c)
	}
}

// laterFor is the key LATER is kept under: the server it was said of.
func laterFor(st *source.TerminalSession) string {
	if st.ServerStartedAt == nil {
		return ""
	}
	return jsNumber(*st.ServerStartedAt)
}

func (s *Store) doorMovedCard(c *ui.Context, k Ink, door source.MovedDoor, width float32) {
	sh := &s.shell
	busy := sh.doorBusy == door.Slug
	noticeCard(c, k, "◫", width, func() {
		noticeSentence(c, k, doorMovedSentence(door.Team, door.By))
		if sh.doorFailed == door.Slug {
			ui.Text(c, "It did not come back — "+door.By+" may be offline, or cookrew.dev unreachable.").
				Font(Mono).FontSize(10).LineHeight(1.45).TextColor(k.Wait).Wrap().Width(width - 24 - 32)
		}
		ui.Row(c).Gap(6).Children(func() {
			label := "TAKE IT BACK"
			if busy {
				label = "TAKING IT BACK…"
			}
			noticeButton(c, k, label, true, busy, func() { s.takeBackDoor(door.Slug) })
			noticeButton(c, k, "LEAVE IT", false, false, func() { s.forgetDoor(door.Slug) })
		})
	})
}

func (s *Store) forgetDoor(slug string) {
	s.dropDoor(slug)
	if d, ok := s.src.(source.Doors); ok {
		s.act(func(ctx context.Context) { d.ClearMovedDoor(ctx, slug) })
	}
}

func (s *Store) dropDoor(slug string) {
	kept := s.shell.doors[:0:0]
	for _, d := range s.shell.doors {
		if d.Slug != slug {
			kept = append(kept, d)
		}
	}
	s.shell.doors = kept
}

func (s *Store) takeBackDoor(slug string) {
	d, ok := s.src.(source.Doors)
	if !ok {
		return
	}
	s.shell.doorBusy, s.shell.doorFailed = slug, ""
	s.act(func(ctx context.Context) {
		back, err := d.TakeBackDoor(ctx, slug)
		s.update(func() {
			s.shell.doorBusy = ""
			if err == nil && back {
				s.dropDoor(slug)
				return
			}
			// Named rather than swallowed: the door did not come back.
			s.shell.doorFailed = slug
		})
	})
}

func noticeCard(c *ui.Context, k Ink, glyph string, width float32, body func()) {
	ui.Row(c).Width(width).Padding(10, 12).Gap(10).AlignItems(ui.Start).Background(k.Card).Border(2, k.Gold).
		Shadow(4, 4, 0, 0, k.Gold).Label("alert").Children(func() {
		ui.Text(c, glyph).FontSize(11).Size(22, 22).TextAlign(ui.Center).LineHeight(1.8).Radius(11).Border(1.5, k.Rule).Background(k.GoldSoft)
		ui.Column(c).Grow(1).MinWidth(0).Gap(7).Children(body)
	})
}

func noticeSentence(c *ui.Context, k Ink, s string) {
	ui.Text(c, s).Font(Mono).FontSize(11).LineHeight(1.45).TextColor(k.Ink).Wrap().FillWidth()
}

func noticeButton(c *ui.Context, k Ink, label string, primary, disabled bool, click func()) {
	bg, border := k.Card, k.Hair2
	if primary {
		bg, border = k.Gold, k.Rule
	}
	b := ui.Box(c).Padding(4, 8).Background(bg).Border(1.5, border).Label(label).Disabled(disabled).OnClick(click).Children(func() {
		ui.Text(c, label).Font(Mono).FontSize(10).FontWeight(700).LetterSpacing(0.4).TextColor(k.Ink).NoWrap()
	})
	if disabled {
		b.Opacity(0.6)
	}
}

// crashState is ErrorBoundary.tsx's error: what broke, said, and recorded.
type crashState struct {
	message string
}

// guard is the whole app's last line (ErrorBoundary.tsx): a panic in body is
// recorded and the next frame draws the crash panel. It must run directly in
// a Children closure: that closure's return puts the element stack back.
func (s *Store) guard(c *ui.Context, body func()) {
	defer func() {
		if r := recover(); r != nil {
			msg := fmt.Sprint(r)
			if err, ok := r.(error); ok {
				msg = err.Error()
			}
			// It has been recorded on the Mac: the log is where the desktop keeps a renderer's crash.
			log.Printf("[cookrew] render crash: %s\n%s", msg, debug.Stack())
			s.shell.crash = &crashState{message: msg}
			c.Invalidate()
		}
	}()
	body()
}

// crashPanel is the panel the boundary shows (styles.css · .crash-panel).
func (s *Store) crashPanel(c *ui.Context, k Ink, w, h float32) {
	cr := s.shell.crash
	ui.Column(c).Size(w, h).AlignItems(ui.Center).Justify(ui.Center).Gap(12).Background(k.Paper).Label("alert").Children(func() {
		ui.Text(c, "Cookrew hit an error").Font(Sans).FontSize(24).FontWeight(700).TextColor(k.Ink)
		ui.Text(c, cr.message).Font(Mono).FontSize(13).TextColor(k.Ink).Wrap().TextAlign(ui.Center).Width(min(w*0.9, 720))
		ui.Text(c, "It has been recorded on the Mac. Reloading usually brings Cookrew back.").Font(Sans).FontSize(16).
			TextColor(k.InkSoft).Opacity(0.75).TextAlign(ui.Center).Wrap().Width(min(w-32, 720))
		ui.Row(c).Gap(10).Children(func() {
			crashButton(c, k, "Reload", func() { s.reloadAfterCrash() })
			crashButton(c, k, "Try again", func() { s.shell.crash = nil })
		})
	})
}

func crashButton(c *ui.Context, k Ink, label string, click func()) {
	ui.Box(c).Height(32).Padding(0, 14).Radius(6).Background(k.Card).Border(1, k.Rule).AlignItems(ui.Center).Label(label).OnClick(click).Children(func() {
		ui.Text(c, label).Font(Sans).FontSize(13).TextColor(k.Ink)
	})
}

// reloadAfterCrash is the page's reload, for a window that is not a page:
// every sheet and menu shut, back at the first stop, and everything read again.
func (s *Store) reloadAfterCrash() {
	s.shell.crash = nil
	s.moreOpen, s.board, s.inspector, s.card, s.full, s.item = false, nil, nil, "", "", ""
	s.closeWorkspaceWall()
	s.creating, s.directories, s.launch, s.closing = nil, nil, nil, ""
	if s.routing != nil {
		s.routing.open = false
	}
	s.cards.menu = nil
	s.stop = StopDevices
	s.resync()
}
