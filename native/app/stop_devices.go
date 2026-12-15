package app

import (
	"fmt"
	"math"

	"github.com/cookrew/cookrew-app/native/app/zoom"
	"github.com/egoist/mygo/ui"
)

// stopDevices is every machine (v = −2): each in its frame, its workspaces
// on its screen, its name and gauges under it (MachineFrame.tsx,
// MachineGauges.tsx). This machine first, then the account's others.
func (s *Store) stopDevices(c *ui.Context, k Ink, w, h float64) {
	if len(s.Machines) == 0 {
		return
	}
	// A card up: a press on the paper beside the machines only closes it (devices_hands.go).
	s.m17.ensure()
	s.dv.ensure()
	s.dvBackground(c, w, h)
	// Every frame is the size this machine's screen gives (machineFrameOf).
	local := s.Machines[0]
	var ids []string
	if local.Snapshot != nil {
		for _, ws := range local.Snapshot.Workspaces {
			ids = append(ids, ws.ID)
		}
	}
	narrow := p6Narrow(w)
	d := zoom.DeviceOf(ids, narrow, zoom.DefaultScreenAspect, zoom.ScreenCols(len(ids), zoom.DefaultScreenAspect), 0, 0)
	fw, fh := zoom.MachineFrameOf(d.Screen, narrow)
	// The orders on their way and the new device's tile stand in the row after the machines
	// (ZoomView.tsx · devicePlaces = machinesAt(others + extras)); the camera frames that row, and a
	// screen's words are a card's px over its fit (agentK) — one layout for all three.
	panel, pending, extras := s.deviceExtras()
	place := zoom.MachinesAt(len(s.Machines)-1+extras, fw, fh, narrow)
	S := zoom.FitScale(place.Box, w, h)
	K := cam{S, w/2 - S*place.CX, h/2 - S*place.Box.CY}
	// A screen's words: a workspace card's px as big on screen as on the workspaces stop
	// (ZoomView.tsx · agentK = tileK / fitScale(devicesBox), drawn under that same camera: tileK).
	U := deviceCam(s.m15Device(w, h), w, h).S * zoom.SWS * zoom.TileW / zoom.TileDrawnW
	s.p6.pinDevices = narrow
	if narrow {
		cols := zoom.ScreenGridCols(w, h, true, zoom.DefaultTileSize)
		grid := zoom.DeviceOf(ids, true, zoom.DefaultScreenAspect, 0, zoom.DefaultTileSize, cols)
		if !grid.Fill {
			grid = zoom.DeviceOf(ids, true, zoom.DefaultScreenAspect, 0, zoom.DefaultTileSize, 0)
		}
		U = p6PhoneDeviceCam(grid, w, h).S * zoom.SWS * zoom.TileW / zoom.TileDrawnW
	}
	for i := range s.Machines {
		m := &s.Machines[i]
		p := zoom.Pos{}
		if i > 0 {
			p = place.At[i-1]
		}
		x, y := K.X(p.X-fw/2), K.Y(p.Y-fh/2)
		dim := float32(1)
		if !m.Local && !m.Online {
			dim = 0.55 // zoom.css · .zv-other.off
		}
		At(s.machineFrame(c, k, m, K.L(fw), K.L(fh), S, U, false).Opacity(dim).Translate(unsnap(x), unsnap(y)), x, y).Key("machine-" + m.ID).OnClick(func() {
			// With a card up, a press on a frame only closes it (ShelfCard.tsx · useOutsidePress).
			if s.dvPressOutside() {
				return
			}
			if m.Local {
				s.goStop(StopWorkspaces)
			} else if s.OpenMachine != nil || m.Online {
				s.enterMachine(m.ID)
			}
		})
		// The label and, after it in the label's grid, the machine's room (MachineRoomRow, p6_rooms_devices.go).
		At(s.machineCaption(c, k, m, K), x+1, y+float64(K.L(fh))+K.S*44.4)
		s.p6MachineRoomAvatars(c, k, m, x+1, y+float64(K.L(fh))+K.S*(44.4+102), float32(K.S))
	}
	// ZoomView.tsx · .zv-device-extra: each where the row puts it, after the account's machines.
	if extras > 0 {
		at := func(n int) (float64, float64) {
			q := place.At[min(n, len(place.At)-1)]
			return K.X(q.X - fw/2), K.Y(q.Y - fh/2)
		}
		others := len(s.Machines) - 1
		for i, o := range pending {
			x, y := at(others + i)
			At(s.pendingTile(c, k, panel, o, K, fw, fh), x, y)
		}
		x, y := at(others + len(pending))
		At(s.newDeviceTile(c, k, K, fw, fh, true), x, y)
	}
}

// machineFrame is a laptop (zoom.css · .zv-machine, .zv-machine-deck,
// DevicesAgents.tsx on its screen). The lid and the deck are in scene units
// (S); the screen's words and faces are a workspace card's px times U
// (MachineFrame.tsx · agentK): the desktop's were measured at its reference
// camera (U = S/0.7193 at 1180×711), the console's are 1:1 on screen
// (DevicesCanvas.tsx · agentK = 1/s). One that cannot be read has a blank
// screen and says the one thing to do over it (.zv-om-say; on the console's
// canvas at one size on screen, devices-canvas.css).
func (s *Store) machineFrame(c *ui.Context, k Ink, m *Machine, w, h float32, S, U float64, dc bool) ui.Element {
	L := func(v float64) float32 { return float32(v * S) }
	u := func(px float64) float32 { return float32(px * U) }
	say := m.Says()
	blank := say != "" || m.Snapshot == nil
	// What its screen shows (DevicesAgents.tsx): its name and count, each workspace with its faces.
	// inner is the screen's room for a workspace, inside its bezel and its list's padding (.da-ws: max-width 100%).
	screen := func(inner float32) func() { return func() { s.machineScreen(c, k, m, u, inner) } }
	box := ui.Box(c).Size(w, h)
	// POI's computer is the machine itself: a beige CRT, its navy screen in a 1px bezel, one
	// gold power light. Same box, same screen room, so every press lands where it did.
	if k.machineBar() {
		return s.machineCRT(c, k, m, w, h, L, u, dc, say, blank)
	}
	if dc {
		// zoom.css at its own units: the lid (.zv-machine), its screen (::before, inset 10 with a hair
		// ring), the deck 9% wider each side (.zv-machine-deck) and its lip, open at the top (::after).
		return box.Children(func() {
			pw := w - L(4)
			dw := pw * 1.18
			ui.Box(c).Absolute().Left(L(2)-pw*0.09).Top(h+L(8)).Size(dw, L(16)).Radius(k.R(L(3)), k.R(L(3)), k.R(L(12)), k.R(L(12))).
				Border(L(2), k.Ink).Background(k.Paper)
			nw := (dw - L(4)) * 0.16
			ui.Box(c).Absolute().Left(w/2-nw/2).Top(h+L(8)).Size(nw, L(5)).Radius(0, 0, k.R(L(6)), k.R(L(6))).Border(L(2), k.Ink).Background(k.Paper2)
			ui.Box(c).Absolute().Left(w/2-nw/2+L(2)).Top(h+L(8)).Size(nw-L(4), L(2)).Background(k.Paper2)
			ui.Box(c).Absolute().Left(0).Top(0).Size(w, h).Radius(k.R(L(14))).Border(L(2), k.Ink).Background(k.Paper2).Shadow(0, L(10), L(30), 0, k.shadow(k.Shadow))
			ui.Box(c).Absolute().Left(L(12)).Top(L(12)).Size(w-L(24), h-L(24)).Radius(k.R(L(6))).Background(k.Paper).
				InsetShadow(0, 0, 0, L(1), k.Hair).Clip().Children(func() {
				if !blank {
					s.machineScroll(c, m, u(12), u(14), u(12), u(10.4), screen(w-L(24)-2*u(14)))
				}
			})
			s.machineSay(c, k, m, say, w, L, blank, dc)
		})
	}
	return box.Children(func() {
		// The deck under the lid: 9% of the lid wider each side (zoom.css ·
		// .zv-machine-deck: left/right −9% of its padding box), its thumb notch in the middle.
		side := (w - L(4)) * 0.09
		ui.Box(c).Absolute().Left(-side).Top(h+L(7.9)).Size(w+2*side, L(16)).Radius(k.R(L(3)), k.R(L(3)), k.R(L(12)), k.R(L(12))).
			Border(L(2), k.Ink).Background(k.Paper)
		// The lip a lid lifts by (.zv-machine-deck::after): 16% of the deck, 5 high from 2 above its
		// top edge, ruled at its sides and foot only, the second paper inside.
		nw := (w + 2*side - L(4)) * 0.16
		ui.Box(c).Absolute().Left(w/2-nw/2).Top(h+L(7.9)).Size(nw, L(5)).Radius(0, 0, k.R(L(6)), k.R(L(6))).Border(L(2), k.Ink).Background(k.Paper2)
		ui.Box(c).Absolute().Left(w/2-nw/2+L(2)).Top(h+L(7.9)).Size(nw-L(4), L(2)).Background(k.Paper2)
		ui.Box(c).Size(w, h).Radius(k.R(L(14))).Border(L(2), k.Ink).Background(k.Paper2).Shadow(0, L(10), L(30), 0, k.shadow(k.Shadow)).Padding(L(12.1)).Children(func() { // the screen's inset, in scene units (DevicesAgents.tsx · SCREEN_INSET + the rule)
			// .da-scroll's 12/14 in; MyGo sets the screen's serif 2px lower than Chrome: lifted.
			ui.Box(c).Fill().Radius(k.R(L(6))).Background(k.Paper).Clip().
				InsetShadow(0, 0, 0, L(1), k.Hair).Children(func() { // .zv-machine::before: radius 6, a hair ring
				if blank {
					return
				}
				s.machineScroll(c, m, u(12)-2, u(14), u(12)+2, u(10.4), screen(w-2*L(12.1)-2*u(14)))
			})
		})
		s.machineSay(c, k, m, say, w, L, blank, dc)
	})
}

// machineScreen is a lit machine's screen (DevicesAgents.tsx), its px times U.
func (s *Store) machineScreen(c *ui.Context, k Ink, m *Machine, u func(float64) float32, inner float32) {
	// .da-title: its serif sits lower again in MyGo than the list's: lifted, the room kept.
	// A long name is cut with an ellipsis and the count kept (owner 12-09, S24: "MacBook Pro · TenonW").
	ui.Row(c).MaxWidth(inner).Height(u(20.4)).Margin(-3, 0, 3, 0).Gap(u(10)).AlignItems(ui.Baseline).Children(func() {
		ui.Text(c, m.Snapshot.Machine.Name).Font(k.face()).FontSize(u(17)).FontWeight(600).TextColor(k.Ink).SingleLine().Shrink(1).MinWidth(0)
		ui.Text(c, k.caps(plural(len(m.Snapshot.Workspaces), "workspace"))).Font(k.mono()).FontSize(u(10)).LetterSpacing(k.track(u(1))).TextColor(k.InkSoft).NoWrap().Shrink(0)
	})
	// devices-agents.css · .da-list: side by side as their faces allow, wrapping (gap 12 18);
	// a workspace no wider than the screen (.da-ws: max-width 100%), its faces wrapping in it.
	ui.Row(c).FillWidth().Wrap().GapX(u(18)).GapY(u(12)).AlignItems(ui.Start).Children(func() {
		for i := range m.Snapshot.Workspaces {
			ws := &m.Snapshot.Workspaces[i]
			ui.Column(c).Gap(u(6)).MaxWidth(max(1, inner)).Children(func() {
				waiting := 0
				for _, a := range ws.Agents {
					if a.Phase == "waiting" {
						waiting++
					}
				}
				// .da-ws-name: a press goes into the workspace (this machine's crew, or into the other machine).
				name := ui.Row(c).Height(u(18.7)).Gap(u(6)).AlignItems(ui.Center).Key("dv-ws-" + m.ID + "-" + ws.ID).
					Label("Open " + ws.Name).Cursor(ui.CursorPointer).Children(func() {
					ui.Text(c, ws.Name).Font(k.face()).FontSize(u(15)).FontWeight(600).TextColor(k.Ink).NoWrap()
					if waiting > 0 {
						ui.Text(c, fmt.Sprint(waiting)).Font(k.mono()).FontSize(u(11)).FontWeight(600).TextColor(k.OnWait).
							Size(u(18), u(18)).TextAlign(ui.Center).LineHeight(1.6).Radius(k.R(u(9))).Background(k.WaitFill)
					}
				})
				wsID, mid, local := ws.ID, m.ID, m.Local
				name.OnClick(func() {
					s.dvClose()
					if local {
						s.openCrew(wsID)
						return
					}
					s.enterMachine(mid)
				})
				// .da-faces: wrapping, 6 apart.
				ui.Row(c).Wrap().GapX(u(6)).GapY(u(6)).Children(func() {
					if len(ws.Agents) == 0 {
						// devices-agents.css · .da-none
						ui.Text(c, "no agents").Font(k.mono()).FontSize(u(11)).Italic().LineHeight(36.0 / 11).TextColor(k.Muted).NoWrap()
					}
					for _, a := range ByStatus(ws.Agents) {
						// A face pops its card; this machine's from its feed, another's read from it (devices_hands.go).
						s.dvFace(c, m, ws, a, u(36))
					}
				})
			})
		}
	})
}

// machineScroll is a screen's list (devices-agents.css · .da-scroll): it
// scrolls inside the frame when the faces are more than the screen holds, by
// the wheel, a touchpad or a finger, each machine keeping its place.
func (s *Store) machineScroll(c *ui.Context, m *Machine, top, side, bottom, gap float32, screen func()) {
	ui.Scroll(c).Fill().TrackScroll(s.dv.scrollOf(m.ID)).Key("dv-scroll-" + m.ID).Label(m.nameOf() + "'s agents").Children(func() {
		ui.Column(c).FillWidth().Padding(top, side, bottom, side).Gap(gap).Children(screen)
	})
}

// machineSay is what a machine that cannot be read says over its blank screen
// (zoom.css · .zv-om-say: inset 10 over the frame, centred, the seal's ink,
// muted when off its line; devices-canvas.css: on the console's canvas at one
// size on screen).
func (s *Store) machineSay(c *ui.Context, k Ink, m *Machine, say string, w float32, L func(float64) float32, blank, dc bool) {
	if !blank {
		return
	}
	ink, size, pad := k.SealText, L(13), L(24)
	if !m.Online {
		ink = k.Muted
	}
	if dc {
		size, pad = 12, 12
	}
	ui.Box(c).Absolute().Left(L(10)).Top(L(10)).Right(L(10)).Bottom(L(10)).Padding(0, pad).AlignItems(ui.Center).Justify(ui.Center).
		PassThrough().Children(func() {
		// At most four lines, as the renderer clamps them (zoom.css · .zv-om-say-text): never over the name below.
		ui.Text(c, say).Font(k.mono()).FontSize(size).LineHeight(1.4).TextColor(ink).TextAlign(ui.Center).Wrap().MaxLines(4).MaxWidth(w - 2*L(10) - 2*pad)
	})
}

// machineCaption is a machine's name, what it holds and its gauges
// (zoom.css · .zv-machine-label, .zv-gauge), in scene units through the camera.
func (s *Store) machineCaption(c *ui.Context, k Ink, m *Machine, K cam) ui.Element {
	L := func(v float64) float32 { return K.L(v) }
	if s.p6.phoneCaption && K.S < 14.0/18 {
		// On a phone the camera's scale drew the name at 6 px and the gauges below reading:
		// the whole caption is kept at no less than the name at 14 (owner 12-09, S24).
		sc := 14.0 / 18
		L = func(v float64) float32 { return float32(v * sc) }
	}
	// A phone holds the name at title and the rest at caption on screen, whatever
	// the camera (phone-type.css · .zv-machine-label b, small, .zv-gauge-line); the
	// gauges' own labels, bars and gaps are the line's px, and scale with it.
	nameSz, wordsSz, valueSz := L(18), L(11), L(12)
	// The desktop caption is a grid in the renderer. MyGo's text boxes push
	// its small line and the gauges down when stacked in a column. Correct
	// their starts in scene units so the offsets follow the devices camera.
	// Phone and console captions have their own offsets.
	var lift, wordsLift, rowLift float32
	if !s.p6.pinDevices && !s.p6.consoleCaption {
		wordsLift = L(7)
		rowLift = L(2)
	}
	if s.p6.pinDevices {
		nameSz, wordsSz, valueSz = 14, 10, 10
		lift, wordsLift, rowLift = 3, 2, 1
	}
	if s.p6.consoleCaption {
		lift, wordsLift = 2, 2
	}
	return ui.Column(c).Margin(-lift, 0, 0, 0).Children(func() {
		// The label's last row: SHARE (MachineRoomRow, p6_rooms_devices.go; its avatars beside, at the
		// stage's own level). Not on the console's canvas.
		if !s.p6.consoleCaption {
			defer s.p6MachineShare(c, k, m, L(1))
		}
		name, nws, nag := m.nameOf(), len(m.Listed), 0
		if m.Snapshot != nil {
			nws = len(m.Snapshot.Workspaces)
			for _, ws := range m.Snapshot.Workspaces {
				nag += len(ws.Agents)
			}
		}
		// Iowan sits three pixels low in MyGo's line box at 18 px (measured on the devices stop against the
		// renderer's 536, and again in p8-desk-tiles): lifted, the box kept, as the serif text elsewhere is.
		nameT := ui.Text(c, name).Font(k.face()).FontSize(nameSz).FontWeight(600).LineHeight(1.1).TextColor(k.Ink).Translate(0, -3)
		if room := s.p6.captionW; s.p6.phoneCaption && room > 0 {
			// Inside the screen on a phone (owner 12-09, S24: the name ran to the edge, "1 agent" past it).
			nameT.SingleLine().MaxWidth(room)
		} else {
			nameT.NoWrap()
		}
		words := plural(nws, "workspace")
		if m.Snapshot != nil {
			words += " · " + plural(nag, "agent")
		}
		if m.Caption != "" {
			words = m.Caption
		}
		wordsT := ui.Text(c, words).Font(k.mono()).FontSize(wordsSz).LetterSpacing(k.track(wordsSz*0.04)).
			LineHeight(1.2).TextColor(k.InkSoft).Margin(L(5)-wordsLift, 0, L(5), 0)
		if room := s.p6.captionW; s.p6.phoneCaption && room > 0 {
			wordsT.SingleLine().MaxWidth(room)
		} else {
			wordsT.NoWrap()
		}
		g := m.Gauges
		if g == nil && m.NoReading {
			// gauge-row.tsx · null: one muted line (gauges.css · .zv-gauge-line .zv-gauges-none).
			ui.Text(c, "no reading").Font(k.mono()).FontSize(L(12)).LineHeight(1.25).TextColor(k.Muted).NoWrap().Margin(L(4), 0, 0, 0)
		}
		// One cell (gauge-row.tsx · Cell; gauges.css · .zv-gauge): a grid of its
		// label, value, sub and track, 2 apart, stretched to the line's tallest
		// cell: what is left over goes to each of its rows alike, each row's
		// words at its top (the auto tracks of a grid taller than they are).
		// The cells are the renderer's (p2_gauges.go): its words, its tones, a
		// cell with no number and no bar; before the first answer, four waiting ones.
		var cells []p2GaugeCell
		switch {
		case g != nil:
			cells = p2GaugeCells(g)
		case m.GaugesWaiting:
			cells = p2GaugeWaiting
		default:
			return
		}
		waiting := g == nil
		labelH, lineH, trackH, gap := L(12.5), valueSz*1.25, L(3), L(2)
		rowsOf := func(ce p2GaugeCell) []float32 {
			rows := []float32{labelH, lineH}
			if ce.Sub != "" {
				rows = append(rows, lineH)
			}
			if ce.Share >= 0 {
				rows = append(rows, trackH)
			}
			return rows
		}
		heightOf := func(rows []float32) float32 {
			h := gap * float32(len(rows)-1)
			for _, r := range rows {
				h += r
			}
			return h
		}
		tall := float32(0)
		for _, ce := range cells {
			tall = max(tall, heightOf(rowsOf(ce)))
		}
		gauge := func(ce p2GaugeCell) {
			rows := rowsOf(ce)
			extra := (tall - heightOf(rows)) / float32(len(rows))
			ui.Column(c).Gap(gap).Children(func() {
				ui.Text(c, ce.Label).Font(k.mono()).FontSize(L(10)).LetterSpacing(k.track(L(0.8))).LineHeight(1.25).TextColor(k.Muted).NoWrap().Padding(0, 0, extra, 0)
				// gauges.css: warn in the seal's text, hot in the waiting red at 600; no number muted; waiting dim.
				valueCol, subCol, fill, weight := k.Ink, k.InkSoft, k.InkSoft, 400
				switch ce.Tone {
				case "warn":
					valueCol, subCol, fill = k.SealText, k.SealText, k.Seal
				case "hot":
					valueCol, subCol, fill, weight = k.Wait, k.Wait, k.Wait, 600
				}
				if ce.numberless() {
					valueCol = k.Muted
				}
				if waiting {
					valueCol = k.Dim
				}
				ui.Text(c, ce.Value).Font(k.mono()).FontSize(valueSz).FontWeight(weight).LineHeight(1.25).TextColor(valueCol).NoWrap().Padding(0, 0, extra, 0)
				if ce.Sub != "" {
					ui.Text(c, ce.Sub).Font(k.mono()).FontSize(valueSz).FontWeight(weight).LineHeight(1.25).TextColor(subCol).NoWrap().Padding(0, 0, extra, 0)
				}
				if ce.Share >= 0 {
					ui.Box(c).FillWidth().Height(trackH + extra).Children(func() {
						ui.Box(c).FillWidth().Height(trackH).Radius(k.R(L(2))).Background(k.Hair2).Clip().Children(func() {
							ui.Box(c).Absolute().Left(0).Top(0).Bottom(0).WidthPercent(f32(100 * min(1, max(0, ce.Share)))).Background(fill)
						})
					})
				}
			})
		}
		ui.Row(c).Gap(L(18)).AlignItems(ui.Start).Margin(L(4)-rowLift, 0, 0, 0).Children(func() {
			for _, ce := range cells {
				gauge(ce)
			}
		})
	})
}

func gb(b float64) string {
	v := b / (1 << 30)
	if v == float64(int(v)) {
		return fmt.Sprintf("%.0f", v)
	}
	return fmt.Sprintf("%.1f", v)
}

func sizeFree(b float64) string {
	if b >= 1e12 {
		return fmt.Sprintf("%.1f TB free", b/1e12)
	}
	return fmt.Sprintf("%.0f GB free", b/1e9)
}

// unsnap is what MyGo's whole-pixel layout takes off a place (at ×1): given back as a
// translation, the frame's edges fall on the same fractions of a pixel as Chrome's.
func unsnap(v float64) float32 { return float32(v - math.Round(v)) }

// machineCRT is a machine in the POI theme: a CRT case with a navy screen, its name and one
// power light in the bezel's foot, and a two-step stand under it (a desk needs none).
func (s *Store) machineCRT(c *ui.Context, k Ink, m *Machine, w, h float32, L func(float64) float32, u func(float64) float32, dc bool, say string, blank bool) ui.Element {
	mon := k.Monitor()
	inset := L(8)
	screenH := h - 2*inset - L(20)
	return ui.Box(c).Size(w, h).Children(func() {
		if !dc {
			// The stand: a stem and a foot, each one 1px line on the case's paper.
			ui.Box(c).Absolute().Left(w*0.33).Top(h+L(2)).Size(w*0.34, L(9)).Background(k.Paper2).Border(1, k.Ink)
			ui.Box(c).Absolute().Left(w*0.24).Top(h+L(11)).Size(w*0.52, L(4)).Background(k.Paper2).Border(1, k.Ink)
		}
		ui.Box(c).Absolute().Left(0).Top(0).Size(w, h).Background(k.Paper2).Border(1, k.Ink).Children(func() {
			// Its bezel, a step in from the case.
			ui.Box(c).Absolute().Left(L(4)).Top(L(4)).Size(w-L(8), h-L(8)).Background(k.Paper).Border(1, k.Hair2)
			ui.Box(c).Absolute().Left(inset).Top(inset).Size(w-2*inset, screenH).Background(mon.Paper).
				Border(1, mon.Rule).Clip().Children(func() {
				if blank {
					return
				}
				s.machineScroll(c, m, u(8), u(10), u(8), u(10.4), func() {
					s.machineScreen(c, mon, m, u, w-2*inset-2*u(10))
				})
			})
			// The bezel's foot: the machine's name in mono capitals, and the power light.
			ui.Box(c).Absolute().Left(inset).Top(inset+screenH+L(2)).Size(w-2*inset, L(14)).Children(func() {
				ui.Text(c, k.caps(m.nameOf())).Font(k.mono()).FontSize(L(8)).LetterSpacing(k.track(L(0.8))).TextColor(k.InkSoft).NoWrap()
				light := k.Gold
				if !m.Online {
					light = k.Muted
				}
				pill := ui.Box(c).Absolute().Left(w-2*inset-L(10)).Top(L(4)).Size(L(6), L(6)).Background(light)
				_ = pill
			})
		})
		s.machineSay(c, mon, m, say, w, L, blank, dc)
	})
}
