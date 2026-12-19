package app

import (
	"github.com/cookrew/cookrew-app/native/app/zoom"
	"github.com/egoist/mygo/ui"
	"math"
)

// The console's Devices level as the zoom's canvas (zoom/DevicesCanvas.tsx,
// with ConsoleDeviceCanvas.tsx's new-device tile and door): every machine of
// the account a peer in one row, none of them the one the view is "on", the
// row framed above the bar at the foot; the bar at its DEVICES stop, whose
// WORKSPACES, ARTIFACTS and AGENTS go into the first machine that can be read.

// dcBarRoom is DevicesCanvas.tsx · BAR_ROOM: the row is framed above the bar.
const dcBarRoom = 96

// dcPlace is DevicesCanvas.tsx · CanvasPlace: the frame, each centre (the
// first at the origin), and the camera.
type dcPlace struct {
	fw, fh float64
	at     []zoom.Pos
	K      cam
	// contentH is a phone's column's whole height, which scrolls when it is more than the canvas.
	contentH float64
}

// dcCaptionPx is what a machine's caption takes under its frame on a phone, where it is held
// readable (machineCaption · phoneCaption): its name, its words, the gauges and a Remove line.
const dcCaptionPx = 112

// dcCanvasOf is DevicesCanvas.tsx · canvasOf.
func dcCanvasOf(count int, narrow bool, w, h float64) dcPlace {
	return dcCanvasIn(count, narrow, w, h, dcBarRoom)
}

// dcCanvasIn is canvasOf with its room at the foot: the bar's, or the bar's and the prompt's box.
func dcCanvasIn(count int, narrow bool, w, h, room float64) dcPlace {
	fw, fh := zoom.MachineFrameOf(zoom.Box{W: zoom.DefaultScreenAspect, H: 1}, narrow)
	row := zoom.MachinesAt(max(0, count-1), fw, fh, narrow)
	// On a phone the machines start under the door's row (its 12, 32 high, 8 under): fitted to
	// the whole canvas, the first sat under "+ New device" (owner 12-09, S24).
	top := 0.0
	if narrow {
		top = dcDoorRoom
		// A PHONE'S MACHINES ARE A COLUMN SPACED IN PIXELS (owner 12-09, S24): the scene's
		// spacing at the camera's scale left about 70 px under each frame, and a readable
		// caption is more, so it ran under the next machine. Each frame, the 44 to its caption,
		// the caption and 16 apart; the column scrolls when it is taller than the canvas.
		s := math.Min(1, (w-32)/(fw+160))
		pitch := fh*s + 44*s + dcCaptionPx + 16
		at := make([]zoom.Pos, max(1, count))
		for i := range at {
			at[i] = zoom.Pos{Y: float64(i) * pitch / s}
		}
		return dcPlace{fw, fh, at, cam{s, w / 2, top + 8 + fh*s/2}, top + 8 + float64(len(at))*pitch}
	}
	rh := max(1, h-room-top)
	s := zoom.FitScale(row.Box, w, rh)
	at := append([]zoom.Pos{{}}, row.At...)
	return dcPlace{fw, fh, at[:max(1, min(len(at), count))], cam{s, w/2 - s*row.CX, top + rh/2 - s*row.Box.CY}, h}
}

// dcDoorRoom is the door's row on a phone: 12 above, 32 high, 8 under.
const dcDoorRoom = 12 + 32 + 8

// devicesCanvas draws the level in a w×h box; opening is the machine being
// gone into ("" for none): it stays, the others step back and take no press.
func (a *ConsoleApp) devicesCanvas(c *ui.Context, k Ink, w, h float64, opening string) {
	st := &a.devices
	st.p6.consoleCaption = true
	st.dv.newPass() // the faces it draws, listed once a pass (devices_hands.go)
	ms := st.Machines
	narrow := w < 760
	st.p6.phoneCaption = narrow
	// The orders on their way that are no machine yet, before the new device's tile (ConsoleDeviceCanvas.tsx · tiles).
	st.watchSandboxes()
	panel, _ := st.sandboxes()
	var pending []sandboxOrder
	if panel != nil {
		var ids []string
		for _, m := range ms {
			ids = append(ids, m.ID)
		}
		pending = pendingSandboxes(panel.orders, panel.dismissed, ids)
	}
	a.promptSetUp(w)
	room := float64(dcBarRoom)
	if a.promptShown(opening) {
		room = dcBarAndPromptRoom
	}
	place := dcCanvasIn(len(ms)+len(pending)+1, narrow, w, h, room)
	K := place.K
	var front *Machine
	for i := range ms {
		if ms[i].Says() == "" && ms[i].Snapshot != nil {
			front = &ms[i]
			break
		}
	}
	busy := opening != ""
	draw := func() {
		for i := range ms {
			m := &ms[i]
			p := place.at[min(i, len(place.at)-1)]
			x, y := K.X(p.X-place.fw/2), K.Y(p.Y-place.fh/2)
			dim := float32(1)
			if !m.Online {
				dim = 0.55 // zoom.css · .zv-other.off
			}
			if busy && m.ID != opening {
				dim *= 0.4 // devices-canvas.css · [data-opening] .dc-machine:not([data-opening])
			}
			id := m.ID
			// openable: a locked one can (it asks for proof), one offline, outdated or blocked cannot.
			standing := a.standingOf(id)
			openable := !busy && (standing == "locked" || standing == "reading" || standing == "live")
			frame := At(st.machineFrame(c, k, m, K.L(place.fw), K.L(place.fh), K.S, 1, true).Opacity(dim), x, y).Key("machine-" + id)
			if openable {
				frame.Label("Open " + m.nameOf()).OnClick(func() { a.C.Runtime.Open(id, "", "", "") })
			} else if say := m.Says(); say != "" {
				frame.Label(m.nameOf() + ": " + say)
			}
			// zoom.css · .zv-machine-label: under the padding box, 46 down.
			st.p6.captionW = 0
			if narrow {
				st.p6.captionW = float32(max(0, w-(x+K.S*2)-12))
			}
			At(st.machineCaption(c, k, m, K), x+K.S*2, y+float64(K.L(place.fh))+K.S*44).Opacity(dim)
			// A sandbox's Remove under its name (ConsoleDeviceCanvas.tsx · actionOf → SandboxOrderAction).
			if panel != nil {
				for _, o := range panel.orders {
					if o.DeviceID != nil && *o.DeviceID == m.ID && o.State != "ended" && o.State != "failed" {
						// Under the caption: on a phone, at its foot (owner 12-09, S24: at the camera's 60 it
						// sat on the words line, over "Cloud sandbox").
						under := y + float64(K.L(place.fh)) + K.S*44 + K.S*60
						if narrow {
							under = y + float64(K.L(place.fh)) + K.S*44 + dcCaptionPx - 20
						}
						At(st.sandboxRemove(c, k, panel, o, K), x+K.S*2, under).Opacity(dim)
						break
					}
				}
			}
		}
		for i, o := range pending {
			p := place.at[min(len(ms)+i, len(place.at)-1)]
			At(st.pendingTile(c, k, panel, o, K, place.fw, place.fh), K.X(p.X-place.fw/2), K.Y(p.Y-place.fh/2))
		}
		// The new device's tile, last in the row, and its door top left.
		p := place.at[min(len(ms)+len(pending), len(place.at)-1)]
		At(st.newDeviceTile(c, k, K, place.fw, place.fh, !busy), K.X(p.X-place.fw/2), K.Y(p.Y-place.fh/2))
	}
	if narrow && place.contentH > h-room {
		// A phone's column taller than the canvas scrolls, the door and the bar staying over it.
		ui.Scroll(c).Key("dc-column").Absolute().Left(0).Top(0).Right(0).Bottom(0).Children(func() {
			ui.Box(c).Size(float32(w), float32(place.contentH+room)).Children(draw)
		})
	} else {
		draw()
	}
	// The one line where the list is, when no sheet is up (DeviceTiles.tsx · SandboxPanelLine).
	if panel != nil && st.teams.device == nil {
		st.sandboxLine(c, k, panel)
	}
	st.deviceDoor(c, k, !busy)
	a.devicesBar(c, k, front, busy, w, opening)
	// The prompt's box under the bar (ConsolePrompt.tsx), on the machines the canvas lights.
	if a.promptShown(opening) {
		a.promptBox(c, k, w, ms)
	}
}

// standingOf is where the machine stands for this page (console-devices.ts).
func (a *ConsoleApp) standingOf(id string) string {
	for _, m := range a.C.Devices.Get().Machines {
		if m.Row.ID == id {
			return m.Standing
		}
	}
	return ""
}

// devicesBar is DevicesCanvas.tsx's nav: the zoom's bar at its DEVICES stop
// (zoom.css · .zv-controls, bar-groups.css), the way back never live.
func (a *ConsoleApp) devicesBar(c *ui.Context, k Ink, front *Machine, busy bool, w float64, opening string) {
	go_ := func(side string) func() {
		return func() {
			if front == nil || busy {
				return
			}
			ws := ""
			if side != "" && front.Snapshot != nil && len(front.Snapshot.Workspaces) > 0 {
				ws = front.Snapshot.Workspaces[0].ID
			}
			if side == "" {
				a.C.Runtime.Open(front.ID, "", "agents", "")
			} else {
				a.C.Runtime.Open(front.ID, ws, side, "")
			}
		}
	}
	hasWorkspace := front != nil && front.Snapshot != nil && len(front.Snapshot.Workspaces) > 0
	// zoom.css · .zv-stops button: 28 high, 5/4 in, the word in caps; each grows into the 380 the stops have.
	word := func(label string, on, enabled bool, click func()) {
		bg, fg := ui.Transparent, k.InkSoft
		if on {
			bg, fg = k.Ink, k.Paper
		}
		b := ui.Box(c).Height(28).Padding(5, 4).Grow(1).AlignItems(ui.Center).Justify(ui.Center).Background(bg).Radius(k.R(999)).
			Key("dc-stop-" + label).Label(label).Children(func() {
			ui.Text(c, Caps(label)).Font(Mono).FontSize(10).LetterSpacing(0.8).TextColor(fg).NoWrap()
		})
		if !enabled {
			b.Opacity(0.45).Disabled(true)
		} else if click != nil {
			tapFeel(b.OnClick(click), k.Ink, k.R(999))
		}
	}
	// devices-canvas.css · [data-prompt] .zv-controls: the bar stands over the prompt's box.
	bottom := float32(dockBottom)
	if a.promptShown(opening) {
		bottom = 68
		if w <= p6NarrowW {
			bottom = 60
		}
	}
	ui.Row(c).Absolute().Bottom(bottom).Left(0).Right(0).Justify(ui.Center).ZIndex(44).PassThrough().Children(func() {
		ui.Row(c).Height(dockH).Padding(6, 14, 6, 6).Gap(10).AlignItems(ui.Center).Background(k.Card).Radius(k.R(999)).
			InsetShadow(0, 0, 0, 1, k.Hair2).Shadow(0, 8, 24, 0, k.shadow(k.Shadow)).Label("Semantic zoom").Children(func() {
			ui.Box(c).Size(34, 34).Radius(k.R(17)).Background(k.Paper).Border(1.5, k.Rule).Padding(0, 0, 3, 0).AlignItems(ui.Center).Justify(ui.Center).
				Opacity(0.45).Label("Zoom out").Disabled(true).Children(func() {
				ui.Text(c, "‹").Font(k.face()).FontSize(20).FontWeight(600).LineHeight(1).TextColor(k.Ink)
			})
			// 380 on a desk; on a phone what the screen leaves (its 8s, the pill's 6 and 14, the 34 way back, 10).
			stops := float32(min(380, max(200, w-16-20-34-10)))
			ui.Row(c).Width(stops).Height(28).Gap(2).AlignItems(ui.Center).Children(func() {
				word("devices", true, true, nil)
				word("workspaces", false, front != nil && !busy, go_(""))
				// bar-groups.css · .zv-groups: twice a stop's share, 6 in, a hair ring 1 outside.
				ui.Row(c).Height(28).Grow(2).Gap(2).Margin(0, 0, 0, 6).AlignItems(ui.Center).Label("Artifacts or agents").Children(func() {
					ui.Box(c).Absolute().Left(-2).Top(-2).Right(-2).Bottom(-2).Radius(k.R(999)).Border(1, k.Hair2).PassThrough()
					word("artifacts", false, hasWorkspace && !busy, go_("items"))
					word("agents", false, hasWorkspace && !busy, go_("agents"))
				})
			})
			// The prompt's face at the bar's end (zv-face-slot): a press opens or folds its box.
			a.promptSeed(c, k, opening)
		})
	})
}

// pendingTile is DeviceTiles.tsx · PendingSandboxTile (device-tiles.css · .cr-device-tile-order):
// a frame-sized tile, 22 px mono in the row's units, its icon, name, state, the
// machine's sentence when it failed, and Dismiss or Remove.
func (s *Store) pendingTile(c *ui.Context, k Ink, p *sandboxPanel, o sandboxOrder, K cam, fw, fh float64) ui.Element {
	em := func(v float64) float32 { return K.L(22 * v) }
	id := o.ID
	return ui.Column(c).Size(K.L(fw), K.L(fh)).Radius(k.R(K.L(12))).Border(K.L(2), k.Rule).Background(k.Paper).
		Padding(K.L(12), K.L(14), K.L(14), K.L(14)).Gap(em(0.45)).AlignItems(ui.Center).Justify(ui.Center).Key("dc-order-" + id).Children(func() {
		k.CrGlyph(c, "remote-desktop", k.Ink, em(1.1))
		ui.Text(c, shownOr(o.Name, "Cloud sandbox")).Font(Mono).FontSize(em(1)).FontWeight(700).TextColor(k.Ink).TextAlign(ui.Center).Wrap()
		ui.Text(c, orderStateWords(o.State)).Font(Mono).FontSize(em(1)).TextColor(k.Ink).Label(orderStateWords(o.State))
		if e := shownSentence(o.Error); e != "" {
			ui.Text(c, "“"+e+"”").Font(Mono).FontSize(em(0.72)).TextColor(k.Ink).TextAlign(ui.Center).Wrap()
		}
		button := func(label string, disabled bool, click func()) {
			b := ui.Box(c).Padding(em(0.25), em(0.6)).Border(K.L(1), k.Ink).Radius(k.R(K.L(5))).Justify(ui.Center).
				Key("dc-order-act-" + id).Label(label).Children(func() {
				ui.Text(c, label).Font(Mono).FontSize(em(1)).TextColor(k.Ink).NoWrap()
			})
			if disabled {
				b.Opacity(0.55).Disabled(true)
			} else {
				tapFeel(b.OnClick(click), k.Ink, k.R(K.L(5)))
			}
		}
		if o.State == "failed" {
			button("Dismiss", false, func() { p.dismissed = append(p.dismissed, id) })
			return
		}
		label, removing := sandboxRemoveWords(p, o)
		button(label, p.busy != "" || removing || o.State == "ending", func() { s.endSandbox(p, id) })
	})
}

// sandboxRemoveWords is SandboxOrderAction's word: Remove, Removing… while it is sent, then the order's Ending.
func sandboxRemoveWords(p *sandboxPanel, o sandboxOrder) (string, bool) {
	removing := removingOf(p.busy, o.ID)
	switch {
	case removing:
		return sandboxWords("removing"), true
	case o.State == "ending":
		return orderStateWords("ending"), false
	}
	return sandboxWords("remove"), false
}

// sandboxRemove is SandboxOrderAction under a machine's name (device-tiles.css · .zv-machine-label .cr-sandbox-remove).
func (s *Store) sandboxRemove(c *ui.Context, k Ink, p *sandboxPanel, o sandboxOrder, K cam) ui.Element {
	label, removing := sandboxRemoveWords(p, o)
	id := o.ID
	L := K.L
	if s.p6.phoneCaption && K.S < 14.0/18 {
		// Readable on a phone, as the caption over it is (machineCaption · phoneCaption).
		L = func(v float64) float32 { return float32(v * 14.0 / 18) }
	}
	b := ui.Box(c).Padding(L(2), L(8)).Background(k.Card).Border(L(1), k.Hair2).Radius(k.R(L(5))).Justify(ui.Center).
		Key("dc-remove-" + id).Label(label).Children(func() {
		ui.Text(c, label).Font(Mono).FontSize(L(11)).TextColor(k.InkSoft).NoWrap()
	})
	if p.busy != "" || removing || o.State == "ending" {
		b.Opacity(0.55).Disabled(true)
	} else {
		tapFeel(b.OnClick(func() { s.endSandbox(p, id) }), k.Ink, k.R(L(5)))
	}
	return b
}

// sandboxLine is SandboxPanelLine (device-tiles.css · .zv-sandbox-problem): a refusal first, then a
// slow end, then what a Remove did; over the canvas, 16 down, centred.
func (s *Store) sandboxLine(c *ui.Context, k Ink, p *sandboxPanel) {
	line := p.problem
	if line == "" {
		line = p.slow
	}
	if line == "" {
		line = p.notice
	}
	if line == "" {
		steadyGap(c)
		return
	}
	ui.Row(c).Absolute().Top(16).Left(0).Right(0).Justify(ui.Center).ZIndex(12).PassThrough().Children(func() {
		ui.Box(c).MaxWidth(320).Padding(6, 10).Background(k.Card).Border(1, k.Rule).Radius(k.R(6)).Label(line).Children(func() {
			ui.Text(c, line).Font(k.face()).FontSize(14).LineHeight(1.45).TextColor(k.Ink).Wrap()
		})
	})
}

// newDeviceTile is DeviceTiles.tsx · NewDeviceTile (device-tiles.css · .cr-device-tile-add): a
// frame-sized dashed tile, 22 px mono in the row's units.
func (s *Store) newDeviceTile(c *ui.Context, k Ink, K cam, fw, fh float64, enabled bool) ui.Element {
	tile := ui.Row(c).Size(K.L(fw), K.L(fh)).Radius(k.R(K.L(12))).Border(K.L(2), k.Rule).Background(k.Paper).
		BorderStyle(ui.BorderDashed).AlignItems(ui.Center).Justify(ui.Center).Gap(K.L(22 * 0.4)).Key("dc-new-device").Label("New device").Children(func() {
		ui.Text(c, "＋").Font(Mono).FontSize(K.L(22)).TextColor(k.Ink).NoWrap()
		ui.Text(c, "New device").Font(Mono).FontSize(K.L(22)).TextColor(k.Ink).NoWrap()
	})
	if enabled {
		tapFeel(tile.OnClick(s.openNewDevice), k.Ink, k.R(K.L(12)))
	}
	return tile
}

// deviceDoor is the door to a new device, top left (zoom.css · .zv-new-workspace).
func (s *Store) deviceDoor(c *ui.Context, k Ink, enabled bool) {
	door := ui.Row(c).Absolute().Left(12).Top(12).Height(32).Padding(4, 12).Gap(6).AlignItems(ui.Center).Radius(k.R(999)).
		Background(k.Card).InsetShadow(0, 0, 0, 1, k.Hair2).Shadow(0, 6, 18, 0, k.shadow(k.Shadow)).ZIndex(44).
		Key("dc-new-door").Label("New device").Children(func() {
		// MyGo sets the mono line 1px lower than Chrome: the words give it back.
		ui.Text(c, "＋").Font(Mono).FontSize(12).TextColor(k.Ink).NoWrap().Margin(-1, 0, 1, 0)
		ui.Text(c, "New device").Font(Mono).FontSize(12).TextColor(k.Ink).NoWrap().Margin(-1, 0, 1, 0)
	})
	if enabled {
		tapFeel(door.OnClick(s.openNewDevice), k.Ink, k.R(999))
	} else {
		door.Opacity(0.55)
	}
}

// deviceExtras is ZoomView.tsx · useDesktopDeviceTiles: with a way to make a device here, the
// orders on their way that are no machine yet and the new device's tile stand in the machines'
// row (layoutOf(otherMachines + extras)); without one, none. A machine the phone app's console
// knows (MoreMachines) is one too: its order is no row of its own.
func (s *Store) deviceExtras() (p *sandboxPanel, pending []sandboxOrder, n int) {
	p, _ = s.sandboxes()
	if p == nil {
		return nil, nil, 0
	}
	var ids []string
	for _, m := range s.dockMachines() {
		ids = append(ids, m.ID)
	}
	pending = pendingSandboxes(p.orders, p.dismissed, ids)
	return p, pending, len(pending) + 1
}
