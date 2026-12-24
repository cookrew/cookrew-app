package app

import (
	"time"

	"github.com/egoist/mygo/ui"
)

// View is the window: the top bar, and under it the zoom's stage at one of
// its rest stops, with the dock at its foot. Motion between the stops is not
// drawn yet: a stop is a cut (the owner, 2026-11-30: rest pages first).
func (s *Store) View(c *ui.Context) {
	s.frames.built(time.Now())
	s.openMadeCard() // a browser card made for a file, opened once the workspace has it (media_open.go)
	ww, wh := innerSize(c)
	s.viewSized(c, ww, wh)
}

// viewSized is View in a box of its own size: the window's, or a guest
// machine's place under this window's title line (p6_machine_guest.go).
func (s *Store) viewSized(c *ui.Context, ww, wh float32) {
	if agentsDockOn && (s.stop == StopDevices || s.stop == StopWorkspaces) {
		s.stop = StopAgents // the app opens on the crew; the dock is the way to the rest (agents_dock.go)
	}
	s.dv.newPass()    // the devices stop's faces, listed again as this pass draws them (devices_hands.go)
	s.ak.newPass()    // and the workspaces' and the crew's (agent_keys.go)
	s.p7RoomPass()    // a room no part drew last frame is let go
	s.p2ReplicaPass() // a card's copy no frame drew goes, and a link's card opens (p2_replica.go)
	s.p2ReplicaBoot()
	s.m17LookPass() // replies and changes looked at, snoozes' ends (m17_hitl_bar.go)
	s.railPipUpdate(c.Now())
	s.railPipWake(c) // a frame each refresh only while a picture rises or flies
	RegisterFonts()
	k := mobileInk(InkOf(s.pageSkin(), s.night(c)), ww)
	setFaceLook(k) // every face this frame wears the skin's face look (skin_poi.go · faceLook)
	k.Clear = wearClear(c, k)
	k.Solid = c.Preferences().ReduceTransparency
	wearInk(c, k) // what names no color wears the skin's ink, not the system's (skin_theme.go)
	s.keepPageSkin()
	s.p7ChromeFrame(c, k) // the window's border and system menus dark or light (Windows: p7_win_caption.go)
	if s.board == nil && s.inspector == nil && s.full == "" && s.item == "" && s.card == "" && s.wall == nil && s.creating == nil && s.directories == nil && !s.teams.open() && !s.skinSheet && !s.m13.open() && !s.firstShowing() && (s.routing == nil || !s.routing.open) && s.crashAsk == nil {
		c.OnShortcut(0, ui.KeySlash, s.openBoard)
	}
	s.noteRecent()
	// The app's own keys the window hears itself (w3_keys.go): Ctrl+Shift+W on Windows.
	s.w3Keys(c)
	// Windows has no menu bar: F10 opens the app's menu, and F11 the full
	// screen, as the menu's roles would (p7_win_caption.go). Keys around the
	// focus come first: a terminal takes F10 and F11 itself.
	if w := s.WinChrome; w != nil {
		c.OnWindowShortcut(0, ui.KeyF10, func() { w.Menu(8, HeaderH-1) })
		c.OnWindowShortcut(0, ui.KeyF11, func() {
			if w.FullScreen != nil {
				w.FullScreen()
			}
		})
	}
	// Every press in the window passes the root on its way (press_hold.go).
	ui.Box(c).Size(ww, wh).Background(k.GlassPaper()).ObserveInput(func(ev ui.InputEvent) { s.noteUserInput(ev); s.pressWatch(ev) }).Children(func() {
		if s.shell.crash != nil {
			s.crashPanel(c, k, ww, wh)
			return
		}
		s.guard(c, func() { s.window(c, k, ww, wh) })
		// The room's share sheet is the window's modal: over everything (p7_room_sheet.go).
		if s.p7RoomUI.Open {
			s.p7RoomSheetView(c, ww, wh, k)
		}
		// What went wrong last time, for the person to send or not: over everything (crash_sheet.go).
		if s.crashAsk != nil {
			s.crashSheetView(c, k, ww, wh)
		}
		// The window's own buttons, over everything the page shows (p7_win_caption.go).
		s.p7CaptionButtons(c, k, ww)
	})
	// The devices stop's keys come last: a sheet, the wall or a menu built above takes its own first (devices_hands.go).
	s.dvKeys(c)
	s.akKeys(c)
	s.phoneBack(c)
	s.pressPassDone()
}

// window is everything the error boundary holds.
func (s *Store) window(c *ui.Context, k Ink, ww, wh float32) {
	{
		defer func() {
			s.browserFullView(c, k, ww, wh)
			// The sheets below draw their own pages (Magpie's) over the stage (native_held.go).
			s.nativeHeld = false
			s.accountToasts(c, k, ww)
			s.eventToasts(c, k, ww)
			s.shellNotices(c, k, ww)
			s.accountCards(c, k, ww)
			s.p7CompanionSheet(c, k, ww, wh)
			s.p7PathSheet(c, k, ww, wh)
			if s.account.sheet != nil && (s.hints == nil || !s.hints.pairing) {
				s.accountPanel(c, k, ww, wh)
			}
			if s.moreOpen {
				s.workspaceMoreMenu(c, k, ww, wh)
			}
			if s.wall != nil {
				s.workspaceWallView(c, k, ww, wh)
				if s.wall != nil && s.wall.edit != nil {
					s.workspaceEditSheet(c, k, ww, wh)
				}
				if s.wall != nil && s.wall.remove != nil {
					s.workspaceRemoveSheet(c, k, ww, wh)
				}
			}
			if s.hints != nil && s.hints.shown != "" {
				s.hintCard(c, k, ww, wh)
			} else {
				steadyGap(c) // the card comes by itself, after a turn settles (steady.go)
			}
			if s.hints != nil && s.hints.pairing {
				s.pairSheet(c, k, ww, wh)
			}
			if s.remote != nil && s.remote.confirm && s.remote.access != nil {
				s.restartAsk(c, k, ww, wh)
			}
			// A daemon that died left a report: that is asked first (crash_sheet.go), or this
			// sheet's only way out, Quit, would leave it unanswered until the next start.
			if s.daemonDown != "" && s.crashAsk == nil {
				s.daemonSheet(c, k, ww, wh)
			}
			if s.shell.upd.confirm {
				s.updateRestartAsk(c, k, ww, wh)
			}
			if s.routing != nil && s.routing.open {
				s.routingPanel(c, k, ww, wh)
			}
			if s.directories != nil {
				s.workspaceDirectoriesView(c, k, ww, wh)
			}
			if s.creating != nil && !agentsDockOn {
				s.workspaceCreateSheet(c, k, ww, wh)
			} else if s.creating != nil && s.dockOwner().adock.room == nil {
				// Made outside the dock's ＋ ROOM (a command, a shortcut): the room's page opens for it.
				s.dockOwner().openRoom()
			}
			if s.launch != nil {
				s.launchSettingsView(c, k, ww, wh)
			}
			if s.modelGuide.sheetOpen {
				s.magpieSettingsView(c, k, ww, wh)
			}
			if s.cards.menu != nil {
				s.cardMenuView(c, k, ww, wh)
			}
			s.sayMenu(c, k, ww, wh)
			s.forwardSheet(c, k, ww, wh)
			// The roles rail's drag, undo, word and sheets (role_rail.go, role_sheet.go).
			s.roleOverlay(c, k, ww, wh)
			if s.closing != "" {
				s.confirmClose(c, k, ww, wh)
			}
			s.sandboxReadyToasts(c, k, ww, wh)
			s.sandboxRemoveSheets(c, k, ww, wh)
			s.teamSheetsView(c, k, ww, wh)
			s.m13View(c, k, ww, wh)
			if s.board != nil {
				s.boardView(c, k, ww, wh)
			}
			if s.inspector != nil {
				s.detailView(c, k, ww, wh)
			}
			if s.skinSheet {
				s.skinSheetView(c, k, ww, wh)
			}
			s.useLayers(c, k, ww, wh)
			s.securityOverlays(c, k, ww, wh)
		}()
		// Under a sheet the stage's web views stay hidden, or they take its wheel (native_held.go).
		s.nativeHeld = s.sheetOverStage()
		// Keep the main view's identity when a sibling overlay appears or closes.
		ui.Column(c.Key("window-content")).Fill().Children(func() {
			s.header(c, k, ww)
			ui.Box(c).FillWidth().Grow(1).Clip().Children(func() {
				ui.Box(c).Fill().Draw(func(p *ui.Painter, r ui.Rect) {
					if k.Clear || k.sorbet != nil {
						// The window's material is the ground: no paper, no grain, no texture over it.
						return
					}
					p.Image(Grain(int(r.W+0.5), int(r.H+0.5), p.Scale(), k.Paper, k.Grain), r, ui.FillBox)
					// The skin's texture over the paper (skin_ground.go).
					if tex := SkinGround(s.Skin, k.Dark, r.W, r.H, p.Scale(), float64(max(ww, wh)), s.groundReady); tex != nil {
						p.Image(tex, r, ui.FillBox)
					}
				})
				s.stage(c, k, float64(ww), float64(wh-s.headH()))
			})
		})
	}
}

// stage draws the stop, in the stage's own coordinates. Between stops it is
// one scene on the zoom's path (m15_tween.go): this frame's clock runs first,
// then the page the store is on is drawn where that camera puts it.
func (s *Store) stage(c *ui.Context, k Ink, w, h float64) {
	ui.Box(c).Absolute().Left(0).Top(0).Right(0).Bottom(0).Children(func() {
		reduced := c.Preferences().ReduceMotion
		moving := s.m15Move(w, h, reduced)
		// On a desk the Agents page stands round an agent in full (full_active.go).
		s.stageW = w
		if s.full == "" && s.item == "" {
			s.fullMax = false
		}
		inActive := s.inActive()
		// The rail this frame draws (todo_rail.go): the dock and the tools make room for it.
		s.railShown, s.roleRailShown = 0, 0
		s.m17.barKeeps = s.m17.barKeeps[:0]
		switch {
		case len(s.Machines) == 0 || s.localMachine() == nil || s.localMachine().Snapshot == nil:
			msg := "Reading this machine…"
			if s.Err != "" {
				msg = s.Err
			}
			ui.Text(c, msg).Font(Mono).FontSize(12).Italic().TextColor(k.Muted).Attach(ui.AnchorCenter, ui.AnchorCenter)
		case s.item != "" && !inActive:
			if dockMergedOn {
				phoneSheet(c, "phone-item", w, h, func() { s.stageItem(c, k, w, h) }) // a sheet from the foot on a phone (phone_motion.go)
			} else {
				phonePage(c, "phone-item", w, h, func() { s.stageItem(c, k, w, h) }) // pushed on a phone (phone_motion.go)
			}
			if s.item != "" {
				s.promptCorner(c, k, w, h)
				return
			}
			s.stopAgents(c, k, w, h)
		case s.full != "" && !inActive:
			phonePage(c, "phone-full", w, h, func() { s.stageFull(c, k, w, h) }) // pushed on a phone (phone_motion.go)
			if s.full != "" {
				return
			}
			s.stopAgents(c, k, w, h)
		case s.stop == StopDevices:
			s.m15Page(c, StopDevices, w, h, func() { s.stopDevices(c, k, w, h) })
		case s.stop == StopAgents || s.stop == StopArtifacts:
			// The artifacts page is gone (owner 12-15): the Shelf says what it said, and its
			// bar group is still the door. StopArtifacts stays as an item's backdrop.
			// Two panels on the Agents stop: the roles rail at the left (role_rail.go)
			// and the pinned artifacts at the right (todo_rail.go, rail_fold.go). The
			// crew keeps the whole w-rail.reserve and only its fit narrows past the
			// left rail (stop_crew.go · crewLeft) — no box wraps it, so its faces take
			// presses as before. Neither rail waits for the walk: one frame of it would
			// re-lay the crew under a press in flight.
			lw := s.agentsStageLeft(w)
			s.m15Under(c, k, w, h)
			// THE PAGE TAKES THE WHOLE VIEW; THE PINNED ARTIFACTS FLOAT ABOVE IT (owner 12-09:
			// 「重构直接做到agents view图层之上，不再占据右侧边栏」).
			s.crewLeft, s.crewTop = lw, 0
			s.m15Page(c, StopAgents, w, h, func() { s.stopAgents(c, k, w, h) })
			s.crewLeft, s.crewTop = 0, 0
			s.roles.crew = [4]float32{float32(lw), float32(s.headH()), float32(w), float32(s.headH()) + float32(h)}
			switch {
			case agentsDockOn:
				steadyGap(c)
				if s.p6.guest == nil {
					s.agentsDockView(c, k, w, h)
				} else {
					steadyGap(c) // over the entered machine instead, after it (below)
				}
			case lw > 0:
				s.roleRail(c, k, lw, h)
			default:
				steadyGap(c)
			}
			if s.chatPageOn() {
				// Over the chat page it ends where the page does, above the composer (owner 12-10:
				// the pinned artifacts were gone from the preview); the feed leaves it its width.
				railFoot := float64(chatFoot(w))
				if s.needStripShown() {
					railFoot += needStripH + 8 // the line of cards that need the person runs under it, as wide as the box
				}
				s.railDesignOverlay(c, k, w, h-railFoot)
				s.chatTourView(c, k, w, h)
			} else {
				s.railDesignOverlay(c, k, w, h)
			}
			s.railShown = 0
			s.roleRailShown = lw
		default:
			s.m15Under(c, k, w, h)
			s.m15Page(c, StopWorkspaces, w, h, func() { s.stopWorkspaces(c, k, w, h) })
		}
		// The next frame of the walk (one at a time: a frame asks for the next).
		// The faces' own clock is the store's (m15FaceClock), never the draw's:
		// a frame that asked for the next one would keep a still screen redrawing.
		// Always there, so that nothing after it moves as the walk ends (m15Page).
		ui.Box(c.Key("m15-next")).Absolute().Size(1, 1).PassThrough().Draw(func(*ui.Painter, ui.Rect) {
			if moving {
				c.Invalidate()
			}
		})
		s.viewTools(c, k)
		if s.firstShowing() {
			if !s.first.away {
				s.firstRunView(c, k, float32(w), float32(h))
				return
			}
			// first-run.css · .fr-back: centred under the bar.
			tw, _ := c.MeasureText(0, ui.Span{Text: "Back to getting started", Font: Mono, Size: 12})
			tapFeel(ui.Box(c).Absolute().Left(float32(w)/2-tw/2-16).Top(7).Height(32).Padding(0, 16).Radius(k.R(999)).Background(k.Card).
				Shadow(0, 4, 12, 0, k.shadow(k.ShadowSm)).AlignItems(ui.Center).ZIndex(50).Label("Back to getting started").
				OnClick(func() { s.first.away = false }), k.Ink, k.R(999)).Children(func() {
				ui.Text(c, "Back to getting started").Font(Mono).FontSize(12).TextColor(k.Ink).NoWrap()
			})
		}
		if s.Err != "" && len(s.Machines) > 0 {
			ui.Text(c, s.Err).Font(Mono).FontSize(11).TextColor(k.Wait).Absolute().Left(16).Bottom(72)
		} else {
			steadyGap(c)
		}
		s.m17TrustRowView(c, k, w)
		// Between the rails: the roles rail at the left took the box's left end (12-07).
		s.dock(c, k, float32(w-s.railShown-s.roleRailShown), float32(h))
		s.m17BarCardView(c, k, w, h)
		// The operating pictures that finished, flying to the bar's artifacts (rail_pip.go).
		s.railPipFlights(c, k)
		s.m17RemoteCardView(c, k, w, h)
		s.dvCardView(c, k, w, h)
		s.accountNudgeView(c, k, float32(w))
		s.p6GuestView(c, k, w, h)
		if agentsDockOn && s.p6.guest != nil {
			// Inside another machine the window's dock stands over it: every machine, and the way back.
			s.agentsDockView(c, k, w, h)
		} else {
			steadyGap(c)
		}
		// Read while the devices stop shows, or the Room panel is open (its Shared with you, dock_shared.go).
		s.p7RoomsShow((s.stop == StopDevices || s.adock.open) && !s.p6.guestIn)
		s.p6RoomShelf(c, k, w)
		s.p6MemberRoomView(c, k, w, h)
	})
}

func (s *Store) agentsStageLeft(w float64) float64 {
	if agentsDockOn {
		return s.dockReserve(w)
	}
	return s.roleRailW(w)
}

// viewTools is the stop's own toolbar at the top right (ViewTools.tsx): the
// crew's columns at the agents, the tiles' text size at the workspaces, and
// the remote desktop button where this surface can share its screen. Nothing
// at all when it would hold nothing.
func (s *Store) viewTools(c *ui.Context, k Ink) {
	desk := s.canShareScreen()
	seg := func(labels []string, on int, pick func(int)) {
		for i, l := range labels {
			bg, fg := ui.Transparent, k.Ink
			if i == on {
				bg, fg = k.Ink, k.Paper
				if k.machineBar() {
					bg, fg, _ = k.litBlock()
				}
			}
			tapFeel(ui.Box(c).Size(30, 28).Radius(k.R(6)).Background(bg).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
				if l == "grid" {
					k.Glyph(c, "grid", fg, 12)
					return
				}
				size := float32(11)
				if l == "A" {
					size = []float32{11, 13.5, 16}[i]
				}
				ui.Text(c, l).Font(Mono).FontSize(size).FontWeight(600).TextColor(fg)
			}).Key("tool-"+l+string(rune('0'+i))).OnClick(func() { pick(i) }), k.Ink, k.R(6))
		}
		if desk {
			ui.Box(c).Size(1, 18).Background(k.Hair2).MarginX(4)
		}
	}
	// NOTHING AT THE AGENTS STOP (owner 12-17, S24: 「⊞ 2 3 4 5 ⤢ 这个可以去掉了吧」): the crew grid
	// those columns laid out is gone (the chat page is the only Agents page), so the picker set
	// nothing; remote desktop is in the box's ＋ (chat_side_new.go · makerArtifactRows).
	// Nor over an agent or an artifact in full: the bar's top right is the card's own head,
	// its × under the tool (an artifact opened from the Shelf is the Artifacts stop).
	if (desk || s.stop == StopWorkspaces) && s.stop != StopAgents && s.item == "" && s.full == "" {
		s.viewToolsBar(c, k, seg)
	} else {
		steadyGap(c)
	}
	if s.stop == StopDevices {
		s.deviceTiles(c, k)
	}
	if s.stop == StopWorkspaces {
		door := func() ui.Element {
			// zoom.css · .zv-new-workspace: 32 high, 4 12 round, 6 between, the hairline
			// inside and the 0 6 18 shadow; 12 px mono; the mark is a full-width ＋.
			return tapFeel(ui.Row(c).Height(32).Padding(0, 12).Gap(6).AlignItems(ui.Center).Radius(k.R(999)).
				Background(k.Card).InsetShadow(0, 0, 0, 1, k.Hair2).Shadow(0, 6, 18, 0, k.shadow(k.Shadow)).Children(func() {
				ui.Text(c, "＋").Font(Mono).FontSize(12).TextColor(k.Ink).Padding(0, 0, 1, 0)
				ui.Text(c, "New workspace").Font(Mono).FontSize(12).TextColor(k.Ink).Padding(0, 0, 1, 0)
			}).Label("New workspace").OnClick(s.startWorkspaceCreate), k.Ink, k.R(999))
		}
		// On a phone the top corner is the device's own title: the door sits above the
		// bar, 92 up, centred (zoom.css · .zv-new-workspace @media max-width 700px).
		if ww, _ := c.Size(); ww <= p6NarrowW {
			ui.Row(c).Absolute().Left(0).Right(0).Bottom(92).Justify(ui.Center).Children(func() { door() })
		} else {
			door().Absolute().Left(12).Top(12)
		}
	}
}

func (s *Store) viewToolsBar(c *ui.Context, k Ink, seg func(labels []string, on int, pick func(int))) {
	// A phone stands it 16 from the right.
	ww, _ := c.Size()
	narrow := p6Narrow(float64(ww))
	right := float32(12) + float32(s.railShown)
	if narrow {
		right = 16
	}
	ui.Row(c).Absolute().Right(right).Top(12).Height(36).Padding(4).Gap(2).AlignItems(ui.Center).Radius(k.R(10)).
		Background(k.Card).InsetShadow(0, 0, 0, 1, k.Hair2).Shadow(0, 4, 12, 0, k.shadow(k.ShadowSm)).Children(func() {
		switch s.stop {
		case StopWorkspaces:
			// The tile's type is a desk's pick only (ZoomView.tsx · tileSizeAt: !narrow).
			if !narrow {
				seg([]string{"A", "A", "A"}, 0, func(int) {})
			}
		}
		s.remoteDeskButton(c, k)
	})
}

// innerSize is the window less what covers it (a phone's status bar, gesture bar, cutout and
// keyboard). The root keeps its content inside those as padding, but Size is the whole
// window: a page laid out at Size ran under the gesture bar by both bars' height (owner
// 12-09, S24: the dock half hidden on every page). On a desk there is nothing to take off.
func innerSize(c *ui.Context) (w, h float32) {
	w, h = c.Size()
	top, right, bottom, left := c.SafeArea()
	return max(0, w-left-right), max(0, h-top-bottom)
}

// phoneBack is a phone's system Back (owner 12-09, S24: Back left the app from an agent's full
// view): it steps out a level, as the header's ‹ and the dock's way back do: an artifact or an
// agent in full first, then the card that is up, then the stop above. At the Devices stop with
// nothing open it is not taken, and the system has it. Registered last, so a sheet, a menu or a
// field that takes Escape or Back has it first.
func (s *Store) phoneBack(c *ui.Context) {
	if !phoneOS {
		return
	}
	var back func()
	switch {
	case s.rail.sheet != "":
		back = func() { s.rail.sheet = "" }
	case s.adock.open:
		back = func() { s.adock.open, s.adock.hot = false, false }
	case s.item != "" && s.artDesk.open[s.item]:
		back = func() { s.artDesk.open[s.item] = false }
	case s.item != "":
		back = func() { s.openItem("") }
	case s.full != "":
		back = func() { s.openFull("") }
	case s.card != "":
		back = func() { s.card = "" }
	case s.stop != StopDevices:
		back = s.zoomOut
	}
	if back != nil && c.Shortcut(0, ui.KeyBack) {
		back()
	}
}
