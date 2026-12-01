package app

import (
	"github.com/cookrew/cookrew-app/native/app/zoom"
	"github.com/egoist/mygo/ui"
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
}

// dcCanvasOf is DevicesCanvas.tsx · canvasOf.
func dcCanvasOf(count int, narrow bool, w, h float64) dcPlace {
	fw, fh := zoom.MachineFrameOf(zoom.Box{W: zoom.DefaultScreenAspect, H: 1}, narrow)
	row := zoom.MachinesAt(max(0, count-1), fw, fh, narrow)
	rh := max(1, h-dcBarRoom)
	s := zoom.FitScale(row.Box, w, rh)
	at := append([]zoom.Pos{{}}, row.At...)
	return dcPlace{fw, fh, at[:max(1, min(len(at), count))], cam{s, w/2 - s*row.CX, rh/2 - s*row.Box.CY}}
}

// devicesCanvas draws the level in a w×h box; opening is the machine being
// gone into ("" for none): it stays, the others step back and take no press.
func (a *ConsoleApp) devicesCanvas(c *ui.Context, k Ink, w, h float64, opening string) {
	st := &a.devices
	ms := st.Machines
	narrow := w < 760
	place := dcCanvasOf(len(ms)+1, narrow, w, h)
	K := place.K
	var front *Machine
	for i := range ms {
		if ms[i].Says() == "" && ms[i].Snapshot != nil {
			front = &ms[i]
			break
		}
	}
	busy := opening != ""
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
		At(st.machineCaption(c, k, m, K), x+K.S*2, y+float64(K.L(place.fh))+K.S*44).Opacity(dim)
	}
	// The new device's tile, last in the row (new-thing/DeviceTiles.tsx · NewDeviceTile; device-tiles.css).
	p := place.at[min(len(ms), len(place.at)-1)]
	tile := ui.Row(c).Size(K.L(place.fw), K.L(place.fh)).Radius(K.L(12)).Border(K.L(2), k.Rule).Background(k.Paper).
		BorderStyle(ui.BorderDashed).AlignItems(ui.Center).Justify(ui.Center).Gap(K.L(22 * 0.4)).Key("dc-new-device").Label("New device").Children(func() {
		ui.Text(c, "＋").Font(Mono).FontSize(K.L(22)).TextColor(k.Ink).NoWrap()
		ui.Text(c, "New device").Font(Mono).FontSize(K.L(22)).TextColor(k.Ink).NoWrap()
	})
	if !busy {
		tile.OnClick(st.openNewDevice)
	}
	At(tile, K.X(p.X-place.fw/2), K.Y(p.Y-place.fh/2))
	// The door to a new device, top left (zoom.css · .zv-new-workspace).
	door := ui.Row(c).Absolute().Left(12).Top(12).Height(32).Padding(4, 12).Gap(6).AlignItems(ui.Center).Radius(999).
		Background(k.Card).InsetShadow(0, 0, 0, 1, k.Hair2).Shadow(0, 6, 18, 0, k.Shadow).ZIndex(44).
		Key("dc-new-door").Label("New device").Children(func() {
		// MyGo sets the mono line 1px lower than Chrome: the words give it back.
		ui.Text(c, "＋").Font(Mono).FontSize(12).TextColor(k.Ink).NoWrap().Margin(-1, 0, 1, 0)
		ui.Text(c, "New device").Font(Mono).FontSize(12).TextColor(k.Ink).NoWrap().Margin(-1, 0, 1, 0)
	})
	if busy {
		door.Opacity(0.55)
	} else {
		door.OnClick(st.openNewDevice)
	}
	a.devicesBar(c, k, front, busy)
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
func (a *ConsoleApp) devicesBar(c *ui.Context, k Ink, front *Machine, busy bool) {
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
		b := ui.Box(c).Height(28).Padding(5, 4).Grow(1).AlignItems(ui.Center).Justify(ui.Center).Background(bg).Radius(999).
			Key("dc-stop-" + label).Label(label).Children(func() {
			ui.Text(c, Caps(label)).Font(Mono).FontSize(10).LetterSpacing(0.8).TextColor(fg).NoWrap()
		})
		if !enabled {
			b.Opacity(0.45).Disabled(true)
		} else if click != nil {
			b.OnClick(click)
		}
	}
	ui.Row(c).Absolute().Bottom(dockBottom).Left(0).Right(0).Justify(ui.Center).ZIndex(44).PassThrough().Children(func() {
		ui.Row(c).Height(dockH).Padding(6, 14, 6, 6).Gap(10).AlignItems(ui.Center).Background(k.Card).Radius(999).
			InsetShadow(0, 0, 0, 1, k.Hair2).Shadow(0, 8, 24, 0, k.Shadow).Label("Semantic zoom").Children(func() {
			ui.Box(c).Size(34, 34).Radius(17).Background(k.Paper).Border(1.5, k.Rule).Padding(0, 0, 3, 0).AlignItems(ui.Center).Justify(ui.Center).
				Opacity(0.45).Label("Zoom out").Disabled(true).Children(func() {
				ui.Text(c, "‹").Font(Serif).FontSize(20).FontWeight(600).LineHeight(1).TextColor(k.Ink)
			})
			ui.Row(c).Width(380).Height(28).Gap(2).AlignItems(ui.Center).Children(func() {
				word("devices", true, true, nil)
				word("workspaces", false, front != nil && !busy, go_(""))
				// bar-groups.css · .zv-groups: twice a stop's share, 6 in, a hair ring 1 outside.
				ui.Row(c).Height(28).Grow(2).Gap(2).Margin(0, 0, 0, 6).AlignItems(ui.Center).Label("Artifacts or agents").Children(func() {
					ui.Box(c).Absolute().Left(-2).Top(-2).Right(-2).Bottom(-2).Radius(999).Border(1, k.Hair2).PassThrough()
					word("artifacts", false, hasWorkspace && !busy, go_("items"))
					word("agents", false, hasWorkspace && !busy, go_("agents"))
				})
			})
		})
	})
}
