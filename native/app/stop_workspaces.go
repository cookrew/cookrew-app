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
	waiting := 0
	for _, a := range ws.Agents {
		if a.Phase == "waiting" {
			waiting++
		}
	}
	return ui.Column(c).Size(w, h).Background(k.Card).Radius(12).Clip().
		InsetShadow(0, 0, 0, 1, k.Hair2).Shadow(0, 1, 3, 0, k.ShadowSm).Children(func() {
		// Its name.
		ui.Row(c).Height(30).Padding(9, 10, 0, 10).Gap(6).AlignItems(ui.Center).Children(func() {
			room := w - 20
			if waiting > 0 {
				room -= 24
			}
			ui.Text(c, ws.Name).Font(Serif).FontSize(17).FontWeight(600).LineHeight(1.3).TextColor(k.Ink).SingleLine().Width(room)
			if waiting > 0 {
				ui.Text(c, fmt.Sprint(waiting)).Font(Mono).FontSize(10).FontWeight(700).TextColor(k.Card).
					Size(18, 18).TextAlign(ui.Center).LineHeight(1.8).Radius(9).Background(k.Wait)
			}
		})
		// The crew row: faces from the left, the count's seal on the right.
		ui.Box(c).Height(52).FillWidth().Children(func() {
			for i, a := range ByStatus(ws.Agents) {
				if i >= 5 {
					break
				}
				At(Avatar(c, FaceOf(a.ID, a.Harness, InkStatus(a.Phase), a.Orch, weightFor(36)), 36), 12+float64(i)*42, 7.5).Key("head-" + a.ID).
					OnClick(func() { s.openCrew(ws.ID) })
			}
			ui.Text(c, fmt.Sprint(len(ws.Agents))).Font(Serif).FontSize(11).FontWeight(600).TextColor(k.OnSeal).
				Size(18, 18).TextAlign(ui.Center).LineHeight(1.6).Radius(2).Background(k.SealFill).
				Absolute().Right(10).Top(17)
		}).Key("door-agents").Label("Open " + ws.Name + " agents").OnClick(func() { s.openCrew(ws.ID) })
		// The folder: the deck over the paper, a pocket with the newest's name.
		ui.Column(c).FillWidth().Grow(1).BorderWidth(1, 0, 0, 0).BorderColor(k.Rule).Children(func() {
			ui.Box(c).FillWidth().Grow(1).Background(k.Paper2).Clip().AlignItems(ui.Center).Justify(ui.Center).Children(func() {
				items := ws.Counts.Browsers + ws.Counts.Notes
				if items == 0 {
					ui.Text(c, "no artifacts").Font(Mono).FontSize(12).Italic().TextColor(k.Muted)
					return
				}
				s.deck(c, k, ws)
			})
			ui.Row(c).Height(34).FillWidth().Padding(0, 10).Gap(6).AlignItems(ui.Center).Background(k.Card).
				Shadow(0, -1, 3, 0, k.ShadowSm).Children(func() {
				title := ""
				if ws.Newest != nil {
					title = ws.Newest.Title
				}
				ui.Text(c, title).Font(Serif).FontSize(12.5).TextColor(k.Ink).SingleLine().Grow(1).Shrink(1).MinWidth(0)
				if n := ws.Counts.Browsers + ws.Counts.Notes; n > 0 {
					ui.Text(c, fmt.Sprintf("1/%d", n)).Font(Mono).FontSize(11).TextColor(k.InkSoft).NoWrap()
					counts(c, k, ws.Counts, 10)
				}
			})
		}).Key("door-items").Label("Open " + ws.Name + " artifacts").OnClick(func() { s.openArtifacts(ws.ID) })
	})
}

// deck is the folder's fan at rest: the newest page in front, two behind it,
// each a browser's frame with its bar (workspace-tile.css · .dm-bag).
func (s *Store) deck(c *ui.Context, k Ink, ws *FleetWorkspace) {
	ui.Box(c).Size(200, 176).Children(func() {
		for i := 2; i >= 0; i-- {
			off := float32(i)
			ui.Column(c).Absolute().Left(32+off*9).Top(16-off*7).Size(192-off*2, 190).Radius(4).Background(k.Card).
				InsetShadow(0, 0, 0, 1, k.Hair2).Shadow(0, 1, 2, 0, k.Shadow).Clip().Children(func() {
				ui.Row(c).Height(20).Padding(0, 6).Gap(5).AlignItems(ui.Center).Background(k.Paper2).BorderWidth(0, 0, 1, 0).BorderColor(k.Hair).Children(func() {
					ui.Box(c).Size(7, 7).Radius(3.5).Background(k.Violet)
					if i == 0 && ws.Newest != nil {
						host := ws.Newest.Title
						if ws.Newest.Host != nil && *ws.Newest.Host != "" {
							host = *ws.Newest.Host
						}
						ui.Text(c, host).Font(Mono).FontSize(8).TextColor(k.InkSoft).NoWrap()
					}
				})
				if i == 0 {
					// A browser's page is the picture itself (WorkspaceTileShot.tsx);
					// a note keeps the drawn page.
					if ws.Newest != nil && ws.Newest.Kind == "browser" {
						At(s.m17TileShot(c, k, *ws.Newest, 192-off*2, 190), 0, 0)
						return
					}
					ui.Column(c).Padding(8, 10).Gap(5).Children(func() {
						ui.Box(c).Size(76, 10).Radius(3).Background(k.Seal).Opacity(0.85)
						for j, wd := range []float32{138, 116, 140, 100, 128, 104} {
							ui.Box(c).Size(wd, 4).Radius(2).Background(k.Hair2).MarginStart(float32(j%3) * 6)
						}
					})
				}
			})
		}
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
