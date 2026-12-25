package app

import (
	"context"
	"fmt"
	"log"
	"math"
	"runtime/debug"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// The cards that stay until answered (door-moved.css): a door of this Mac
// another Mac now serves (DoorMovedNotice.tsx · D14), and terminals from an
// earlier macOS login (TerminalSessionNotice.tsx). Both sit at the top right
// under the toasts' column, the old-login card under a moved door's; like the
// toasts they begin under the head of a card that stands there (notice_place.go).

func (s *Store) shellNotices(c *ui.Context, k Ink, w float32) {
	sh := &s.shell
	width := min(300, w-32)
	under := float32(0) // the old-login card's place under a moved door's
	if len(sh.doors) > 0 {
		ui.Column(c).Absolute().Top(s.noticeTop(w, width)).Right(noticeRight).Width(width).Gap(8).ZIndex(119).Children(func() {
			for _, door := range sh.doors {
				s.doorMovedCard(c, k, door, width)
			}
		})
		under = 130
	} else {
		steadyGap(c)
	}
	notice := false
	if st := sh.session; st != nil {
		sentence := oldLoginSentence(st.Stale, st.ServerPid, st.ServerStartedAt, st.LoginAt)
		if sentence != "" && sh.later != laterFor(st) {
			notice = true
			// .door-moved.old-login: the same card, 340 wide for its longer sentence.
			wide := min(340, w-32)
			ui.Column(c).Absolute().Top(s.noticeTop(w, wide) + under).Right(noticeRight).Width(wide).ZIndex(118).Children(func() {
				noticeCard(c, k, "⏻", wide, func() {
					noticeSentence(c, k, sentence)
					if more := recoveryWords(st.Recovery, st.Busy); more != "" {
						noticeSentence(c, k, more)
					}
					if st.Recovery == "restarting" {
						return
					}
					ui.Row(c).Gap(6).Children(func() {
						if st.Recovery != "app-old" {
							label := "RESTART NOW"
							if sh.restarting {
								label = "RESTARTING…"
							}
							noticeButton(c, k, label, true, sh.restarting, s.restartTerminals)
						}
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

// restartTerminals is RESTART NOW: a herdr server in this login at once,
// mid-turn agents or not (herdr-stale-recovery.ts · restartNow).
func (s *Store) restartTerminals() {
	ts, ok := s.src.(source.TerminalSessions)
	if !ok || s.shell.restarting {
		return
	}
	s.shell.restarting = true
	s.act(func(ctx context.Context) {
		st, err := ts.TerminalRestart(ctx)
		s.update(func() {
			s.shell.restarting = false
			if err == nil && st != nil {
				s.shell.session = st
			}
		})
	})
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
			// 14.5 to a line (.door-moved-bad's 1.45), the box pinned to it; the mono lifted 1px.
			bad := "It did not come back — " + door.By + " may be offline, or cookrew.dev unreachable."
			bw, _ := c.MeasureText(0, ui.Span{Text: bad, Font: Mono, Size: 10})
			lines := max(1, float32(math.Ceil(float64(bw/(width-58)))))
			ui.Text(c, bad).Font(Mono).FontSize(10).LineHeight(1.45).TextColor(k.Wait).Wrap().FillWidth().Height(14.5*lines).Margin(-1, 0, 1, 0)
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

// noticeCard is .door-moved-card in the ink: the paper card on its hairline
// (inset, so 11/13 in), radius 12, the lift; the glyph's disc 22 on the rule.
func noticeCard(c *ui.Context, k Ink, glyph string, width float32, body func()) {
	ui.Row(c).Width(width).Padding(11, 13).Gap(10).AlignItems(ui.Start).Background(k.Card).Radius(k.R(12)).InsetShadow(0, 0, 0, 1, k.Hair2).
		Shadow(0, 1, 2, 0, k.shadow(ui.RGB(40, 30, 15).Alpha(.06))).Shadow(0, 10, 28, 0, k.shadow(ui.RGB(40, 30, 15).Alpha(.1))).Label("alert").Children(func() {
		ui.Box(c).Size(22, 22).Radius(k.R(11)).Background(k.GoldSoft).InsetShadow(0, 0, 0, 1, k.Rule).Shrink(0).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
			ui.Text(c, glyph).FontSize(11).TextColor(k.Ink).NoWrap()
		})
		ui.Column(c).Width(width - 26 - 22 - 10).Gap(7).Children(body)
	})
}

func noticeSentence(c *ui.Context, k Ink, s string) {
	// The mono sits 1px low here: lifted, its box kept.
	ui.Text(c, s).Font(Mono).FontSize(11).LineHeight(1.45).TextColor(k.Ink).Wrap().FillWidth().Margin(-1, 0, 1, 0)
}

// noticeButton is .door-moved-b: 10px caps, 4/8 in on a 1px edge (the CSS's 1.5 at ×1).
func noticeButton(c *ui.Context, k Ink, label string, primary, disabled bool, click func()) {
	bg, border := k.Card, k.Hair2
	if primary {
		bg, border = k.Gold, k.Rule
	}
	b := ui.Box(c).Height(23).Padding(0, 9).Background(bg).InsetShadow(0, 0, 0, 1, border).Justify(ui.Center).Label(label).Children(func() {
		ui.Text(c, label).Font(Mono).FontSize(10).FontWeight(700).LetterSpacing(0.4).TextColor(k.inkOn(primary)).NoWrap()
	})
	tapButton(b, k.Ink, 0, disabled, click)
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
	// A column 12 apart, centred, with the page's own defaults on its parts:
	// the h2's 0.83em and the pre's 1em margins (they do not collapse into the gap).
	ui.Column(c).Size(w, h).AlignItems(ui.Center).Justify(ui.Center).Gap(12).Background(k.Paper).Label("alert").Children(func() {
		ui.Text(c, "Cookrew hit an error").Font(Sans).FontSize(24).FontWeight(700).TextColor(k.Ink).Height(29).NoWrap().Margin(19.92, 0, 19.92, 0)
		// <pre>: the page's monospace, 13px, wrapped and centred within min(90vw, 720).
		ui.Text(c, cr.message).Font("Menlo, monospace").FontSize(13).LineHeight(21.0/13).TextColor(k.Ink).Wrap().TextAlign(ui.Center).
			MaxWidth(min(w*0.9, 720)).Margin(13, 0, 13, 0)
		ui.Text(c, "It has been recorded on the Mac. Reloading usually brings Cookrew back.").Font(Sans).FontSize(16).LineHeight(1.25).
			TextColor(k.InkSoft).Opacity(0.75).TextAlign(ui.Center).Wrap().Padding(0, 16).MaxWidth(w)
		ui.Row(c).Gap(10).Children(func() {
			crashButton(c, k, "Reload", func() { s.reloadAfterCrash() })
			crashButton(c, k, "Try again", func() { s.shell.crash = nil })
		})
	})
}

// crashButton is a <button> with no class: the page's own, grey on its thin
// edge, 13.33px Arial in black, 1/6 in — the boundary styles none of its own.
func crashButton(c *ui.Context, k Ink, label string, click func()) {
	_ = k
	tapFeel(ui.Box(c).Height(21).Padding(0, 7).Radius(k.R(3)).Background(ui.RGB(239, 239, 239)).InsetShadow(0, 0, 0, 1, ui.RGB(169, 169, 169)).
		AlignItems(ui.Center).Justify(ui.Center).Label(label).OnClick(click), k.Ink, k.R(3)).Children(func() {
		ui.Text(c, label).Font("Arial, Helvetica, sans-serif").FontSize(13.333).TextColor(ui.RGB(0, 0, 0)).NoWrap()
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
	s.stop = StopAgents
	s.resync()
}
