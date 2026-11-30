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
		At(s.machineFrame(c, k, m, K.L(fw), K.L(fh), S), x, y).Key("machine-" + m.ID).OnClick(func() {
			if m.Local {
				s.goStop(StopWorkspaces)
			}
		})
		At(s.machineCaption(c, k, m), x, y+float64(K.L(fh))+K.S*34)
	}
}

// machineFrame is a laptop: the lid with its screen, the base under it.
func (s *Store) machineFrame(c *ui.Context, k Ink, m *Machine, w, h float32, S float64) ui.Element {
	return ui.Box(c).Size(w, h+16).Children(func() {
		ui.Box(c).Size(w, h).Radius(9).Border(1.5, k.Ink).Background(k.Card).Padding(8).Children(func() {
			ui.Column(c).Fill().Radius(2).Background(k.Paper).Padding(20).Gap(10).Clip().Children(func() {
				if m.Snapshot == nil {
					ui.Text(c, "offline").Font(Mono).FontSize(11).Italic().TextColor(k.Muted)
					return
				}
				ui.Row(c).Gap(10).AlignItems(ui.Baseline).Children(func() {
					ui.Text(c, m.Snapshot.Machine.Name).Font(Serif).FontSize(17).FontWeight(600).TextColor(k.Ink).NoWrap()
					ui.Text(c, Caps(plural(len(m.Snapshot.Workspaces), "workspace"))).Font(Mono).FontSize(9).LetterSpacing(1).TextColor(k.InkSoft).NoWrap()
				})
				ui.Row(c).Gap(24).Children(func() {
					for _, ws := range m.Snapshot.Workspaces {
						ui.Column(c).Gap(6).Children(func() {
							ui.Row(c).Gap(6).AlignItems(ui.Center).Children(func() {
								ui.Text(c, ws.Name).Font(Serif).FontSize(15).FontWeight(600).TextColor(k.Ink).NoWrap()
								waiting := 0
								for _, a := range ws.Agents {
									if a.Phase == "waiting" {
										waiting++
									}
								}
								if waiting > 0 {
									ui.Text(c, fmt.Sprint(waiting)).Font(Mono).FontSize(9).FontWeight(700).TextColor(k.Card).
										Size(16, 16).TextAlign(ui.Center).LineHeight(1.7).Radius(8).Background(k.Wait)
								}
							})
							ui.Row(c).Gap(8).Children(func() {
								for _, a := range ws.Agents {
									Avatar(c, FaceOf(a.Harness, InkStatus(a.Phase), a.Orch), 34)
								}
							})
						})
					}
				})
			})
		})
		// The base: a slab wider than the lid, with the thumb notch.
		ui.Box(c).Absolute().Left(-w*0.085).Top(h+6).Size(w*1.17, 9).Radius(0, 0, 5, 5).Border(1.5, k.Ink).Background(k.Card)
		ui.Box(c).Absolute().Left(w/2-43).Top(h+6).Size(86, 4).Radius(0, 0, 3, 3).Border(1, k.Ink)
	})
}

// machineCaption is a machine's name, what it holds and its gauges.
func (s *Store) machineCaption(c *ui.Context, k Ink, m *Machine) ui.Element {
	return ui.Column(c).Gap(3).Children(func() {
		name, nws, nag := m.ID, 0, 0
		if m.Snapshot != nil {
			name = m.Snapshot.Machine.Name
			nws = len(m.Snapshot.Workspaces)
			for _, ws := range m.Snapshot.Workspaces {
				nag += len(ws.Agents)
			}
		}
		ui.Text(c, name).Font(Serif).FontSize(13).FontWeight(600).TextColor(k.Ink).NoWrap()
		ui.Text(c, plural(nws, "workspace")+" · "+plural(nag, "agent")).Font(Mono).FontSize(8).TextColor(k.InkSoft).NoWrap()
		g := m.Gauges
		if g == nil {
			return
		}
		gauge := func(label, value, sub string, frac float64, none bool) {
			ui.Column(c).Gap(2).Width(52).Children(func() {
				ui.Text(c, label).Font(Mono).FontSize(6.5).TextColor(k.InkSoft)
				ui.Text(c, value).Font(Mono).FontSize(8).TextColor(k.Ink).NoWrap()
				if sub != "" {
					ui.Text(c, sub).Font(Mono).FontSize(8).TextColor(k.Ink).NoWrap()
				}
				if !none {
					ui.Box(c).Size(52, 2).Background(k.Hair2).Children(func() {
						ui.Box(c).Size(52*f32(min(1, max(0, frac))), 2).Background(k.InkSoft)
					})
				}
			})
		}
		ui.Row(c).Gap(14).MarginY(6).Children(func() {
			if g.CPUPercent != nil {
				gauge("CPU", fmt.Sprintf("%.0f%%", *g.CPUPercent), "", *g.CPUPercent/100, false)
			}
			if mem := g.Memory; mem != nil {
				gauge("MEM", fmt.Sprintf("%s/%.0f GB", gb(mem.UsedBytes), mem.TotalBytes/(1<<30)), fmt.Sprintf("swap %.0f GB", mem.SwapUsedBytes/(1<<30)), mem.UsedBytes/mem.TotalBytes, false)
			}
			if disk := g.Disk; disk != nil {
				gauge("DISK", sizeFree(disk.FreeBytes), "", 1-disk.FreeBytes/disk.TotalBytes, false)
			}
			switch {
			case g.GPUAbsent || g.GPUPercent == nil:
				gauge("GPU", "none", "", 0, true)
			default:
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
