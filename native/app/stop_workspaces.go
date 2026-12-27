package app

import (
	"fmt"
	"math"
	"strings"
	"time"

	"github.com/cookrew/cookrew-app/native/app/zoom"
	"github.com/egoist/mygo/ui"
)

// cam maps scene units to the stage (zoom-camera.ts): screen = O + p·S.
type cam struct{ S, Ox, Oy float64 }

func (k cam) X(x float64) float64 { return k.Ox + x*k.S }
func (k cam) Y(y float64) float64 { return k.Oy + y*k.S }
func (k cam) L(v float64) float32 { return float32(v * k.S) }

const deskBar = 72 // the dock's room under a desk's device view (zoom-camera.ts · DESK_BAR)

// deviceCam is zoom-camera.ts · deviceCam for a desk, at rest (no pan).
func deviceCam(d zoom.Device, w, h float64) cam {
	S := min(d.Face, (w-32)/d.Box.W)
	panMax := max(0, 16+d.Box.H*S-(h-deskBar))
	if panMax == 0 {
		return cam{S, w / 2, (h-deskBar)/2 - d.Box.CY*S}
	}
	return cam{S, w / 2, 16 - (d.Box.CY-d.Box.H/2)*S}
}

// stopWorkspaces is the device level (v = −1): this machine's workspaces as
// tiles under its name (WorkspaceTile.tsx, workspace-tile.css).
func (s *Store) stopWorkspaces(c *ui.Context, k Ink, w, h float64) {
	m := s.localMachine()
	if m == nil || m.Snapshot == nil {
		return
	}
	wss := m.Snapshot.Workspaces
	ids := make([]string, len(wss))
	for i, ws := range wss {
		ids[i] = ws.ID
	}
	narrow := p6Narrow(w)
	cols := zoom.ScreenGridCols(w, h, narrow, zoom.DefaultTileSize)
	d := zoom.DeviceOf(ids, narrow, zoom.DefaultScreenAspect, 0, zoom.DefaultTileSize, cols)
	if !d.Fill {
		d = zoom.DeviceOf(ids, narrow, zoom.DefaultScreenAspect, 0, zoom.DefaultTileSize, 0)
	}
	rest := deviceCam(d, w, h)
	if narrow {
		rest = p6PhoneDeviceCam(d, w, h)
	}
	k2 := s.m15Cam(StopWorkspaces, rest)
	tileW, tileH := k2.L(zoom.SWS*zoom.TileW), k2.L(zoom.SWS*d.TileH)
	left := k2.X(d.Left)

	// The machine's name over its tiles.
	if narrow {
		// A phone draws it 1:1 on screen at its own type (zoom-camera.ts · deviceWords:
		// titleK = 1 / cam; phone-type.css · .zv-device-label b 14, span 10), its foot on
		// the line 12 px over the grid (zoom-frame.ts · paint: titleY, TITLE_LIFT_PX),
		// 12 between the name and the count.
		// The row stops short of the view tools at the top right (their 12 in, 44 wide, 8 apart):
		// owner 12-09, S24, the screen button sat on "8 WORKSPACES". A long name is cut, the count kept.
		room := float32(max(0, w-left-12-44-8))
		At(ui.Row(c).MaxWidth(room).Gap(12).AlignItems(ui.Baseline).Children(func() {
			ui.Text(c, m.Snapshot.Machine.Name).Font(k.face()).FontSize(14).FontWeight(600).LineHeight(1.1).TextColor(k.Ink).SingleLine().Shrink(1).MinWidth(0)
			ui.Text(c, Caps(plural(len(wss), "workspace"))).Font(Mono).FontSize(10).LetterSpacing(1).TextColor(k.InkSoft).NoWrap().Shrink(0)
		}), left, k2.Y(d.GridTop)-12-15.4-3) // MyGo's line box for Iowan sits 3 below Chrome's
	} else {
		At(ui.Row(c).Gap(10).AlignItems(ui.Baseline).Children(func() {
			ui.Text(c, m.Snapshot.Machine.Name).Font(k.face()).FontSize(22).FontWeight(600).TextColor(k.Ink).NoWrap()
			ui.Text(c, Caps(plural(len(wss), "workspace"))).Font(Mono).FontSize(10).LetterSpacing(1).TextColor(k.InkSoft).NoWrap()
		}), left, k2.Y(d.TitleBottom)-24.2)
	}

	local := s.localID()
	for i := range wss {
		ws := &wss[i]
		at := d.At[ws.ID]
		x, y := k2.X(at.X+zoom.SWS*zoom.TileLeft), k2.Y(at.Y+zoom.SWS*d.TileTop)
		At(s.tile(c, k, ws, tileW, tileH), x, y).Key("tile-" + ws.ID)
		// The keys walk the tiles in the grid's order, each tile's agents as its row draws them (agent_keys.go).
		for _, a := range ByStatus(ws.Agents) {
			s.ak.add(dvSpot{Machine: local, Workspace: ws.ID, Agent: a.ID, Local: true}, rect{x, y, float64(tileW), float64(tileH)})
		}
	}
}

// tile is one workspace: its name and what needs you, its crew's faces and
// their count, and its artifacts' deck with the newest's name.
func (s *Store) tile(c *ui.Context, k Ink, ws *FleetWorkspace, w, h float32) ui.Element {
	// The tile is one 260 wide drawing the camera scales (workspace-tile.css ·
	// .dm-tile): a desk sees it at 260, a phone at its stop's scale (171 at 390).
	// Every size inside is the drawing's, times f; nothing is transformed, so a
	// press lands where it is drawn.
	f := w / zoom.TileDrawnW
	L := func(v float32) float32 { return v * f }
	waiting := 0
	for _, a := range ws.Agents {
		if a.Phase == "waiting" {
			waiting++
		}
	}
	t := s.p6TileOf(ws.ID)
	deck := s.p6TileDeck(ws)
	n := len(deck)
	t.index = min(t.index, max(0, n-1))
	if n == 0 {
		t.open = false
	}
	var front *FleetAttachment
	if n > 0 {
		front = &deck[t.index]
	}
	// itemsDoor: the counts are known and there is something to open.
	itemsDoor := ws.Counts.Browsers+ws.Counts.Notes > 0 || n > 0
	agents := ByStatus(ws.Agents)
	var picked *FleetAgent
	sel := 0
	if t.agentMode {
		for i := range agents {
			if agents[i].ID == t.agent {
				picked, sel = &agents[i], i
			}
		}
		if picked == nil {
			t.agentMode = false
		}
	}
	// The engine's clock (c.Now), which c.After wakes by: the lingers and the flick read it, not the wall's.
	now := c.Now()
	tile := ui.Column(c).Size(w, h).Background(k.GlassCard()).Radius(k.R(L(12))).Clip().
		InsetShadow(0, 0, 0, 1, k.Hair2).Shadow(0, L(1), L(3), 0, k.shadow(k.ShadowSm)).
		ObserveInput(s.p6TileWatch(t))
	tile.Children(func() {
		// Its name: always the crew (owner, 2026-11-28: the name is the workspace).
		tapFeel(ui.Row(c).Height(L(30)).Padding(L(9), L(10), 0, L(10)).Gap(L(6)).AlignItems(ui.Center).Children(func() {
			room := w - L(20)
			if waiting > 0 {
				room -= L(24)
			}
			ui.Text(c, ws.Name).Font(k.face()).FontSize(L(17)).FontWeight(600).LineHeight(1.3).TextColor(k.Ink).SingleLine().Width(room)
			if waiting > 0 {
				ui.Text(c, fmt.Sprint(waiting)).Font(Mono).FontSize(L(10)).FontWeight(700).TextColor(k.OnWait).
					Size(L(18), L(18)).TextAlign(ui.Center).LineHeight(1.8).Radius(k.R(L(9))).Background(k.WaitFill)
			}
		}).Key("tile-name").Label("Open "+ws.Name+" agents").OnClick(func() {
			if t.tapped() {
				s.openCrew(ws.ID)
			}
		}), k.Ink, 0)
		// The crew row: faces from the left (the picked one first, the rest after its card's
		// head), the count's seal on the right; the row itself is the crew.
		row := tapFeel(ui.Box(c).Height(L(52)).FillWidth().Clip().Children(func() {
			for i := range agents {
				a := agents[i]
				d := float32(i - sel)
				if d < -1.5 || d > 14 {
					continue
				}
				x := 12 + d*42
				if t.agentMode {
					x += max(0, min(1, d)) * 176
				}
				op := float32(math.Max(0, math.Min(1, 1-math.Max(0, float64(-d))*1.4)))
				head := At(s.agentFace(c, k, a.ID, a.Harness, InkStatus(a.Phase), a.Orch, L(36), weightFor(36)), float64(L(x)), float64(L(7.5))).
					Opacity(op).Key("head-" + a.ID).Label(a.Name).OnClick(func() { s.p6TileFace(ws, t, a.ID) })
				if s.agentTakesDrops(head, a.ID, a.Name) {
					head.Radius(k.FaceR(L(18))).Border(L(2), k.Gold)
				}
			}
			if picked != nil {
				a := *picked
				// .dm-card-head: its name and its word, beside its face; a press goes to it.
				tapFeel(ui.Column(c).Absolute().Left(L(54)).Top(L(8)).Width(L(160)).Height(L(36)).Justify(ui.Center).Gap(L(1)).
					Key("card-head").Label("Open "+a.Name).OnClick(func() {
					if t.tapped() {
						s.p6OpenAgent(ws.ID, a.ID, false)
					}
				}), k.Ink, 0).Children(func() {
					ui.Text(c, a.Name).Font(k.face()).FontSize(L(13)).FontWeight(600).TextColor(k.Ink).SingleLine().Width(L(160))
					ui.Text(c, Caps(agentWord(a, InkStatus(a.Phase)))).Font(Mono).FontSize(L(9)).LetterSpacing(L(0.9)).TextColor(k.InkSoft).NoWrap()
				})
			}
			ui.Text(c, fmt.Sprint(len(ws.Agents))).Font(k.face()).FontSize(L(11)).FontWeight(600).TextColor(k.OnSeal).
				Size(L(18), L(18)).TextAlign(ui.Center).LineHeight(1.6).Radius(k.R(L(2))).Background(k.SealFill).
				Absolute().Right(L(10)).Top(L(17))
		}).Key("tile-row").OnClick(func() {
			if t.tapped() {
				s.openCrew(ws.ID)
			}
		}), k.Ink, 0)
		// The folder: the fan's room over the pocket (.dm-fan: top 83, bottom 34; the fan
		// itself is drawn over the tile below, so that opened it can rise to the whole tile).
		viewH := h - L(30+52) - 1 - L(34)
		folder := ui.Column(c).FillWidth().Grow(1).BorderWidth(1, 0, 0, 0).BorderColor(k.Rule)
		folder.Children(func() {
			ui.Box(c).FillWidth().Height(viewH).Background(k.Paper2)
			// WorkspaceTile.tsx · dm-pocket: the front sheet's name and its place among them (1/N).
			tapFeel(ui.Row(c).Height(L(34)).FillWidth().Padding(0, L(10)).Gap(L(6)).AlignItems(ui.Center).Background(k.Card).
				Shadow(0, -L(1), L(3), 0, k.shadow(k.ShadowSm)).Key("tile-pocket").Label("Open "+ws.Name+" artifacts").
				OnClick(func() {
					if !t.tapped() || !itemsDoor {
						return
					}
					id := ""
					if front != nil {
						id = front.ID
					}
					s.p6OpenItems(ws.ID, id, false)
				}), k.Ink, 0).Children(func() {
				title := ""
				if front != nil {
					title = front.Title
				}
				// MyGo sets the pocket's serif and mono a pixel under Chrome's: lifted (the card's edge measured equal).
				ui.Text(c, title).Font(k.face()).FontSize(L(12.5)).TextColor(k.Ink).SingleLine().Grow(1).Shrink(1).MinWidth(0).Translate(0, -1)
				// .dm-count.items: the place in muted (its em), then ▭n and ▤n as words, each when there are any.
				ui.Row(c).Gap(L(6)).AlignItems(ui.Center).Translate(0, -1).Children(func() {
					word := func(t string, col ui.Color) {
						ui.Text(c, t).Font(Mono).FontSize(L(11)).LineHeight(1).TextColor(col).NoWrap()
					}
					if n > 0 && !s.fleetShort() {
						word(fmt.Sprintf("%d/%d", t.index+1, n), k.Muted)
					}
					if n := ws.Counts.Browsers; n > 0 {
						word(fmt.Sprintf("▭%d", n), k.InkSoft)
					}
					if n := ws.Counts.Notes; n > 0 {
						word(fmt.Sprintf("▤%d", n), k.InkSoft)
					}
				})
			})
		})
		// The fan (.dm-fan): at rest in the folder's room, opened over the whole tile.
		fanTop, fanH := L(83)+1, viewH
		if t.open {
			fanTop, fanH = 0, h
		}
		fan := ui.Box(c).Absolute().Left(0).Top(fanTop).Width(w).Height(fanH).Background(k.Paper2).Clip().
			ZIndex(p6FanZ(t.open)).Key("tile-fan").Label(ws.Name + " artifacts deck")
		if t.open {
			fan.Radius(k.R(L(12)))
		}
		s.p6FanDrag(fan, t, n, f, now)
		fan.HandleInput(s.p6FanWheel(t, n))
		tapFeel(fan.OnClick(func() { s.p6FanClick(ws, t, deck, itemsDoor) }), k.Ink, 0).Children(func() {
			if n == 0 {
				ui.Box(c).Size(w, fanH).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
					none := "no artifacts"
					if s.fleetShort() && itemsDoor {
						none = "reading…" // it has some, and they are on their way (fleet_parts.go)
					}
					ui.Text(c, none).Font(Mono).FontSize(L(12)).Italic().TextColor(k.Muted)
				})
				return
			}
			s.p6Deck(c, k, deck, t.pos(n, f), t.open, w, fanH, f)
			if !t.open || front == nil {
				return
			}
			// .dm-fan-tied: the agents that hold the front sheet, top right; a press brings one up.
			ui.Row(c).Absolute().Top(L(6)).Right(L(6)).Gap(L(3)).Children(func() {
				for _, a := range p6TileTied(ws, front.ID) {
					a := a
					tapFeel(ui.Box(c).Padding(L(2)).Radius(k.R(L(17))).Background(k.Card).Shadow(0, L(1), L(3), 0, k.shadow(k.Shadow)).
						Key("tied-"+a.ID).Label(a.Name+", "+agentWord(a, InkStatus(a.Phase))).OnClick(func() {
						t.open, t.linger = false, time.Time{}
						t.agentMode, t.agent = true, a.ID
					}), k.Ink, k.R(L(17))).Children(func() {
						ui.Box(c).Size(L(30), L(30)).Children(func() {
							given := InkStatus(a.Phase)
							s.inkFace(c, FaceOf(a.ID, a.Harness, s.faceStatus(a.ID, given), a.Orch, weightFor(30)), L(30), s.faceStatus(a.ID, given))
							// WorkspaceTile.tsx · .dm-fan-tied: AgentFace at weight mini.
							s.faceMarks(c, k, a.ID, given, L(30), "mini")
						})
					})
				}
			})
		})
		s.p6FanHover(c, t, fan.Hovered(), now)
		// .dm-ov-layer: the picked agent's card over the folder; a press on it opens the agent in full.
		if picked != nil {
			a := *picked
			s.p6TileCard(c, k, ws, t, a, L(83)+1, w, viewH, f, row.Hovered())
		}
	})
	return tile
}

func plural(n int, word string) string {
	if n == 1 {
		return fmt.Sprintf("1 %s", word)
	}
	if strings.HasSuffix(word, "y") {
		return fmt.Sprintf("%d %sies", n, strings.TrimSuffix(word, "y")) // directory → directories
	}
	return fmt.Sprintf("%d %ss", n, word)
}
