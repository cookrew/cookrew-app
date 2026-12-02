package app

import (
	"fmt"
	"strings"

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
		At(ui.Row(c).Gap(12).AlignItems(ui.Baseline).Children(func() {
			ui.Text(c, m.Snapshot.Machine.Name).Font(Serif).FontSize(14).FontWeight(600).LineHeight(1.1).TextColor(k.Ink).NoWrap()
			ui.Text(c, Caps(plural(len(wss), "workspace"))).Font(Mono).FontSize(10).LetterSpacing(1).TextColor(k.InkSoft).NoWrap()
		}), left, k2.Y(d.GridTop)-12-15.4-3) // MyGo's line box for Iowan sits 3 below Chrome's
	} else {
		At(ui.Row(c).Gap(10).AlignItems(ui.Baseline).Children(func() {
			ui.Text(c, m.Snapshot.Machine.Name).Font(Serif).FontSize(22).FontWeight(600).TextColor(k.Ink).NoWrap()
			ui.Text(c, Caps(plural(len(wss), "workspace"))).Font(Mono).FontSize(10).LetterSpacing(1).TextColor(k.InkSoft).NoWrap()
		}), left, k2.Y(d.TitleBottom)-24.2)
	}

	for i := range wss {
		ws := &wss[i]
		at := d.At[ws.ID]
		x, y := k2.X(at.X+zoom.SWS*zoom.TileLeft), k2.Y(at.Y+zoom.SWS*d.TileTop)
		At(s.tile(c, k, ws, tileW, tileH), x, y).Key("tile-" + ws.ID)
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
	return ui.Column(c).Size(w, h).Background(k.Card).Radius(L(12)).Clip().
		InsetShadow(0, 0, 0, 1, k.Hair2).Shadow(0, L(1), L(3), 0, k.ShadowSm).Children(func() {
		// Its name.
		ui.Row(c).Height(L(30)).Padding(L(9), L(10), 0, L(10)).Gap(L(6)).AlignItems(ui.Center).Children(func() {
			room := w - L(20)
			if waiting > 0 {
				room -= L(24)
			}
			ui.Text(c, ws.Name).Font(Serif).FontSize(L(17)).FontWeight(600).LineHeight(1.3).TextColor(k.Ink).SingleLine().Width(room)
			if waiting > 0 {
				ui.Text(c, fmt.Sprint(waiting)).Font(Mono).FontSize(L(10)).FontWeight(700).TextColor(k.Card).
					Size(L(18), L(18)).TextAlign(ui.Center).LineHeight(1.8).Radius(L(9)).Background(k.Wait)
			}
		})
		// The crew row: faces from the left, the count's seal on the right.
		ui.Box(c).Height(L(52)).FillWidth().Children(func() {
			for i, a := range ByStatus(ws.Agents) {
				if i >= 5 {
					break
				}
				At(Avatar(c, FaceOf(a.ID, a.Harness, InkStatus(a.Phase), a.Orch, weightFor(36)), L(36)), float64(L(12+float32(i)*42)), float64(L(7.5))).Key("head-" + a.ID).
					OnClick(func() { s.openCrew(ws.ID) })
			}
			ui.Text(c, fmt.Sprint(len(ws.Agents))).Font(Serif).FontSize(L(11)).FontWeight(600).TextColor(k.OnSeal).
				Size(L(18), L(18)).TextAlign(ui.Center).LineHeight(1.6).Radius(L(2)).Background(k.SealFill).
				Absolute().Right(L(10)).Top(L(17))
		}).Key("door-agents").Label("Open " + ws.Name + " agents").OnClick(func() { s.openCrew(ws.ID) })
		// The folder: the deck over the paper, a pocket with the newest's name.
		ui.Column(c).FillWidth().Grow(1).BorderWidth(1, 0, 0, 0).BorderColor(k.Rule).Children(func() {
			// The fan's view: what the folder leaves over its 34 pocket (.dm-fan: top 83, bottom 34).
			viewH := h - L(30+52) - 1 - L(34)
			ui.Box(c).FillWidth().Height(viewH).Background(k.Paper2).Clip().AlignItems(ui.Center).Justify(ui.Center).Children(func() {
				if len(s.p6TileDeck(ws)) == 0 {
					ui.Text(c, "no artifacts").Font(Mono).FontSize(L(12)).Italic().TextColor(k.Muted)
					return
				}
				s.p6Deck(c, k, ws, w, viewH, f)
			})
			ui.Row(c).Height(L(34)).FillWidth().Padding(0, L(10)).Gap(L(6)).AlignItems(ui.Center).Background(k.Card).
				Shadow(0, -L(1), L(3), 0, k.ShadowSm).Children(func() {
				// WorkspaceTile.tsx · dm-pocket: the deck's front sheet names it, and its place among them
				// (front = items[artifacts.index], 0 here), not the feed's newest.
				deck := s.p6TileDeck(ws)
				title := ""
				if len(deck) > 0 {
					title = deck[0].Title
				}
				// MyGo sets the pocket's serif and mono a pixel under Chrome's: lifted (the card's edge measured equal).
				ui.Text(c, title).Font(Serif).FontSize(L(12.5)).TextColor(k.Ink).SingleLine().Grow(1).Shrink(1).MinWidth(0).Translate(0, -1)
				// .dm-count.items: the place in muted (its em), then ▭n and ▤n as words, each when there are any.
				ui.Row(c).Gap(L(6)).AlignItems(ui.Center).Translate(0, -1).Children(func() {
					word := func(t string, col ui.Color) {
						ui.Text(c, t).Font(Mono).FontSize(L(11)).LineHeight(1).TextColor(col).NoWrap()
					}
					if n := len(deck); n > 0 {
						word(fmt.Sprintf("1/%d", n), k.Muted)
					}
					if n := ws.Counts.Browsers; n > 0 {
						word(fmt.Sprintf("▭%d", n), k.InkSoft)
					}
					if n := ws.Counts.Notes; n > 0 {
						word(fmt.Sprintf("▤%d", n), k.InkSoft)
					}
				})
			})
		}).Key("door-items").Label("Open " + ws.Name + " artifacts").OnClick(func() { s.openArtifacts(ws.ID) })
	})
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
