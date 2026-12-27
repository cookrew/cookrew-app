package app

import (
	"context"
	"fmt"
	"strings"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// The ⋯ menu (HeaderMore.tsx), every row in its order: how many agents are
// working, the open agent's own rows, Connection (the phone's), Routing,
// Activity…, Sounds, Notifications, Skin, the Apple Watch, the remote switch, the update rows, usage data, Launch settings,
// Refresh. A row the source cannot back is not drawn, as in the renderer.
// No Workspaces… and no Agent light (owner 12-18: 「去掉菜单栏里的workspaces和agent light」):
// a workspace is renamed from its row in the dock or the board's Rename, the light keeps the look last picked.
// header.css · .cr-more-menu: 250 wide at least, 6 under the button, its
// right edge on the button's.

// moreCounts is the bar's busy/terminal count: the canvas's terminals, and those thinking.
func (s *Store) moreCounts() (busy, total int) {
	if s.Workspace == nil {
		return 0, 0
	}
	for _, n := range s.Workspace.Nodes {
		if n.Kind != "terminal" {
			continue
		}
		total++
		if a, ok := s.Activity[n.ID]; ok && a.Phase == "thinking" {
			busy++
		}
	}
	return busy, total
}

// isRemote: a device elsewhere (the console, a phone, another machine's window), not the
// machine's own window. The two sources say it by what they are. Launch settings used to say
// it, while they were the machine's own window's alone; they are every door's now, and only a
// source that is neither of the two (a test's) is still read that way.
func (s *Store) isRemote() bool {
	switch s.src.(type) {
	case nil, *source.Owner:
		return false
	case *source.Remote:
		return true
	}
	_, here := s.src.(source.LaunchSettings)
	return !here
}

// ownersRoutes is whether this machine answers its owner's routes to this device
// (main/owner-routes.ts): always at its own window; from elsewhere, once one of them has
// answered at the start (shell_state.go). An older machine has none, a read-only viewer is
// refused them and a room's member is never asked: a row that opens on them is not offered
// there, where pressing it would do nothing.
func (s *Store) ownersRoutes() bool {
	if s.member != nil {
		return false
	}
	return !s.isRemote() || s.shell.telemetry != nil || s.shell.notifyKnown
}

// openMore opens the menu and reads what its rows say that is not pushed.
func (s *Store) openMore() {
	s.moreOpen = true
	// The capsule's list closes: its veil covers the stage, not the bar ⋯ is pressed in,
	// and two lists open at once read as one over the other.
	s.p6.pending = ""
	if _, ok := s.src.(source.Routing); ok && (s.routing == nil || !s.routing.read) {
		s.readRoute()
	}
	s.readRemote()
}

func (s *Store) workspaceMoreMenu(c *ui.Context, k Ink, w, h float32) {
	if c.Shortcut(0, ui.KeyEscape) {
		s.moreOpen = false
		return
	}
	sh := &s.shell
	// The menu is as wide as its widest label (the notes wrap inside it), 250 at least:
	// the widths are those the labels measured as they were drawn last.
	width := min(max(250, 48+sh.moreWidest), w-16)
	sh.moreWidest = 0
	ui.Box(c).Absolute().Left(0).Top(0).Size(w, h).ZIndex(100).OnClick(func() { s.moreOpen = false }).Children(func() {
		menu := ui.Column(c).Absolute().Top(44).Right(16+s.p7Bar()).Width(width).Padding(4).Background(k.Card).Radius(k.R(12)).
			Border(1, k.Hair2).Shadow(0, 10, 28, 0, k.shadow(k.Shadow))
		k.Panel(menu, "menu").OnClick(func() {}).Children(func() {
			finger := fingerFirst(c)
			if s.ConsoleAccount == nil && !finger {
				s.moreMenuRows(c, k, w)
				return
			}
			// The phone app's account heads its menu (phone_home.go); the two together scroll
			// within the screen. So do the rows a finger makes higher (moreRowH): their bar
			// shows while there are more of them than the screen holds.
			rows := ui.Scroll(c.Key("more-scroll")).FillWidth().MaxHeight(max(120, h-60))
			if finger {
				rows = rows.KeepScrollbars(true).ScrollbarStyle(ui.ScrollbarStyle{ThumbWidth: 3, TrackWidth: 7, Thumb: k.Muted})
			}
			rows.Children(func() {
				ui.Column(c).FillWidth().Children(func() {
					if s.ConsoleAccount != nil {
						s.consoleAccountRows(c, k)
					}
					s.moreMenuRows(c, k, w)
				})
			})
		})
	})
}

// moreMenuRows are ⋯'s rows, in their order.
func (s *Store) moreMenuRows(c *ui.Context, k Ink, w float32) {
	sh := &s.shell
	busy, total := s.moreCounts()
	ui.Row(c).FillWidth().Padding(7, 8, 8, 8).Gap(8).AlignItems(ui.Center).Children(func() {
		phase := "idle"
		if busy > 0 {
			phase = "thinking"
		}
		s.inkFace(c, FaceOf("cookrew", "", InkStatus(phase), false, "mini"), 14, InkStatus(phase))
		ui.Text(c, fmt.Sprintf("%d/%d WORKING", busy, total)).Font(Mono).FontSize(10).LetterSpacing(1).TextColor(k.InkSoft).NoWrap()
		if s.shell.demo {
			ui.Box(c).Size(21, 17).Padding(2, 4).Radius(k.R(4)).Background(k.VioletSoft).Label("Demo data").Children(func() {
				k.CrGlyph(c, "demo", k.Ink, 11)
			})
		}
	})
	ui.Box(c).FillWidth().Height(1).Background(k.Rule).Margin(0, 0, 4, 0)
	s.fullMoreRows(c, k, w)
	s.itemMoreRows(c, k) // an artifact in full: Back and Remove, as an agent's (full_card.go)
	if s.isRemote() {
		tapFeel(ui.Row(c).FillWidth().Height(moreRowH(c)).Padding(0, 8).Gap(8).AlignItems(ui.Center).Label("Connection").OnClick(s.openConnection), k.Ink, 0).Children(func() {
			s.pathBadge(c, k)
			s.moreLabel(c, k, "Connection")
		})
	}
	// The computer's shared folders (files_sheet.go), where it is read from afar. They stood on a
	// far note's card alone; an artifact's card is the same on every machine (owner 12-25).
	if _, ok := s.src.(source.Artifacts); ok {
		s.moreItem(c, k, "attach", "Files…", false, true, s.openFiles, nil)
	}
	// Routing is offered where the gateway is (routeState.available); until its first answer, where the source has it.
	_, routes := s.src.(source.Routing)
	if (s.routing != nil && s.routing.available) || (routes && (s.routing == nil || !s.routing.read)) {
		status := ""
		if s.routing.state != nil {
			status = s.routing.state.Status
		}
		s.moreItem(c, k, "", "Routing", false, true, s.openRouting, func() {
			lamp := k.Dim
			switch status {
			case "online":
				lamp = k.Moss
			case "offline":
				lamp = k.Wait
			}
			// The lamp in an icon's 13, so Routing's words start where the other rows' do.
			ui.Box(c).Size(13, 13).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
				ui.Box(c).Size(8, 8).Radius(k.R(4)).Background(lamp).Border(1, k.Rule)
			})
		})
	} else {
		// Rows that come and go with a read keep their place (steady.go).
		steadyGap(c)
	}
	s.moreItem(c, k, "summary", "Activity…", false, true, s.openMetrics, nil)
	sounds := "Sounds on"
	if sh.soundsOff {
		sounds = "Sounds off"
	}
	s.moreItem(c, k, "speaker", sounds, !sh.soundsOff, true, func() {
		sh.soundsOff = !sh.soundsOff
		s.saveShellPrefs()
		s.moreOpen = false
	}, nil)
	if sh.notifyKnown && sh.notify != nil {
		on := *sh.notify
		label := "Notifications off"
		if on {
			label = "Notifications on"
		}
		s.moreItem(c, k, "dot", label, on, true, func() {
			s.setNotifications(!on)
			s.moreOpen = false
		}, nil)
	} else {
		steadyGap(c)
	}
	s.moreItem(c, k, "skin", "Skin: "+skinName(s.skinID())+"…", false, true, s.openSkinSheet, nil)
	// The console page's full screen (the Devices level's ⋯ held it; owner 2026-12-19).
	if fs := s.PageFullscreen; fs != nil && fs.Offered() {
		on := fs.On()
		label := "Full screen"
		if on {
			label = "Exit full screen"
		}
		s.moreItem(c, k, "fullscreen", label, on, true, func() {
			s.moreOpen = false
			fs.Toggle()
		}, nil)
	}
	// ⋯ → APPLE WATCH (WatchPairRow, after Skin): the sheet, and with a watch paired, forget it.
	watch := s.watchRows()
	for _, r := range watch {
		s.moreItem(c, k, r.Icon, r.Label, false, true, r.Do, nil)
	}
	// Forget the watch comes with the read: two places, always.
	for range 2 - len(watch) {
		steadyGap(c)
	}
	s.remoteSwitchRow(c, k)
	updates := 0
	if st := s.updateStatus(); st != nil {
		rows, press := updateRows(*st)
		updates = len(rows)
		for i, r := range rows {
			found := i == 0 && len(rows) == 2
			icon, act := "arrow-up", func() { s.setUpdateCheck(!st.On) }
			if found {
				icon, act = "arrow-down", func() { s.pressUpdate(press, st) }
			}
			s.moreTall(c, k, icon, r, act)
		}
	}
	for range 2 - updates {
		steadyGap(c)
	}
	if t := sh.telemetry; t != nil {
		s.moreTall(c, k, "summary", telemetryRow(t.On, t.Locked), func() { s.setTelemetry(!t.On) })
	} else {
		steadyGap(c)
	}
	// No sealed-only row: the relay is sealed only, always (owner 2026-12-08).
	steadyGap(c)
	// The machine's launch settings: the owner's, on every door; a room's member has none.
	if _, ok := s.src.(source.LaunchSettings); ok && s.ownersRoutes() {
		s.moreItem(c, k, "terminal", "Launch settings", false, true, s.openLaunchSettings, nil)
	}
	// The person's own report, with no crash behind it (crash_sheet.go): where there is a folder to keep it.
	if s.Crashes != nil {
		s.moreItem(c, k, "summary", "Report a problem…", false, true, s.openReportProblem, nil)
	}
	s.moreItem(c, k, "expand", "Refresh", false, true, s.resync, nil)
}

// skinID is the skin the app wears ("ink" until the account's is read).
func (s *Store) skinID() string {
	if s.Skin == "" {
		return "ink"
	}
	return s.Skin
}

// openSkinSheet is the Skin row's press: the picker (skin_sheet.go).
func (s *Store) openSkinSheet() {
	s.moreOpen = false
	s.showSkinSheet()
}

func (s *Store) moreLabel(c *ui.Context, k Ink, label string) ui.Element {
	up := strings.ToUpper(label)
	lw, _ := c.MeasureText(0, ui.Span{Text: up, Font: Mono, Size: 9.5})
	s.shell.moreWidest = max(s.shell.moreWidest, lw+0.76*float32(len([]rune(up))))
	return ui.Text(c, up).Font(Mono).FontSize(9.5).LetterSpacing(0.76).TextColor(k.Ink).NoWrap().Grow(1).MinWidth(0) // the menu is as wide as the widest: a hair of rounding is no reason to cut it
}

// moreRowH is the least height of a row of ⋯'s menu: 32, and under a finger the 44 a finger
// needs (hit_slop.go). The rows stand on each other with nothing between them, so a row has
// no space to reach into: it is that high itself.
func moreRowH(c *ui.Context) float32 { return max(32, pressFloor(c)) }

// moreItem is one .cr-more-item: a 13px glyph (or lead), its words in capitals, lit when on.
func (s *Store) moreItem(c *ui.Context, k Ink, icon, label string, on, enabled bool, press func(), lead func()) {
	bg, ink := ui.Transparent, k.Ink
	if on {
		bg, ink = k.Gold, k.primaryInk() // a VI theme's on-gold; Paper's ink as it was
	}
	row := ui.Row(c).FillWidth().MinHeight(moreRowH(c)).Padding(6, 8).Gap(9).AlignItems(ui.Center).Background(bg).Label(label).Key("more-" + label)
	if enabled {
		tapFeel(row.OnClick(press), k.Ink, 0)
	} else {
		row.Disabled(true)
	}
	row.Children(func() {
		if lead != nil {
			lead()
		} else {
			k.CrGlyph(c, icon, ink, 13)
		}
		s.moreLabel(c, k, label).TextColor(ink)
	})
}

// moreTall is a .cr-more-item.tall: the words, and a note under them in the body face.
func (s *Store) moreTall(c *ui.Context, k Ink, icon string, r moreRow, press func()) {
	bg, note, ink := ui.Transparent, k.Muted, k.Ink
	if r.on {
		bg, note, ink = k.Gold, k.primaryInk(), k.primaryInk()
	}
	row := ui.Row(c).FillWidth().MinHeight(moreRowH(c)).Padding(6, 8).Gap(9).AlignItems(ui.Start).Background(bg).Label(r.label).Key("more-" + r.label)
	if r.enabled {
		tapFeel(row.OnClick(press), k.Ink, 0)
	} else {
		row.Disabled(true)
	}
	row.Children(func() {
		k.CrGlyph(c, icon, ink, 13)
		ui.Column(c).Grow(1).MinWidth(0).Gap(4).Children(func() {
			// 13 high: Chrome rounds the mono line (9.5 × 1.32 = 12.54) up to the pixel,
			// and a tall row is that much taller; the note's glyphs stay where the
			// unrounded line puts them: a pixel up, in the same room (MyGo snaps the half).
			s.moreLabel(c, k, r.label).TextColor(ink).Height(13)
			ui.Text(c, r.note).Font(Mono).FontSize(10).LineHeight(1.4).TextColor(note).Wrap().FillWidth().MaxWidth(214).Margin(-1, 0, 1, 0)
		})
	})
}

func (s *Store) setNotifications(on bool) {
	n, ok := s.src.(source.Notifications)
	if !ok {
		return
	}
	s.shell.notify = &on
	s.act(func(ctx context.Context) {
		if err := n.SetNotifications(ctx, on); err != nil {
			s.update(func() { back := !on; s.shell.notify = &back })
		}
	})
}

func (s *Store) setUpdateCheck(on bool) {
	if u, ok := s.src.(source.UpdateCheck); ok {
		// The next status comes back through update:status.
		s.act(func(ctx context.Context) { u.SetUpdateCheck(ctx, on) })
	}
	s.moreOpen = false
}

func (s *Store) pressUpdate(press string, st *UpdateStatus) {
	u, ok := s.src.(source.UpdateCheck)
	if !ok || st.Available == nil {
		return
	}
	url := st.Available.URL
	switch press {
	case "open":
		s.act(func(ctx context.Context) { u.OpenExternal(ctx, url) })
	case "restart":
		// The shell's installer holds it: its own question, then its own swap (update_install.go).
		if s.Updater != nil && s.shell.upd.auto {
			s.askRestartToUpdate()
		}
	}
	s.moreOpen = false
}

func (s *Store) setTelemetry(on bool) {
	if t, ok := s.src.(source.Telemetry); ok {
		s.act(func(ctx context.Context) {
			if st, err := t.SetTelemetry(ctx, on); err == nil {
				s.update(func() { s.shell.telemetry = st })
			}
		})
	}
	s.moreOpen = false
}

// moreButtonLabel is the ⋯ button's name: it says a found update too.
func (s *Store) moreButtonLabel() string {
	if u := s.shell.update; u != nil && u.Available != nil {
		return "More, Cookrew " + u.Available.Version + " is available"
	}
	return "More"
}

// moreUpdateDot is .cr-more-btn.update::after: a found release, on the button.
func (s *Store) moreUpdateDot(c *ui.Context, k Ink) {
	// The phone app's own update (phone_update.go) is told on its avatar the same way.
	phone := s.ConsoleAccount != nil && s.ConsoleAccount.Newer != nil && s.ConsoleAccount.Newer()
	if u := s.shell.update; phone || (u != nil && u.Available != nil) {
		ui.Box(c).Absolute().Top(3).Right(3).Size(7, 7).Radius(k.R(3.5)).Background(k.Wait)
	}
}
