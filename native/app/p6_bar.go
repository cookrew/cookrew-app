package app

import (
	"math"
	"strings"

	"github.com/egoist/mygo/ui"
)

// The bar's groups (zoom/BarGroups.tsx, bar-groups.css): ARTIFACTS and AGENTS
// in one outline, each its stop, lit in ink when current. What a group holds
// is what needs you (bar-inbox.ts): waiting first, then replies and news,
// newest first within, this machine's and the others' in one order
// (remote-hitl.ts · oneOrder); five on a desk and a "+N" coin that turns the
// page, three on a phone.

// p6State is the groups' own: the page each stack is turned to (BarGroups.tsx · usePage).
type p6State struct {
	// guest is the machine this window is inside (p6_machine_guest.go); visits counts the entries.
	guest *p6Guest
	// The open member view’s drafts and cards. Room rows and sheets are held by P7.
	member p6Member
	// roomApp is the member's open room drawn as the owner's app draws it (p6_room_app.go).
	roomApp *p6RoomApp
	// guestIn: this Store is a guest machine app inside another window (no title line of its own).
	guestIn bool
	// left is why the last machine was left, when it was not by a step out (machine-guest-words.ts).
	left   string
	visits int
	// headerH is the bar's height as this frame drew it (p6_header_phone.go: 51 on a phone with something in full).
	headerH             float32
	agentPage, itemPage int
	// headerPins: the phone's bar holds the Pinned button (p6_header_pins.go), so the
	// pinned panel draws no tab of its own over the page.
	headerPins bool
	// narrow is the bar as a phone's (p6_bar_narrow.go), as the last frame drew it.
	narrow bool
	// pinDevices is the devices stop drawn as a phone's: its words held on screen (stop_devices.go).
	pinDevices bool
	// consoleCaption: the console's canvas draws the captions (p8_canvas.go): MyGo sets its
	// serif name and mono words lower than Chrome there, by 2 and 2 again (TestP2RelayGaugeLine).
	consoleCaption bool
	// phoneCaption: the console's Devices canvas on a phone keeps captions readable (machineCaption).
	phoneCaption bool
	// captionW is the room a phone's caption has to the screen's right edge (12 in); 0 for none.
	captionW float32
	// faceAt, when set, is the instant the moving faces are drawn at (a test's
	// fixed frame); else the clock's.
	faceAt func() float64
	// scale is the device's pixels per DIP, as the last frame drew (0 before one has).
	scale float32
	// stackX and itemsX are where the agents' and the artifacts' stacks were laid out, and navX
	// the bar's pill (rowX, rowW its row), as the last frame drew them (p6NavShift).
	stackX, itemsX, navX, rowX, rowW float32
	// pending is the merged dock's open list ("", "artifacts", "agents"), and itemsIcon and
	// agentsIcon its two icons as the last frame drew them (dock_merged.go).
	pending string
	// pendingNew is the list that shows its makers (+ NEW at its head, dock_merged.go): "" none.
	pendingNew            string
	itemsIcon, agentsIcon rect
	// bake is the fraction the faces being drawn are rasterized at (p8_face_bake.go).
	bake float32
	// tiles is each workspace tile's own state: its deck's place, its fan, its press (p6_tile_fan.go).
	tiles map[string]*p6Tile
}

// p6Unsnap is how far MyGo's whole-pixel paint moved something laid out at x:
// Chrome paints the groups where they fall (their faces ride a layer of their
// own, zv-gf-in), so the stack is drawn back by as much.
func (s *Store) p6Unsnap(x float32) float32 {
	sc := s.p6.scale
	if sc <= 0 {
		return 0
	}
	return (x*sc - float32(math.Round(float64(x*sc)))) / sc
}

// p6NavShift moves what MyGo laid out at x to where Chrome paints it. The renderer's bar is
// nav.zv-controls at left 50% and translateX(−50%), so most widths leave it a fraction of a
// pixel off the grid; Blink snaps the boxes it holds to whole pixels in the nav's own space
// and paints them at the nav's fraction (a face at 728.41 in a nav at 345.5 paints at 725.5 +
// 3 = 728.5; in a nav at 321.19, a face at 716.81 paints at 717.19). MyGo snaps to the window's
// pixels instead: round(x). The faces' svgs, coins and rings are drawn back by the difference.
func (s *Store) p6NavShift(x float32) float32 {
	sc, nav := s.p6.scale, s.p6.navX
	if s.p6.narrow {
		// A phone's bar is no centred nav (zoom.css · @media 700px: left and right 8): the
		// faces where they fall, as P6 measured them there.
		return s.p6Unsnap(x)
	}
	if sc <= 0 || nav == 0 {
		return 0
	}
	round := func(v float32) float32 { return float32(math.Round(float64(v))) }
	return (nav*sc + round((x-nav)*sc) - round(x*sc)) / sc
}

// p6Border is a CSS border width as Chrome draws it: one of a pixel or more
// is floored to whole device pixels, so a 1.5 hairline is 1 on a ×1 screen
// and 1.5 on a ×2 one (the faces' coins, bar-groups.css · .zv-gf).
func (s *Store) p6Border(w float32) float32 {
	if s.p6.scale <= 0 || w < 1 {
		return w
	}
	return float32(math.Floor(float64(w*s.p6.scale))) / s.p6.scale
}

// p6FaceNow is the instant a moving face (a working ensō, a waiting blink) is drawn at.
func (s *Store) p6FaceNow() float64 {
	if s.p6.faceAt != nil {
		return s.p6.faceAt()
	}
	return nowMs()
}

// p6Face is one face of the agents' stack: an agent of this machine's (here
// or in another workspace) or of another machine's.
type p6Face struct {
	a      FleetAgent
	where  string // its workspace's name, when not the open one's
	icon   *string
	isAway bool
	remote *m17RemoteAgent
	rank   int
	at     float64
}

func (f p6Face) m17Rank() int   { return f.rank }
func (f p6Face) m17At() float64 { return f.at }

// p6AgentFaces is the agents group's inbox in its one order (bar-inbox.ts ·
// agentInbox, bar-reach.ts · inboxRows, remote-hitl.ts · oneOrder): the open
// workspace's crew, then every other workspace's, then the other machines'.
func (s *Store) p6AgentFaces() []p6Face {
	var faces []p6Face
	front := s.frontWorkspace()
	book, now := s.m17art().hitl, nowMs()
	for pass := 0; pass < 2; pass++ {
		for _, ws := range s.localWorkspaces() {
			here := front != nil && ws.ID == front.ID
			if (pass == 0) != here || ws.Served {
				continue
			}
			for _, a := range ws.Agents {
				if !s.p6FaceWants(a) {
					continue
				}
				// Its wait dismissed, or its face put off, with nothing new since (hitl-book.ts · agentHeld).
				if hitlAgentHeld(book, a.ID, map[bool]string{true: "waiting", false: "reply"}[a.Phase == "waiting"], a.PhaseSince, now) {
					continue
				}
				f := p6Face{a: a, isAway: !here, rank: 1}
				if a.Phase == "waiting" {
					f.rank = 0
				}
				if !here {
					f.where, f.icon = ws.Name, ws.Icon
				}
				if act, ok := s.Activity[a.ID]; ok {
					f.at = p2SortKeyOf(act)
				}
				faces = append(faces, f)
			}
		}
	}
	for _, e := range s.m17RemoteAgents() {
		e := e
		faces = append(faces, p6Face{remote: &e, rank: e.m17Rank(), at: e.At})
	}
	return m17OneOrder(faces)
}

// p6FaceWants is whether an agent of this machine wants the owner: it waits on a question, or
// its reply is not read. With the chat page on, "not read" is the feed's own word (chatUnread):
// a reply read there (Got it, or a Reply sent) leaves the capsule's list too, and an unread one
// stays whatever its phase now says (owner 12-18: Reply 后 agent 从 Active 走了，胶囊里还是 replied，
// 两边的 NEED YOU 对不上).
func (s *Store) p6FaceWants(a FleetAgent) bool {
	if a.Phase == "waiting" {
		return true
	}
	if s.agentsChatEnabled() {
		return s.chatUnread(a)
	}
	return a.Phase == "replied"
}

// p6Word is a stop's word as the bar sets it (zoom.css · .zv-stops button):
// 10 px mono, 0.08 em apart, capitals.
func p6Word(c *ui.Context, label string) float32 {
	w, _ := c.MeasureText(0, ui.Span{Text: Caps(label), Font: Mono, Size: 10})
	return w + float32(len([]rune(label)))*0.8
}

// p6Coin is the "+N" that turns a stack's page, "–" on the last (BarGroups.tsx · usePage).
func p6Coin(total, size, page int) (start, end int, more, label string) {
	start, end, rest, last := stripPage(total, size, page)
	if total <= size {
		return 0, total, "", ""
	}
	if last {
		return start, end, "–", "Back to the first"
	}
	return start, end, "+" + itoa(rest), itoa(rest) + " more"
}

// p6Bar lays out the stops and the groups in the zoom control (zoom.css ·
// .zv-zoom-control, .zv-stops; bar-groups.css): each stop as wide as its word,
// the control at least 380, what is left over shared 1 : 1 : 2 between
// DEVICES, WORKSPACES and the groups, the groups' half split between the two.
func (s *Store) p6Bar(c *ui.Context, k Ink) {
	s.m17.ensure()
	faces := s.m17HeldFaces(s.p6AgentFaces()) // the open card's face held
	items := s.m17HeldItems(s.m17ArtifactInbox())
	ritems := s.p7HeldRemoteItems(s.m17RemoteItems()) // the open card's face held
	nItems := len(items) + len(ritems)
	aStart, aEnd, aMore, aMoreLabel := p6Coin(len(faces), m17GroupSize, s.p6.agentPage)
	iStart, iEnd, iMore, iMoreLabel := p6Coin(nItems, m17GroupSize, s.p6.itemPage)
	shownFaces := faces[aStart:aEnd]

	coinW := func(more string) float32 {
		if more == "" {
			return 0
		}
		w, _ := c.MeasureText(0, ui.Span{Text: more, Font: Mono, Size: 10, Weight: 600})
		// border-box: 5 a side and its 1.5 edge, drawn 1 at ×1 (Chrome lays it out so too); 3 after it.
		return max(24, w+10+2) + 3
	}
	stack := func(n int, w, step float32) float32 {
		if n == 0 {
			return 0
		}
		return w + float32(n-1)*step + 4
	}
	group := func(label string, n int, w, step float32, more string) float32 {
		if n == 0 {
			return p6Word(c, label) + 8
		}
		return p6Word(c, label) + 16 + stack(n, w, step) + coinW(more)
	}
	devW, wsW := p6Word(c, "devices")+8, p6Word(c, "workspaces")+8
	if agentsDockOn {
		devW, wsW = -2, -2 // no stops: the dock at the left is the way to them (agents_dock.go)
	}
	itemsW := group("artifacts", iEnd-iStart, 36, 12, iMore)
	agentsW := group("agents", len(shownFaces), 24, 14, aMore)
	content := devW + 2 + wsW + 2 + 6 + itemsW + 2 + agentsW
	if extra := 380 - content; extra > 0 && agentsDockOn {
		itemsW += extra / 2
		agentsW += extra / 2
	} else if extra > 0 {
		devW += extra / 4
		wsW += extra / 4
		itemsW += extra / 4
		agentsW += extra / 4
	}

	stop := func(label string, stop Stop, w float32) {
		bg, fg := k.stopColors(s.stop == stop)
		tapFeel(ui.Box(c).Width(w).Height(28).AlignItems(ui.Center).Justify(ui.Center).Background(bg).Radius(k.R(999)).Children(func() {
			// MyGo sets JetBrains Mono a pixel below Chrome: 2 under it lifts it back.
			ui.Text(c, Caps(label)).Font(Mono).FontSize(10).LetterSpacing(0.8).TextColor(fg).NoWrap().Padding(0, 0, 2, 0)
		}).Key("stop-"+label).Label(label).OnClick(func() { s.goStop(stop) }), k.Ink, k.R(999))
	}
	ui.Row(c).Gap(2).AlignItems(ui.Center).Children(func() {
		if !agentsDockOn {
			stop("devices", StopDevices, devW)
			stop("workspaces", StopWorkspaces, wsW)
		}
		// The two groups, in one outline 1 px off them (outline-offset: 1px), under the faces: a coin
		// at a face's foot (and its 1.5 of paper) covers it there (ZIndex -1; it was drawn over them).
		ui.Row(c).Margin(0, 0, 0, 6).Height(28).Gap(2).AlignItems(ui.Center).Children(func() {
			ui.Box(c).Absolute().Left(-2).Top(-2).Right(-2).Bottom(-2).Radius(k.R(999)).Border(1, k.Hair2).HitTest(p6NoHit).ZIndex(-1)
			s.p6Group(c, k, "artifacts", StopArtifacts, itemsW, iEnd-iStart, iMore, iMoreLabel, func() { s.p6.itemPage++ }, func() {
				s.m17ArtifactFaces(c, k, items, ritems, iStart, iEnd)
			})
			s.p6Group(c, k, "agents", StopAgents, agentsW, len(shownFaces), aMore, aMoreLabel, func() { s.p6.agentPage++ }, func() {
				s.attentionStack(c, k, shownFaces)
			})
		})
	})
}

// p6Group is one group: its word (the stop), its stack and its coin, lit in
// ink at its stop. With nothing in it, the word stands in the middle of it.
func (s *Store) p6Group(c *ui.Context, k Ink, label string, stop Stop, w float32, n int, more, moreLabel string, turn func(), faces func()) {
	lit := s.stop == stop
	bg, fg := k.stopColors(lit)
	pill := ui.Row(c).Width(w).Height(28).AlignItems(ui.Center).Radius(k.R(999)).Background(bg)
	tapFeel(pill.Children(func() {
		// The word and the faces' box are the pill's: a finger on them is on it (touch_aim_test.go).
		word := ui.Text(c, Caps(label)).Font(Mono).FontSize(10).LetterSpacing(0.8).TextColor(fg).NoWrap().IgnoreInput(true)
		if n == 0 {
			word.Grow(1).TextAlign(ui.Center).Padding(0, 0, 2, 0)
			return
		}
		word.Padding(0, 6, 2, 10)
		ui.Box(c).PaddingEnd(4).HitTest(p6NoHit).Children(faces)
		if more != "" {
			tapFeel(ui.Text(c, more).Font(Mono).FontSize(10).FontWeight(600).TextColor(k.Ink).NoWrap().
				Height(24).MinWidth(24).Padding(0, 5).Margin(0, 3, 0, 0).TextAlign(ui.Center).LineHeight(2.1).
				Radius(k.R(999)).Background(k.Paper2).Border(1.5, k.Hair2).ZIndex(45).
				Key("group-more-"+label).Label(moreLabel).Tooltip(moreLabel).OnClick(turn), k.Ink, k.R(999))
		}
	}).Key("group-"+label).Label(label).OnClick(func() {
		if stop == StopArtifacts {
			s.showShelf() // no artifacts page: its own door opens the Shelf (store.go)
			return
		}
		s.goStop(stop)
	}), k.Ink, k.R(999))
	// A file dropped on the artifacts is kept as one (file_face.go).
	if stop == StopArtifacts {
		if files := pill.DroppedFiles(); files != nil {
			s.keepDropped(files)
		}
	}
}

// p6Badge is another workspace's mark on a face (bar-reach.ts · badgeOf;
// bar-groups.css · .zv-gf-ws): its icon, else its name's first letter, on ink
// at the face's foot left.
// back is the face's nav shift taken off its letter again (p6NavShift): Chrome rounds a glyph to
// the device's pixels where it paints the coin itself at the nav's fraction.
func p6Badge(c *ui.Context, k Ink, icon *string, name string, back float32) {
	mark := ""
	if icon != nil {
		mark = jsTrim(*icon)
	}
	if mark == "" {
		mark = "?"
		if r := []rune(strings.TrimSpace(name)); len(r) > 0 {
			mark = strings.ToUpper(string(r[0]))
		}
	}
	if p6ColorGlyphs(mark) {
		back = 0 // a colour emoji is drawn where it falls, as the coin is
	}
	badge := ui.Box(c).Absolute().Left(-4).Bottom(-4).Height(12).MinWidth(12).Padding(0, 2).Radius(k.R(4)).Background(k.BadgeFill)
	if k.machineBar() {
		badge = badge.Border(1, k.Rule)
	}
	badge.Shadow(0, 0, 0, 1.5, k.shadow(k.Paper)).AlignItems(ui.Center).Justify(ui.Center).IgnoreInput(true).Children(func() {
		ui.Text(c, mark).Font(p7UIMono).FontSize(8).FontWeight(700).TextColor(k.OnBadge).NoWrap().LineHeight(1).Margin(-3, 0, 0, 0).Translate(back, 0)
	})
}

// p6ColorGlyphs says a mark is drawn from a colour emoji font: Chrome paints those bitmaps where
// they fall, where it rounds a text glyph to the device's pixels.
func p6ColorGlyphs(mark string) bool {
	for _, r := range mark {
		if r >= 0x2190 {
			return true
		}
	}
	return false
}

// p6NoHit lets presses through a drawing laid over the bar (an outline, a face's frame).
func p6NoHit(_, _ float32, _ ui.Rect) bool { return false }
