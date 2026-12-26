package app

import (
	"fmt"
	"strings"
	"time"

	"github.com/egoist/mygo/ui"
)

// agentsDockOn: the machines and their workspaces are a dock at the left of
// the Agents view, and the devices and workspaces stops are gone (owner 12-09:
// 「把表格视图直接做进agents view的左侧边类似于mac dock，鼠标悬浮选择，可选隐藏，
// roles换个位置」, then 「把devices和workspaces两个view都去掉」). At rest the dock is
// one square a workspace; the pointer on it opens it into the table, and a
// press on a row chooses that workspace.
var agentsDockOn = true

const (
	dockSlim  = 64.0  // at rest: one square a workspace
	dockWide  = 400.0 // opened: the table
	dockInset = 10.0  // from the stage's edge
	dockHead  = 30.0  // a machine's line
	dockHead2 = 50.0  // a machine's line with what it says under it
	dockRow   = 50.0  // a workspace's line
	dockFoot  = 44.0  // new workspace, hide
	dockIcon  = 40.0  // a workspace's square
	// dockLinger is how long the opened table stays after the pointer leaves it (a Mac dock's
	// hide delay): a hover the window loses for a frame or two no longer folds it and opens it
	// again, which drew as a flicker (owner 12-09).
	dockLinger = 300 * time.Millisecond
)

// agentsDock is the dock's state between frames.
type agentsDock struct {
	hidden bool // put away: an edge at the left brings it back while the pointer is on it
	open   bool // opened by a press (a phone, the edge, the header's machine): a press outside closes it
	hot    bool // the pointer was on it last frame (or left it under dockLinger ago)
	// hotAt is when the pointer was last seen on it: the table folds only dockLinger after.
	hotAt time.Time
	// room is the ＋ ROOM page the dock has turned to (dock_room.go), nil for the machines.
	room *dockRoom
}

// dockOwner is the store whose dock this window shows: a machine entered in
// this window (p6_machine_guest.go) has none of its own; the window's dock
// stands over it, every machine in it, so the way back is always there.
func (s *Store) dockOwner() *Store {
	if s.dockHost != nil {
		return s.dockHost
	}
	return s
}

// dockReserve is the stage the dock keeps at the left of the crew: its slim
// width when it stands there, none when it is put away or on a phone.
func (s *Store) dockReserve(w float64) float64 {
	if !agentsDockOn || s.dockOwner().adock.hidden || p6Narrow(w) {
		return 0
	}
	return dockSlim + dockInset
}

// dockToggle is the bar's ‹ on the Agents view: the dock opened, or closed.
func (s *Store) dockToggle() {
	d := &s.dockOwner().adock
	d.open, d.hot = !d.open, false
}

// dockOpen opens the window's dock (the ways the devices and workspaces stops had).
func (s *Store) dockOpen() { s.dockOwner().adock.open = true }

// dockZ is how high the dock stands: over an entered machine (.mg-stage, z 46) when there is one.
func (s *Store) dockZ() int {
	if s.p6.guest != nil {
		return 50
	}
	return 30
}

// dockRows is how tall the dock's content is, for its place at the middle.
func (s *Store) dockRows(wide bool) float64 {
	h := 2*6 + dockFoot
	if s.dockWantsSandbox() {
		h += dockHead
	}
	if p, _ := s.sandboxes(); p != nil {
		_, pending, _ := s.deviceExtras()
		h += float64(len(pending)) * dockRow
		if dockSandboxLine(p) != "" {
			h += dockHead + 12
		}
	}
	for _, m := range s.dockMachines() {
		h += s.dockMachineTall(m, wide)
		if m.Snapshot != nil && m.Says() == "" {
			h += float64(len(m.Snapshot.Workspaces)) * dockRow
		}
	}
	if n := len(s.dockShared()); n > 0 {
		h += dockHead + float64(n)*dockRow
	}
	if s.LeaveRoom != nil {
		h += dockHead
	}
	return h
}

// agentsDockView draws the dock over the Agents view's left edge. An entered
// machine's store draws none: the window's dock stands over it (view.go).
func (s *Store) agentsDockView(c *ui.Context, k Ink, w, h float64) {
	if s.dockHost != nil {
		steadyGap(c)
		steadyGap(c)
		steadyGap(c)
		return
	}
	d := &s.adock
	z := s.dockZ()
	s.roomSettled()
	if p, _ := s.sandboxes(); p != nil {
		s.watchSandboxes() // the orders on their way, read while the dock stands (the devices stop did)
	}
	tucked := d.hidden || p6Narrow(w)
	// Put away, its edge stays under it while it is out, so the pointer that brought it
	// out keeps it out until it leaves both (the dock is new that frame: it has no hover yet).
	edgeHot := false
	if tucked {
		edgeHot = s.dockEdge(c, k, h, z, p6Narrow(w))
	} else {
		steadyGap(c)
	}
	if tucked && !d.open && !d.hot && !edgeHot && d.room == nil {
		steadyGap(c)
		steadyGap(c)
		return
	}
	wide := d.open || d.hot || edgeHot || d.room != nil
	W := dockSlim
	if wide {
		W = min(dockWide, w-2*dockInset)
	}
	if d.open && !s.pairCodeStands() {
		// A press beside the opened dock closes it, and only that. Not while a pair code is
		// shown: the page it is typed into is beside the dock, and closing withdraws the code.
		ui.Box(c.Key("dock-scrim")).Absolute().Left(0).Top(0).Size(float32(w), float32(h)).ZIndex(z - 1).
			Label("Close the dock").OnClick(s.dockDismiss)
	} else {
		steadyGap(c)
	}
	// It ends above the composer: under it, its last rows could not be reached (owner 12-20, phone).
	floor := h - max(dockInset, float64(chatFoot(w)))
	H := min(s.dockRows(wide), floor-dockInset)
	if d.room != nil {
		// Its head, a row a place (one of them open with its fields), and a little room after.
		places := 1
		if s.teams.device != nil {
			places += len(s.deviceFormOf().sources)
		}
		H = min(70+86*float64(places)+200, floor-dockInset)
	}
	top := max(dockInset, min((h-H)/2, floor-H))
	if p6Narrow(w) {
		// A phone's dock hangs from the bar whose title opened it (owner 12-18).
		top = 6
		H = min(H, floor-top)
	}
	H = max(H, 0)
	panel := ui.Box(c.Key("agents-dock")).Absolute().Left(dockInset).Top(float32(top)).Size(float32(W), float32(H)).
		Background(k.GlassCard()).Radius(k.R(16)).InsetShadow(0, 0, 0, 1, k.Hair2).Shadow(0, 8, 28, 0, k.shadow(k.Shadow)).
		ZIndex(z).Clip().Label("Machines and workspaces")
	panel.Children(func() {
		ui.Column(c).Fill().Children(func() {
			if d.room != nil {
				ui.Scroll(c).FillWidth().Grow(1).Key("dock-room").Children(func() { s.dockRoomBody(c, k, float32(W)-24) })
				steadyGap(c)
				return
			}
			ui.Scroll(c).FillWidth().Grow(1).Key("dock-scroll").Children(func() {
				ui.Column(c).FillWidth().Padding(6, 0).Children(func() { s.dockTable(c, k, wide) })
			})
			s.dockFootRow(c, k, wide)
		})
	})
	s.dockHover(c, panel.Hovered() || edgeHot)
}

// dockHover keeps the dock's hot: at once when the pointer is on it, and for
// dockLinger after it leaves; a change asks for the frame that draws it.
func (s *Store) dockHover(c *ui.Context, on bool) {
	d := &s.adock
	now := c.Now()
	hot := on
	if on {
		d.hotAt = now
	} else if d.hot && now.Sub(d.hotAt) < dockLinger {
		hot = true
		c.After(dockLinger - now.Sub(d.hotAt))
	}
	if hot != d.hot {
		d.hot = hot
		c.Invalidate() // what the pointer changed is drawn now, not at the next event
	}
}

// dockEdge is the put-away dock: a handle at the left edge; the pointer on it
// brings the dock out, a press (a phone's tap) opens it. It says whether the pointer is on it.
func (s *Store) dockEdge(c *ui.Context, k Ink, h float64, z int, phone bool) bool {
	d := &s.adock
	if phone {
		// A PHONE HAS NO HANDLE AT ITS EDGE (owner 12-17, S24: 「这三块…改UX友好」). The whole edge
		// caught scrolls and the system's back swipe (12-10); its 18×64 tab then sat over the
		// feed's avatars with nothing saying what it was. The bar's 🖥 and workspace steps open
		// the dock (goStop → dockOpen), which is where a phone looks for its places.
		steadyGap(c)
		return false
	}
	edge := ui.Box(c.Key("dock-edge")).Absolute().Left(0).Top(0).Size(14, float32(h)).ZIndex(z + 1).
		Label("Show the dock").Cursor(ui.CursorPointer).OnClick(func() { d.open = true })
	// On the press itself: by the release the dock it brought out may stand where the edge was.
	edge.ObserveInput(func(ev ui.InputEvent) {
		if ev.Kind == ui.InputPointerDown {
			d.open = true
			c.Invalidate()
		}
	})
	edge.Children(func() {
		ui.Box(c).Absolute().Left(4).Top(float32(h/2-24)).Size(4, 48).Radius(k.R(2)).Background(k.Rule)
	})
	hot := edge.Hovered()
	if hot && !d.hot {
		c.Invalidate()
	}
	return hot
}

// dockTable is every machine: its line, then its workspaces' rows; what cannot be read folds to its line.
// The sandboxes come first, recommended (dock_recommend.go), then the own devices.
func (s *Store) dockTable(c *ui.Context, k Ink, wide bool) {
	s.dockBackRow(c, k, wide)
	if s.dockWantsSandbox() {
		s.dockRecommendRow(c, k, wide)
	}
	sandboxes, devices := dockSandboxesFirst(s.dockMachines())
	focus := s.dockSandboxFocus()
	for _, m := range sandboxes {
		s.dockMachineRows(c, k, m, wide, focus)
	}
	s.dockOrders(c, k, wide, focus)
	for _, m := range devices {
		s.dockMachineRows(c, k, m, wide, focus)
	}
	s.dockSharedRows(c, k, wide) // rooms others shared with this account (dock_shared.go)
}

// dockMachineRows is a machine's line, then its workspaces' rows when it can be read.
func (s *Store) dockMachineRows(c *ui.Context, k Ink, m *Machine, wide bool, focus dockFocus) {
	read := m.Snapshot != nil && m.Says() == ""
	s.dockMachine(c, k, m, wide, read, focus)
	if !read {
		return
	}
	for j := range m.Snapshot.Workspaces {
		s.dockWorkspace(c, k, m, &m.Snapshot.Workspaces[j], wide)
	}
}

// dockMachineSays is what a machine's line says of it: its credit (in its tone) and the rest: why
// it cannot be read, or what it has left and its load.
func (s *Store) dockMachineSays(m *Machine) (credit, tone, words string) {
	if m.Snapshot == nil || m.Says() != "" {
		words = m.Says()
	} else {
		words = dockGaugeWords(m)
		if credit, tone = creditWords(creditOf(m)); tone == "hot" {
			words = "" // out of credit: the line says that, whole
		}
	}
	// A cloud sandbox ends on its server's clock, and its work with it: how long it has, always in sight.
	if left := s.dockSandboxLeft(m); left != "" {
		words = strings.TrimSuffix(left+" · "+words, " · ")
	}
	return credit, tone, words
}

// dockMachineUnder is whether what a machine says stands on a second line: beside the name and its
// tag there is room for its load alone, and more cut them all ("San… · CPU 15% · MEM 0.9/1.…").
func (s *Store) dockMachineUnder(m *Machine) bool {
	credit, _, words := s.dockMachineSays(m)
	return credit != "" || len([]rune(words)) > 24
}

// dockMachineTall is how tall a machine's line stands in the opened dock (wide), or at rest.
func (s *Store) dockMachineTall(m *Machine, wide bool) float64 {
	if wide && s.dockMachineUnder(m) {
		return dockHead2
	}
	return dockHead
}

// dockMachine is a machine's line: its light, and opened, its name and what it
// reads. A press on another machine's line goes into it.
func (s *Store) dockMachine(c *ui.Context, k Ink, m *Machine, wide, read bool, focus dockFocus) {
	under := wide && s.dockMachineUnder(m)
	row := ui.Row(c.Key("dock-m-"+m.ID)).FillWidth().Height(float32(s.dockMachineTall(m, wide))).Padding(0, 14).Gap(8).AlignItems(ui.Center)
	if !wide {
		row.Justify(ui.Center)
	}
	credit, tone, words := s.dockMachineSays(m)
	saying := func() {
		if credit != "" {
			ui.Text(c, credit).Font(Mono).FontSize(9.5).TextColor(creditInk(k, tone)).SingleLine().Shrink(0)
		}
		ui.Text(c, words).Font(Mono).FontSize(9.5).TextColor(k.Muted).SingleLine().Shrink(1).MinWidth(0).Tooltip(words)
	}
	if !m.Local && !m.Online {
		row.Opacity(0.6)
	}
	here := s.dockHere(m)
	switch {
	case m.Local && s.p6.guest != nil:
		// Inside another machine: this one's line is the way back.
		row.Label("Back to " + m.nameOf()).Cursor(ui.CursorPointer).OnClick(func() { s.dockHome() })
	case !m.Local && m.Online && !here:
		row.Label("Open " + m.nameOf()).Cursor(ui.CursorPointer).OnClick(func() { s.dockInto(m.ID) })
	}
	row.Children(func() {
		fleetDot(c, k, m, !read)
		if !wide {
			ui.Box(c).Size(18, 1).Background(k.Hair2)
			return
		}
		if under {
			ui.Column(c).Grow(1).Shrink(1).MinWidth(0).Gap(3).Children(func() {
				ui.Row(c).FillWidth().Gap(8).AlignItems(ui.Center).Children(func() {
					ui.Text(c, m.nameOf()).Font(k.face()).FontSize(13).FontWeight(600).TextColor(k.Ink).SingleLine().Shrink(1).MinWidth(0)
					s.dockMachineTag(c, k, m, here)
				})
				ui.Row(c).FillWidth().Gap(8).AlignItems(ui.Center).Children(saying)
			})
			s.dockMachineActs(c, k, m, focus)
			return
		}
		name := ui.Text(c, m.nameOf()).Font(k.face()).FontSize(13).FontWeight(600).TextColor(k.Ink).SingleLine()
		if read {
			name.Shrink(1).MinWidth(0)
		} else {
			name.Shrink(0) // a folded machine keeps its name; what it says is cut instead
		}
		s.dockMachineTag(c, k, m, here)
		ui.Box(c).Grow(1).Height(1)
		saying()
		s.dockMachineActs(c, k, m, focus)
	})
}

// dockMachineTag is the word after a machine's name: which one it is to the person.
func (s *Store) dockMachineTag(c *ui.Context, k Ink, m *Machine, here bool) {
	switch {
	case here:
		fleetTag(c, k, "you are here")
	case m.Local && s.PathRelayed:
		fleetTag(c, k, "you are here") // reached from a phone or the console: not this device
	case m.Local:
		fleetTag(c, k, "this device")
	case m.notResponding():
		fleetTag(c, k, "not responding")
	case s.sandboxReadyFor(m):
		fleetTag(c, k, "ready · open") // the one it was ordered for, ready while the person was elsewhere
	case m.sandboxDevice:
		fleetTag(c, k, "recommended")
	}
}

// dockInto goes into another machine, the dock closed behind.
func (s *Store) dockInto(id string) {
	s.adock.open, s.adock.hot = false, false
	s.enterMachine(id)
}

// dockHome leaves the machine entered, back to this one's crew.
func (s *Store) dockHome() {
	s.adock.open, s.adock.hot = false, false
	s.leaveGuest()
}

// dockHere: m is the machine this window has entered (its rows choose inside it).
func (s *Store) dockHere(m *Machine) bool {
	g := s.p6.guest
	return g != nil && g.id == m.ID
}

// dockOpenID is the workspace the crew shows on m: this machine's, or the entered one's.
func (s *Store) dockOpenID(m *Machine) string {
	var st *Store
	switch {
	case s.dockHere(m):
		st = s.p6.guest.st
	case m.Local && s.p6.guest == nil:
		st = s
	}
	if st == nil {
		return ""
	}
	if ws := st.openWorkspace(); ws != nil {
		return ws.ID
	}
	return ""
}

// dockWorkspace is one workspace's row.
// The pointer on the dock opens it into the table; a press on a row chooses
// (owner 12-09: 切换还是要点击切换): this machine's opens its crew, another's
// goes into that machine.
func (s *Store) dockWorkspace(c *ui.Context, k Ink, m *Machine, ws *FleetWorkspace, wide bool) {
	key := m.ID + "/" + ws.ID
	open := s.dockOpenID(m) == ws.ID
	waiting, working := dockCounts(ws)
	row := ui.Row(c.Key("dock-ws-"+key)).FillWidth().Height(dockRow).Padding(0, 12).Gap(10).AlignItems(ui.Center).
		Label("Workspace " + ws.Name + " on " + m.nameOf()).Cursor(ui.CursorPointer)
	if row.Hovered() && wide {
		row.Background(k.Paper2)
	}
	choose := func() {
		switch {
		case s.dockHere(m):
			// Inside that machine already: its own crew switches.
			if st := s.p6.guest.st; st != nil && !open && !st.pending {
				st.openCrew(ws.ID)
			}
		case !m.Local && s.OpenMachineAt != nil:
			s.OpenMachineAt(m.ID, ws.ID) // the phone app: into that machine, at this workspace
		case !m.Local:
			s.dockInto(m.ID)
		default:
			if s.p6.guest != nil {
				s.leaveGuest()
			}
			if !open && !s.pending {
				s.openCrew(ws.ID)
			}
		}
	}
	row.OnClick(func() {
		s.adock.open, s.adock.hot = false, false
		choose()
	})
	row.Children(func() {
		dockSquare(c, k, ws.Name, open, waiting, working)
		if wide {
			s.dockDetail(c, k, m, ws, open, row.Hovered())
		}
	})
}

// dockStoreOf is the store that holds m's workspaces in this window: this machine's, or the
// entered one's; nil for a machine this window only reads.
func (s *Store) dockStoreOf(m *Machine) *Store {
	switch {
	case s.dockHere(m):
		return s.p6.guest.st
	case m.Local:
		return s
	}
	return nil
}

// dockSquare is a workspace's mark: its initials on a square, inked when it is
// the open one, its waiting count pinned at the corner, a dot under it while
// an agent works.
func dockSquare(c *ui.Context, k Ink, name string, open bool, waiting, working int) {
	bg, fg := k.Paper2, k.Ink
	if open {
		bg, fg = k.Ink, k.Paper
	}
	ui.Box(c).Size(dockIcon, dockIcon).Shrink(0).Children(func() {
		ui.Box(c).Fill().Radius(k.R(10)).Background(bg).InsetShadow(0, 0, 0, 1, k.Hair2).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
			ui.Text(c, initials(name)).Font(k.face()).FontSize(15).FontWeight(600).TextColor(fg).NoWrap()
		})
		if waiting > 0 {
			ui.Text(c, fmt.Sprint(waiting)).Font(Mono).FontSize(9).FontWeight(700).TextColor(k.OnWait).Absolute().Right(-5).Top(-5).
				Size(16, 16).TextAlign(ui.Center).LineHeight(1.75).Radius(k.R(8)).Background(k.WaitFill)
		}
		if working > 0 {
			ui.Box(c).Absolute().Left(dockIcon/2-2).Bottom(-5).Size(4, 4).Radius(k.R(2)).Background(k.Moss)
		}
	})
}

// dockDetail is the opened row's table cells: name and counts, the crew's faces, Rename.
// Rename stands on the open workspace's row, where a finger finds it too; on another row it
// takes the faces' place under the pointer, so the name keeps its room.
func (s *Store) dockDetail(c *ui.Context, k Ink, m *Machine, ws *FleetWorkspace, open, hovered bool) {
	st := s.dockStoreOf(m)
	rename := (open || hovered) && st != nil && st.canRenameWorkspace(ws.ID)
	ui.Column(c).Grow(1).Shrink(1).MinWidth(0).Gap(1).Children(func() {
		ui.Text(c, ws.Name).Font(k.face()).FontSize(14).FontWeight(600).TextColor(k.Ink).SingleLine()
		words := plural(len(ws.Agents), "agent")
		if n := ws.Counts.Browsers; n > 0 {
			words += fmt.Sprintf("  ▭%d", n)
		}
		if n := ws.Counts.Notes; n > 0 {
			words += fmt.Sprintf("  ▤%d", n)
		}
		ui.Text(c, words).Font(Mono).FontSize(9.5).TextColor(k.InkSoft).NoWrap()
	})
	if open || !rename {
		s.dockFaces(c, k, m, ws)
	}
	if rename {
		dockSmallButton(c, k, "Rename", "dock-rename-"+m.ID+"/"+ws.ID, false, func() {
			s.adock.open, s.adock.hot = false, false
			st.openWorkspaceRename(ws.ID)
		})
	}
}

// dockFaces is the crew's faces on a row, five at most, and how many more.
func (s *Store) dockFaces(c *ui.Context, k Ink, m *Machine, ws *FleetWorkspace) {
	agents := ByStatus(ws.Agents)
	shown := min(len(agents), 5)
	ui.Row(c).Gap(-3).AlignItems(ui.Center).Shrink(0).Children(func() {
		for _, a := range agents[:shown] {
			status := InkStatus(a.Phase)
			if m.Local {
				status = s.statusOf(a)
			}
			ui.Box(c).Size(22, 22).Radius(k.R(11)).Background(k.Card).Padding(1).Children(func() {
				s.inkFace(c, FaceOf(a.ID, a.Harness, status, a.Orch, weightFor(20)), 20, status)
			})
		}
		if more := len(agents) - shown; more > 0 {
			ui.Text(c, fmt.Sprintf("+%d", more)).Font(Mono).FontSize(9).TextColor(k.InkSoft).Margin(0, 0, 0, 8).NoWrap()
		}
	})
}

// dockFootRow is the dock's foot: a new workspace here, and put the dock away (or bring it back).
func (s *Store) dockFootRow(c *ui.Context, k Ink, wide bool) {
	d := &s.adock
	ui.Row(c).FillWidth().Height(dockFoot).Padding(0, 12).Gap(8).AlignItems(ui.Center).BorderWidth(1, 0, 0, 0).BorderColor(k.Hair2).Children(func() {
		btnKeyed := func(word, label, key string, disabled bool, click func()) {
			b := ui.Box(c).Height(28).Padding(0, 9).Radius(k.R(8)).Background(k.Paper2).AlignItems(ui.Center).Justify(ui.Center).
				Key(key).Label(label).Children(func() {
				ui.Text(c, word).Font(Mono).FontSize(11).TextColor(k.Ink).NoWrap()
			})
			tapButton(b, k.Ink, k.R(8), disabled, click)
		}
		btn := func(word, label string, click func()) { btnKeyed(word, label, "dock-"+label, false, click) }
		// One way to make a room (dock_room.go): a folder here, a sandbox, or a device paired in.
		if !wide {
			btn("＋", "New room", s.openRoom)
			return
		}
		btn("＋ Room", "New room", s.openRoom)
		// The account's sandbox: Share and Remove beside ＋ Room (owner 12-20), not squeezed into its line.
		focus := s.dockSandboxFocus()
		if s.dockSharesHere(focus.machine) {
			id := focus.machine.ID
			btnKeyed("Share", "Share", "dock-share-"+id, false, func() { s.p7RoomSheetOpen(id) })
		}
		if p, _ := s.sandboxes(); p != nil && focus.order != nil {
			label, key, disabled, click := s.dockOrderActOf(p, *focus.order)
			btnKeyed(label, label, key, disabled, click)
		}
		ui.Box(c).Grow(1).Height(1)
		if s.p6.narrow {
			// No Close on a phone (owner 12-18): the title again, or a press beside it, puts it away.
			return
		}
		if d.hidden {
			btn("Keep it out", "Keep the dock out", func() { d.hidden = false })
			return
		}
		btn("Hide ⇤", "Hide the dock", func() { d.hidden, d.open, d.hot = true, false, false })
	})
}

// dockCounts is a workspace's waiting and working agents.
func dockCounts(ws *FleetWorkspace) (waiting, working int) {
	for _, a := range ws.Agents {
		switch a.Phase {
		case "waiting":
			waiting++
		case "working":
			working++
		}
	}
	return waiting, working
}

// dockGaugeWords is a machine's CPU and memory in a few words, or "" before they answer.
func dockGaugeWords(m *Machine) string {
	if m.Gauges == nil {
		return ""
	}
	var out []string
	for _, ce := range p2GaugeCells(m.Gauges) {
		if ce.Key == "cpu" || ce.Key == "memory" {
			out = append(out, ce.Label+" "+ce.Value)
		}
	}
	return strings.Join(out, " · ")
}

// initials is a name's first letters, two at most (Release Room → RR, Docs → Do).
func initials(name string) string {
	words := strings.Fields(name)
	switch {
	case len(words) == 0:
		return "·"
	case len(words) == 1:
		r := []rune(words[0])
		return string(r[:min(2, len(r))])
	}
	a, b := []rune(words[0]), []rune(words[1])
	return strings.ToUpper(string(a[:1]) + string(b[:1]))
}

// fleetDot is a machine's state as one light: on its line, not answering, or off.
func fleetDot(c *ui.Context, k Ink, m *Machine, blank bool) {
	col := k.Moss
	switch {
	case !m.Local && !m.Online:
		col = k.Dim
	case m.Reading || blank:
		col = k.Gold
	}
	ui.Box(c).Size(8, 8).Radius(k.R(4)).Background(col).Shrink(0)
}

// fleetTag is a small word in a hairline pill (THIS DEVICE).
func fleetTag(c *ui.Context, k Ink, word string) {
	ui.Text(c, Caps(word)).Font(Mono).FontSize(8.5).LetterSpacing(1).TextColor(k.InkSoft).NoWrap().Shrink(0).
		Padding(2, 6, 3, 6).Radius(k.R(999)).InsetShadow(0, 0, 0, 1, k.Hair2)
}

// dockSandboxLine is the sandboxes' one line (SandboxPanelLine): a refusal, a slow end, what a Remove did.
func dockSandboxLine(p *sandboxPanel) string {
	switch {
	case p.problem != "":
		return p.problem
	case p.slow != "":
		return p.slow
	}
	return p.notice
}

// dockOrders is the devices on their way (sandbox orders not yet a machine),
// each a row with its state and Remove or Dismiss, then the sandboxes' line.
func (s *Store) dockOrders(c *ui.Context, k Ink, wide bool, focus dockFocus) {
	p, _ := s.sandboxes()
	if p == nil {
		return
	}
	_, pending, _ := s.deviceExtras()
	for _, o := range pending {
		o := o
		failed := o.State == "failed" && shownSentence(o.Error) != ""
		row := ui.Row(c.Key("dock-order-"+o.ID)).FillWidth().Padding(0, 12).Gap(10).AlignItems(ui.Center)
		if failed && wide {
			// Why it failed is read whole (up to three lines), not cut to its first words.
			row.MinHeight(dockRow).Padding(8, 12)
		} else {
			row.Height(dockRow)
		}
		row.
			Label(shownOr(o.Name, "Cloud sandbox") + ", " + orderStateWords(o.State)).Children(func() {
			ui.Box(c).Size(dockIcon, dockIcon).Radius(k.R(10)).Border(1.5, k.Rule).BorderStyle(ui.BorderDashed).
				AlignItems(ui.Center).Justify(ui.Center).Shrink(0).Children(func() { k.CrGlyph(c, "remote-desktop", k.InkSoft, 16) })
			if !wide {
				return
			}
			ui.Column(c).Grow(1).Shrink(1).MinWidth(0).Gap(1).Children(func() {
				ui.Text(c, shownOr(o.Name, "Cloud sandbox")).Font(k.face()).FontSize(14).FontWeight(600).TextColor(k.InkSoft).SingleLine()
				words := orderStateWords(o.State)
				if e := shownSentence(o.Error); e != "" {
					words += " · " + e
				}
				said := ui.Text(c, words).Font(Mono).FontSize(9.5).TextColor(k.Muted)
				if failed {
					said.LineHeight(1.35).Wrap().MaxLines(3)
				} else {
					said.SingleLine()
				}
			})
			if focus.order == nil || focus.order.ID != o.ID {
				s.dockOrderAct(c, k, p, o)
			}
		})
	}
	if line := dockSandboxLine(p); line != "" && wide {
		ui.Text(c, line).Font(Mono).FontSize(10).LineHeight(1.4).TextColor(k.InkSoft).Wrap().MaxLines(3).Padding(6, 14)
	}
}

// dockOrderAct is an order's buttons: a failed one's Try again and Dismiss, else Remove (Removing…, Ending).
func (s *Store) dockOrderAct(c *ui.Context, k Ink, p *sandboxPanel, o sandboxOrder) {
	if o.State == "failed" && o.Provider.DeviceID != "" {
		// One press orders it again: the same server, the same first task (owner 12-20: a failure the user can just retry).
		dockSmallButton(c, k, sandboxWords("retry"), "dock-retry-"+o.ID, p.busy != "", func() { s.retrySandbox(p, o) })
	}
	label, key, disabled, click := s.dockOrderActOf(p, o)
	dockSmallButton(c, k, label, key, disabled, click)
}

// dockOrderActOf is an order's last button, as words: Dismiss a failed one, else Remove (Removing…, Ending).
func (s *Store) dockOrderActOf(p *sandboxPanel, o sandboxOrder) (label, key string, disabled bool, click func()) {
	id := o.ID
	if o.State == "failed" {
		return sandboxWords("dismiss"), "dock-dismiss-" + id, false, func() { s.dismissOrder(p, id) }
	}
	label, removing := sandboxRemoveWords(p, o)
	return label, "dock-remove-" + id, p.busy != "" || removing || o.State == "ending", func() { s.askRemoveSandbox(p, id) }
}

// dockFocus is the sandbox the foot's Share and Remove act on: the current sandbox,
// the only sandbox in the list, or an unambiguous pending order.
type dockFocus struct {
	machine *Machine
	order   *sandboxOrder
}

func (s *Store) dockSandboxFocus() dockFocus {
	var f dockFocus
	var count int
	for _, m := range s.dockMachines() {
		if !m.sandboxDevice {
			continue
		}
		count++
		if m.Local || f.machine == nil {
			f.machine = m
		}
	}
	if count > 1 && !f.machine.Local {
		return dockFocus{}
	}
	p, _ := s.sandboxes()
	if p == nil {
		return f
	}
	if f.machine != nil {
		f.order = dockOrderFor(p, f.machine.ID)
		return f
	}
	if _, pending, _ := s.deviceExtras(); len(pending) == 1 && pending[0].State != "failed" {
		f.order = &pending[0]
	}
	return f
}

// dockSandboxLeft is a sandbox machine's time left by its order ("23h left"), "" for any other machine.
func (s *Store) dockSandboxLeft(m *Machine) string {
	if !m.sandboxDevice {
		return ""
	}
	p, _ := s.sandboxes()
	if p == nil {
		return ""
	}
	if o := dockOrderFor(p, m.ID); o != nil {
		return sandboxLeft(o.EndsAt, nowMs())
	}
	return ""
}

func dockOrderFor(p *sandboxPanel, deviceID string) *sandboxOrder {
	for i := range p.orders {
		o := &p.orders[i]
		if o.State != "ended" && o.State != "failed" && o.DeviceID != nil && *o.DeviceID == deviceID {
			return o
		}
	}
	return nil
}

// dockSharesHere: the foot's Share, for the sandbox in focus. The one stood in shares too where it is
// reached from a phone or the console (its sheet's room calls are the phone's own, Store.Rooms); a
// sandbox's own app shares nothing of itself.
func (s *Store) dockSharesHere(m *Machine) bool {
	if m == nil || (m.Local && !s.PathRelayed) || m.notResponding() {
		return false // nothing to share in a sandbox that is not responding
	}
	own := p7RoomsOwn(s.p7Devices.rows, m.ID)
	return (own != nil && own.State == "open") || (own == nil && m.sandboxDevice)
}

// Pair is device-specific. So are sandbox actions that have no unambiguous target in the footer.
func (s *Store) dockMachineActs(c *ui.Context, k Ink, m *Machine, focus dockFocus) {
	s.dockPairAct(c, k, m)
	if focus.machine != nil && focus.machine.ID == m.ID {
		return // the footer has those actions
	}
	if s.dockSharesHere(m) {
		id := m.ID
		dockSmallButton(c, k, "Share", "dock-share-"+id, false, func() { s.p7RoomSheetOpen(id) })
	}
	if p, _ := s.sandboxes(); p != nil {
		if o := dockOrderFor(p, m.ID); o != nil {
			s.dockOrderAct(c, k, p, *o)
		}
	}
}

// dockSmallButton is a line's small mono button.
func dockSmallButton(c *ui.Context, k Ink, label, key string, disabled bool, click func()) {
	b := ui.Box(c).Height(22).Padding(0, 8).Radius(k.R(6)).Background(k.Card).InsetShadow(0, 0, 0, 1, k.Hair2).
		AlignItems(ui.Center).Justify(ui.Center).Shrink(0).Key(key).Label(label).Children(func() {
		ui.Text(c, label).Font(Mono).FontSize(10).TextColor(k.InkSoft).NoWrap()
	})
	tapButton(b, k.InkSoft, k.R(6), disabled, click)
}
