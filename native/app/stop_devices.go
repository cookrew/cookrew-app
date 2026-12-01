package app

import (
	"fmt"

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
	// Every frame is the size this machine's screen gives (machineFrameOf).
	local := s.Machines[0]
	var ids []string
	if local.Snapshot != nil {
		for _, ws := range local.Snapshot.Workspaces {
			ids = append(ids, ws.ID)
		}
	}
	d := zoom.DeviceOf(ids, false, zoom.DefaultScreenAspect, zoom.ScreenCols(len(ids), zoom.DefaultScreenAspect), 0, 0)
	fw, fh := zoom.MachineFrameOf(d.Screen, false)
	place := zoom.MachinesAt(len(s.Machines)-1, fw, fh, false)
	S := zoom.FitScale(place.Box, w, h)
	K := cam{S, w/2 - S*place.CX, h/2 - S*place.Box.CY}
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
		At(s.machineFrame(c, k, m, K.L(fw), K.L(fh), S, S/0.71929, false).Opacity(dim), x, y).Key("machine-" + m.ID).OnClick(func() {
			if m.Local {
				s.goStop(StopWorkspaces)
			} else if s.OpenMachine != nil {
				s.OpenMachine(m.ID)
			}
		})
		At(s.machineCaption(c, k, m, K), x+1, y+float64(K.L(fh))+K.S*44.4)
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
	screen := func() { s.machineScreen(c, k, m, u) }
	box := ui.Box(c).Size(w, h)
	if dc {
		// zoom.css at its own units: the lid (.zv-machine), its screen (::before, inset 10 with a hair
		// ring), the deck 9% wider each side (.zv-machine-deck) and its lip, open at the top (::after).
		return box.Children(func() {
			pw := w - L(4)
			dw := pw * 1.18
			ui.Box(c).Absolute().Left(L(2)-pw*0.09).Top(h+L(8)).Size(dw, L(16)).Radius(L(3), L(3), L(12), L(12)).
				Border(L(2), k.Ink).Background(k.Paper)
			nw := (dw - L(4)) * 0.16
			ui.Box(c).Absolute().Left(w/2-nw/2).Top(h+L(8)).Size(nw, L(5)).Radius(0, 0, L(6), L(6)).Border(L(2), k.Ink).Background(k.Paper2)
			ui.Box(c).Absolute().Left(w/2-nw/2+L(2)).Top(h+L(8)).Size(nw-L(4), L(2)).Background(k.Paper2)
			ui.Box(c).Absolute().Left(0).Top(0).Size(w, h).Radius(L(14)).Border(L(2), k.Ink).Background(k.Paper2).Shadow(0, L(10), L(30), 0, k.Shadow)
			ui.Column(c).Absolute().Left(L(12)).Top(L(12)).Size(w-L(24), h-L(24)).Radius(L(6)).Background(k.Paper).
				InsetShadow(0, 0, 0, L(1), k.Hair).Padding(u(12), u(14)).Gap(u(10.4)).Clip().Children(func() {
				if !blank {
					screen()
				}
			})
			s.machineSay(c, k, m, say, w, L, blank, dc)
		})
	}
	return box.Children(func() {
		// The deck under the lid: wider, its thumb notch in the middle.
		ui.Box(c).Absolute().Left(-L(54)).Top(h+L(7.9)).Size(w+L(108), L(16)).Radius(L(3), L(3), L(12), L(12)).
			Border(L(2), k.Ink).Background(k.Paper).Children(func() {
			ui.Box(c).Absolute().Left(w/2+L(54)-L(43)).Top(0).Size(L(86), L(4)).Radius(0, 0, L(3), L(3)).Border(L(1.4), k.Ink).Background(k.Paper)
		})
		ui.Box(c).Size(w, h).Radius(L(14)).Border(L(2), k.Ink).Background(k.Paper2).Padding(u(8.7)).Children(func() {
			ui.Column(c).Fill().Radius(u(6)).Background(k.Paper).Padding(u(12), u(14)).Gap(u(10.4)).Clip().
				InsetShadow(0, 0, u(2), 0, k.Hair2).Children(func() {
				if blank {
					return
				}
				screen()
			})
		})
		s.machineSay(c, k, m, say, w, L, blank, dc)
	})
}

// machineScreen is a lit machine's screen (DevicesAgents.tsx), its px times U.
func (s *Store) machineScreen(c *ui.Context, k Ink, m *Machine, u func(float64) float32) {
	{
		{
			{
				ui.Row(c).Height(u(20.4)).Gap(u(10)).AlignItems(ui.Baseline).Children(func() {
					ui.Text(c, m.Snapshot.Machine.Name).Font(Serif).FontSize(u(17)).FontWeight(600).TextColor(k.Ink).NoWrap()
					ui.Text(c, Caps(plural(len(m.Snapshot.Workspaces), "workspace"))).Font(Mono).FontSize(u(10)).LetterSpacing(u(1)).TextColor(k.InkSoft).NoWrap()
				})
				ui.Row(c).Gap(u(18)).Children(func() {
					for _, ws := range m.Snapshot.Workspaces {
						ui.Column(c).Gap(u(6)).Children(func() {
							ui.Row(c).Height(u(18.7)).Gap(u(6)).AlignItems(ui.Center).Children(func() {
								ui.Text(c, ws.Name).Font(Serif).FontSize(u(15)).FontWeight(600).TextColor(k.Ink).NoWrap()
								waiting := 0
								for _, a := range ws.Agents {
									if a.Phase == "waiting" {
										waiting++
									}
								}
								if waiting > 0 {
									ui.Text(c, fmt.Sprint(waiting)).Font(Mono).FontSize(u(11)).FontWeight(600).TextColor(k.Card).
										Size(u(18), u(18)).TextAlign(ui.Center).LineHeight(1.6).Radius(u(9)).Background(k.Wait)
								}
							})
							ui.Row(c).Gap(u(6)).Children(func() {
								if len(ws.Agents) == 0 {
									// devices-agents.css · .da-none
									ui.Text(c, "no agents").Font(Mono).FontSize(u(11)).Italic().LineHeight(36.0 / 11).TextColor(k.Muted).NoWrap()
								}
								for _, a := range ByStatus(ws.Agents) {
									// A face opens its card, read from that machine (m17_remote_pick.go).
									if m.Local {
										Avatar(c, FaceOf(a.ID, a.Harness, InkStatus(a.Phase), a.Orch, weightFor(u(36))), u(36))
										continue
									}
									ag, wsID, mid := a, ws.ID, m.ID
									el := ui.Box(c).Size(u(36), u(36)).Radius(u(18)).Key("dv-face-" + ag.ID).
										Label(ag.Name + ", " + StatusWord(InkStatus(ag.Phase)) + ", on " + m.nameOf())
									el.OnClick(func() { s.m17OpenRemote(mid, wsID, ag.ID, s.m17.face[ag.ID], s.m17.faceSeen[ag.ID]) })
									el.Draw(func(_ *ui.Painter, r ui.Rect) {
										s.m17.face[ag.ID] = rect{float64(r.X), float64(r.Y) - HeaderH, float64(r.W), float64(r.H)}
										s.m17.faceSeen[ag.ID] = true
									})
									el.Children(func() { Avatar(c, FaceOf(ag.ID, ag.Harness, InkStatus(ag.Phase), ag.Orch, weightFor(u(36))), u(36)) })
								}
							})
						})
					}
				})
			}
		}
	}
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
		ui.Text(c, say).Font(Mono).FontSize(size).LineHeight(1.4).TextColor(ink).TextAlign(ui.Center).Wrap().MaxWidth(w - 2*L(10) - 2*pad)
	})
}

// machineCaption is a machine's name, what it holds and its gauges
// (zoom.css · .zv-machine-label, .zv-gauge), in scene units through the camera.
func (s *Store) machineCaption(c *ui.Context, k Ink, m *Machine, K cam) ui.Element {
	L := func(v float64) float32 { return K.L(v) }
	return ui.Column(c).Children(func() {
		name, nws, nag := m.nameOf(), len(m.Listed), 0
		if m.Snapshot != nil {
			nws = len(m.Snapshot.Workspaces)
			for _, ws := range m.Snapshot.Workspaces {
				nag += len(ws.Agents)
			}
		}
		ui.Text(c, name).Font(Serif).FontSize(L(18)).FontWeight(600).LineHeight(1.1).TextColor(k.Ink).NoWrap()
		words := plural(nws, "workspace")
		if m.Snapshot != nil {
			words += " · " + plural(nag, "agent")
		}
		if m.Caption != "" {
			words = m.Caption
		}
		ui.Text(c, words).Font(Mono).FontSize(L(11)).LetterSpacing(L(0.44)).
			LineHeight(1.2).TextColor(k.InkSoft).NoWrap().MarginY(L(5))
		g := m.Gauges
		if g == nil && m.NoReading {
			// gauge-row.tsx · null: one muted line (gauges.css · .zv-gauge-line .zv-gauges-none).
			ui.Text(c, "no reading").Font(Mono).FontSize(L(12)).LineHeight(1.25).TextColor(k.Muted).NoWrap().Margin(L(4), 0, 0, 0)
		}
		if g == nil {
			return
		}
		gauge := func(label, value, sub string, frac float64, none bool) {
			ui.Column(c).Children(func() {
				ui.Text(c, label).Font(Mono).FontSize(L(10)).LetterSpacing(L(0.8)).LineHeight(1.25).TextColor(k.Muted).NoWrap()
				ui.Text(c, value).Font(Mono).FontSize(L(12)).LineHeight(1.25).TextColor(k.Ink).NoWrap()
				if sub != "" {
					ui.Text(c, sub).Font(Mono).FontSize(L(12)).LineHeight(1.25).TextColor(k.InkSoft).NoWrap()
				}
				if !none {
					ui.Box(c).FillWidth().Height(L(3)).Background(k.Hair2).MarginY(L(2)).Children(func() {
						ui.Box(c).Absolute().Left(0).Top(0).Bottom(0).WidthPercent(f32(100 * min(1, max(0, frac)))).Background(k.InkSoft)
					})
				}
			})
		}
		ui.Row(c).Gap(L(18)).AlignItems(ui.Start).Children(func() {
			if g.CPUPercent != nil {
				gauge("CPU", fmt.Sprintf("%.0f%%", *g.CPUPercent), "", *g.CPUPercent/100, false)
			}
			if mem := g.Memory; mem != nil {
				gauge("MEM", fmt.Sprintf("%s/%.0f GB", gb(mem.UsedBytes), mem.TotalBytes/(1<<30)), fmt.Sprintf("swap %.0f GB", mem.SwapUsedBytes/(1<<30)), mem.UsedBytes/mem.TotalBytes, false)
			}
			if disk := g.Disk; disk != nil {
				gauge("DISK", sizeFree(disk.FreeBytes), "", 1-disk.FreeBytes/disk.TotalBytes, false)
			}
			if g.GPUAbsent || g.GPUPercent == nil {
				gauge("GPU", "none", "", 0, true)
			} else {
				gauge("GPU", fmt.Sprintf("%.0f%%", *g.GPUPercent), "", *g.GPUPercent/100, false)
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
