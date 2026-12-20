package app

import (
	"math"

	"github.com/cookrew/cookrew-app/native/app/zoom"
	"github.com/egoist/mygo/ui"
)

// AN AGENT'S FACE WITH ITS SUBAGENTS AND ITS MONITORS (zoom/AgentFace.tsx,
// zoom/InkAvatar.tsx · Beads, Seal, Watch; zoom.css · .ink-beads, .ink-seal,
// .ink-watch). While the agent is parked on its subagents (ink-status.ts ·
// isDelegating) its face is the bare ink under a ring of beads, one per
// subagent this turn (red running, faint ink returned, broken ink failed),
// turning once every 9 s; the seal on its shoulder is the running count, on any
// face but an offline one; a live monitor is a teal arc under the ensō with a
// breathing dot. The word under it says the same (waitingWordOf).

// The face's drawing box (InkAvatar: viewBox -4 -4 108 108) and its parts.
const (
	inkBox     = 108.0
	inkBoxAt   = -4.0
	inkDiscCX  = 50.0
	inkDiscCY  = 50.5
	inkBeadR   = 44.7
	inkBeadDeg = 30.0
	inkBeadMax = 6
	inkCornerX = 86.0 // ink-marks.ts · CORNER
	inkCornerY = 14.0
)

var (
	inkWeightK = map[string]float64{"large": 1, "regular": 1.2, "small": 1.45, "mini": 1.9}
	inkBeadW   = map[string]float64{"large": 6.2, "regular": 7, "small": 8.4, "mini": 11}
	inkSealR   = map[string]float64{"large": 13, "regular": 15, "small": 18, "mini": 24}
)

// isDelegating is ink-status.ts · isDelegating: at rest or done, with subagents still running.
func isDelegating(status string, running int) bool {
	return running > 0 && (status == "idle" || status == "done" || status == "offline")
}

// faceStatus is the status an agent's face is inked in: parked on its
// subagents, the bare ink (no lap, no tick: the reply it ended on said it would wait).
func (s *Store) faceStatus(id, status string) string {
	if isDelegating(status, runningCount(s.subsOf(id))) {
		status = "idle"
	}
	// POI: watching through a monitor is the corner light in the watch's colour, not an arc
	// round the face (skin_poi.go · poiLight); the pager's square says the same (pipTone).
	if _, square := squareFaces(); square && s.pipTone(id, status) == "monitoring" {
		return "monitoring"
	}
	return status
}

// shownWord is the word under an agent's face and its tone (AgentFace.tsx · useAgentWord).
func (s *Store) shownWord(id, status, fallback string) (string, string) {
	tasks := s.monsOf(id)
	shells := shellCount(tasks)
	return waitingWordOf(status, runningCount(s.subsOf(id)), len(tasks)-shells, shells, fallback)
}

// toneColor is .zv-st's colour for a tone the waiting words add (zoom.css · .zv-st.delegating/.monitoring).
func toneColor(k Ink, tone string, col ui.Color) ui.Color {
	switch tone {
	case "delegating":
		return k.Ink
	case "monitoring":
		return k.Watch
	}
	return col
}

// inkArc is a bead's arc on the ensō, centred on mid degrees clockwise from the top, in the face's units.
func inkArc(mid float64, at func(x, y float64) (float32, float32)) *ui.Path {
	p := new(ui.Path).Cap(ui.RoundCap)
	const steps = 12
	for i := 0; i <= steps; i++ {
		deg := mid - inkBeadDeg/2 + inkBeadDeg*float64(i)/steps
		a := (deg - 90) * math.Pi / 180
		x, y := at(inkDiscCX+inkBeadR*math.Cos(a), inkDiscCY+inkBeadR*math.Sin(a))
		if i == 0 {
			p.MoveTo(x, y)
		} else {
			p.LineTo(x, y)
		}
	}
	return p
}

// faceMarks draws an agent's beads, seal and watch over its face, size DIPs
// across, inked at weight; given is the status before faceStatus. Drawn inside
// the face's own box, over the avatar; it takes no press.
func (s *Store) faceMarks(c *ui.Context, k Ink, id, given string, size float32, weight string) {
	subs := s.subsOf(id)
	mons := len(s.monsOf(id))
	running := runningCount(subs)
	if len(subs) == 0 && mons == 0 {
		return
	}
	parked := isDelegating(given, running)
	// Its own subagents or monitors still running say it is alive, whatever the feed's phase.
	seal := running > 0
	watching := mons > 0
	if !seal && !watching {
		return
	}
	wk, ok := inkWeightK[weight]
	if !ok {
		weight, wk = "regular", 1.2
	}
	sc := float64(size) / inkBox
	at := func(x, y float64) (float32, float32) {
		return float32((x - inkBoxAt) * sc), float32((y - inkBoxAt) * sc)
	}
	reduced := c.Preferences().ReduceMotion
	now := s.p6FaceNow()
	states := make([]string, 0, inkBeadMax)
	for i, x := range subs {
		if i >= inkBeadMax {
			break
		}
		states = append(states, x.State)
	}
	_, square := squareFaces()
	// They move on their own, painted at each frame's time (m15_face_paint.go). POI's are still:
	// its watch is the corner light, which the face clock draws (faceStatus).
	moving := (parked || watching) && !reduced && !square
	ui.Box(c).Absolute().Left(0).Top(0).Size(size, size).PassThrough().Key("face-marks").Draw(func(p *ui.Painter, r ui.Rect) {
		now := now
		if moving {
			now = s.faceTime(p)
			p.After(m15FaceEvery)
		}
		if square {
			// POI: no arcs. The subagents are small squares along the card's foot, left to right;
			// the watch is the corner light (faceStatus).
			if parked {
				d := float32(max(2, int(size*0.09)))
				for i, st := range states {
					col := k.Wait
					switch st {
					case "done":
						col = k.Ink.Alpha(0.38)
					case "failed":
						col = k.Ink.Alpha(0.8)
					}
					p.Fill(ui.Rect{X: r.X + 3 + float32(i)*(d+2), Y: r.Y + r.H - d - 3, W: d, H: d}, col, 0)
				}
			}
			return
		}
		pin := func(x, y float64) (float32, float32) {
			ax, ay := at(x, y)
			return r.X + ax, r.Y + ay
		}
		if parked && len(states) > 0 {
			turn := 0.0
			if !reduced {
				turn = zoom.M15InkBeads(now)
			}
			// The ring turns about the ensō's centre: each bead's place moves round by turn.
			step := 360.0 / float64(len(states))
			w := float32(inkBeadW[weight] * sc)
			for i, st := range states {
				path := inkArc(float64(i)*step+turn, pin)
				col := k.Wait
				switch st {
				case "done":
					col = k.Ink.Alpha(0.38)
				case "failed":
					col = k.Ink.Alpha(0.8)
					d := float32(5 * sc)
					path.Cap(ui.ButtCap).Dash(0, d, d)
				}
				p.StrokePath(path, w, col)
			}
		}
		if watching {
			p.StrokePath(inkArc(180, pin), float32(inkBeadW[weight]*0.9*sc), k.Watch)
			op := float32(1)
			if !reduced {
				op = float32(zoom.M15InkWatch(now))
			}
			cx, cy := pin(inkDiscCX, inkDiscCY+inkBeadR-8.5*wk)
			p.FillPath(new(ui.Path).Circle(cx, cy, float32(3.1*wk*sc)), k.Watch.Alpha(op))
		}
	})
	if seal {
		// The seal: the running count in the status red on the card's paper ring (zoom.css · .ink-seal).
		rr := inkSealR[weight] * sc
		x, y := at(inkCornerX, inkCornerY)
		n := running
		if n > 99 {
			n = 99
		}
		ui.Box(c).Absolute().Left(x-float32(rr)).Top(y-float32(rr)).Size(float32(2*rr), float32(2*rr)).Radius(k.R(float32(rr))).
			Background(k.Wait).Border(float32(2.6*sc), k.Card).AlignItems(ui.Center).Justify(ui.Center).PassThrough().Key("face-seal").Children(func() {
			ui.Text(c, itoa(n)).Font(Mono).FontSize(float32(rr * 1.35)).FontWeight(700).TextColor(ui.Hex("#fff")).NoWrap()
		})
	}
}
