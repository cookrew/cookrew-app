package app

import (
	"math"
	"time"

	"github.com/egoist/mygo/ui"
)

// THE PILL (owner 12-18: the two as a capsule, agents left, artifacts right, at the box's left).
// On the one bar (chat page, an agent's full view) the capsule's two icons leave
// the box and stand as a pill of their own at its left: agents in the left half, artifacts in the
// right, a seam between. The box keeps the rest of the row.
//
// THE GULP (owner 12-18: the pill's motion once an agent is @'d). An @ hands words to an agent; the pill swallows
// them on its way:
//
//  1. the words leave where they stood (the waiting bubbles at the feed's foot, the box's own
//     words) as ghosts, one after another, and are drawn into the agents half on an arc,
//     speeding up and shrinking as they go;
//  2. just before the first lands the pill opens (a short stretch), and each word that lands
//     squashes it wide and flat, then it springs back past round and settles;
//  3. the agents half wears the @'d agent's face for the whole gulp, popping on each word, and a
//     ring spreads from it once; then the feed lights the agent's message (loose_words.go).
//
// Reduced motion keeps only the face.

const (
	pillPad = 6
	// pillW: the two icons, the seam (1, 3 each side) and the pill's inset.
	pillW = pillPad*2 + dockIconD*2 + 3*2 + 1
	// pillLoneW: the artifacts alone, beside the Bench: as wide as it is tall.
	pillLoneW     = promptBoxH
	pillGap       = 8
	pillGapNarrow = 6

	gulpFly        = 360 * time.Millisecond // one word, from where it stood into the pill
	gulpStagger    = 70 * time.Millisecond  // between two words' starts
	gulpStaggerMax = 4                      // words after the fifth start with the fifth
	gulpGhostsMax  = 8
	gulpSettle     = 600 * time.Millisecond // a landing's spring
	gulpOpen       = 140 * time.Millisecond // the stretch before the first landing
	gulpRipple     = 480 * time.Millisecond
	gulpHold       = 500 * time.Millisecond // the face stays a little after the spring
	// The agent shows first, above the pill; after the last word lands, its badge rises
	// to the newest message row and merges into it as the row lights.
	gulpEmerge    = 190 * time.Millisecond
	gulpLiftDelay = 120 * time.Millisecond
	gulpLift      = 380 * time.Millisecond
)

// gulpNow is the gulp's clock (a test stands it still).
var gulpNow = time.Now

// gulpGhost is a word on its way into the pill, from where the last frame drew it (window DIPs).
type gulpGhost struct {
	text  string
	from  ui.Rect
	delay time.Duration
}

// gulpState is the pill and the gulp under way, if any.
type gulpState struct {
	id     string
	from   time.Time
	ghosts []gulpGhost
	// host and words: the pill's place and the box's words' field as the last frame drew them.
	host, words ui.Rect
	// pillX is the pill's left in the stage: the capsule's lists rise from it on a desk.
	pillX float32
	// row is the latest message row of the @'d agent in the feed, in window DIPs (chat_timeline.go).
	row ui.Rect
}

// gulpInto starts the pill swallowing words for the agent id: the ghosts given (from the feed),
// then the box's own words when own is not empty. It answers when the last word lands (0: no gulp,
// the pill is not on show).
func (s *Store) gulpInto(id string, ghosts []gulpGhost, own string) time.Duration {
	if id == "" || !s.oneBarOn() || s.gulp.host.W == 0 {
		return 0
	}
	if own != "" && s.gulp.words.W > 0 {
		in := s.gulp.words
		w := min(in.W, min(260, gulpWordsW(own)+24))
		ghosts = append(ghosts, gulpGhost{text: own, from: ui.Rect{X: in.X, Y: in.Y + in.H/2 - 15, W: w, H: 30}})
	}
	if len(ghosts) > gulpGhostsMax {
		ghosts = ghosts[len(ghosts)-gulpGhostsMax:]
	}
	out := make([]gulpGhost, len(ghosts))
	for i, g := range ghosts {
		g.delay = gulpEmerge + time.Duration(min(i, gulpStaggerMax))*gulpStagger
		out[i] = g
	}
	s.gulp.id, s.gulp.from, s.gulp.ghosts, s.gulp.row = id, gulpNow(), out, ui.Rect{}
	s.wakeAfter(16 * time.Millisecond)
	return s.gulpLands()
}

// gulpWordsW guesses the width of words at the bubble's size: wide glyphs (CJK) about a square.
func gulpWordsW(words string) float32 {
	w := float32(0)
	for _, r := range words {
		if r >= 0x2E80 {
			w += chatBubbleFontSize
		} else {
			w += 7.5
		}
	}
	return w
}

// gulpArrives is how long after the last word lands the agent badge reaches its message row.
func gulpArrives() time.Duration { return gulpLiftDelay + gulpLift }

// gulpLands is when the last word lands, from the gulp's start.
func (s *Store) gulpLands() time.Duration {
	if len(s.gulp.ghosts) == 0 {
		return gulpOpen
	}
	return s.gulp.ghosts[len(s.gulp.ghosts)-1].delay + gulpFly
}

// gulpOn is how far into the gulp we are, and whether one is under way.
func (s *Store) gulpOn() (time.Duration, bool) {
	if s.gulp.id == "" {
		return 0, false
	}
	t := gulpNow().Sub(s.gulp.from)
	if t >= s.gulpLands()+gulpSettle+gulpHold {
		s.gulp.id, s.gulp.ghosts, s.gulp.row = "", nil, ui.Rect{}
		return 0, false
	}
	return t, true
}

// gulpAgent is the agent the pill wears while it swallows for it.
func (s *Store) gulpAgent() *FleetAgent {
	if _, on := s.gulpOn(); !on {
		return nil
	}
	return s.slipAgent(s.gulp.id)
}

// gulpSpring is the landings' spring at t: positive squashes the pill wide and flat, negative
// stretches it back past round. Each landing adds a damped wave.
func (s *Store) gulpSpring(t time.Duration) float32 {
	var f float64
	land := func(at time.Duration) {
		tau := float64(t - at)
		if tau < 0 || tau > float64(gulpSettle) {
			return
		}
		ms := tau / float64(time.Millisecond)
		f += math.Exp(-ms/150) * math.Sin(2*math.Pi*ms/300)
	}
	if len(s.gulp.ghosts) == 0 {
		land(gulpOpen)
	}
	for _, g := range s.gulp.ghosts {
		land(g.delay + gulpFly)
	}
	return float32(max(-1, min(1, f)))
}

// gulpScale is the pill's scale at t: the opening stretch, then the landings' spring.
func (s *Store) gulpScale(t time.Duration) (sx, sy float32) {
	first := gulpOpen
	if len(s.gulp.ghosts) > 0 {
		first = s.gulp.ghosts[0].delay + gulpFly
	}
	open := float32(0)
	if t < first && t > first-gulpOpen {
		open = float32(t-(first-gulpOpen)) / float32(gulpOpen)
	}
	f := s.gulpSpring(t)
	return 1 + 0.12*f - 0.04*open, 1 - 0.16*f + 0.08*open
}

// gulpPath is a ghost's centre and scale at progress u (0 where it stood, 1 in the pill's agents
// half): a quadratic arc whose bend stands over the agents half, so a word above the pill sweeps
// across and drops in, and one beside it hops in.
func gulpPath(from, to ui.Point, u float32) (ui.Point, float32) {
	e := u * u // drawn in: slow to leave, fast to land
	bend := ui.Point{X: to.X, Y: min(from.Y, to.Y-40)}
	a, b, c := (1-e)*(1-e), 2*(1-e)*e, e*e
	return ui.Point{X: a*from.X + b*bend.X + c*to.X, Y: a*from.Y + b*bend.Y + c*to.Y}, 1 - 0.85*e
}

// promptPill is the pill at x, y in the stage (its row's left end), as tall as the box. It gives
// back its width: the box starts after it.
func (s *Store) promptPill(c *ui.Context, k Ink, x, y float64, focused bool) float64 {
	d := s.dockPending()
	both := s.agentsHalfOn(d)
	w, label := float32(pillW), "Agents and artifacts"
	if !both {
		w, label = pillLoneW, "Artifacts"
	}
	t, on := s.gulpOn()
	motion := on && !c.Preferences().ReduceMotion
	// Over the box: the box's own words leave it through here.
	host := ui.Box(c.Key("prompt-pill-host")).Size(w, promptBoxH).ZIndex(41)
	s.gulp.host = host.Bounds()
	At(host.Children(func() {
		pill := ui.Row(c.Key("prompt-pill")).Size(w, promptBoxH).Padding(0, pillPad).Gap(3).AlignItems(ui.Center).Justify(ui.Center).
			Radius(k.R(promptBoxH / 2)).Background(k.Card).Label(label)
		// Two halves, as a capsule has: the agents' in the paper's second tone.
		halves := func(p *ui.Painter, r ui.Rect) {
			if !both {
				return
			}
			rr := k.R(r.H / 2)
			p.FillRadii(ui.Rect{X: r.X, Y: r.Y, W: r.W / 2, H: r.H}, [4]float32{rr, 0, 0, rr}, k.Paper2)
		}
		if k.VI != nil && k.VI.Shape.Shadow == "none" {
			pill = k.focusMarks(k.Panel(k.sunken(pill), "prompt"), focused)
		} else if k.sorbet != nil {
			pill = pill.Draw(halves).InsetShadow(0, 0, 0, 1, k.Hair2).Shadow(0, 5, 14, 0, k.shadow(k.sorbet.shadow))
		} else {
			pill = pill.Draw(halves).InsetShadow(0, 0, 0, 1.5, k.Hair2).
				Shadow(0, 8, 28, 0, k.shadow(ui.RGB(40, 30, 15).Alpha(0.2))).Shadow(0, 1, 3, 0, k.shadow(ui.RGB(40, 30, 15).Alpha(0.1)))
		}
		if motion {
			sx, sy := s.gulpScale(t)
			pill.TransformOrigin(0.5, 0.5).Scale(sx, sy)
			c.AnimationFrame()
		}
		pill.Children(func() { s.dockIcons(c, k, d, true) })
		if motion {
			s.gulpRing(c, k, t)
			s.gulpGhosts(c, k, t)
			s.gulpBadge(c, k, t)
		} else {
			steadyGap(c)
			steadyGap(c)
		}
	}), x, y)
	return float64(w)
}

// gulpRing spreads once from the agents half as the first word lands.
func (s *Store) gulpRing(c *ui.Context, k Ink, t time.Duration) {
	first := gulpOpen
	if len(s.gulp.ghosts) > 0 {
		first = s.gulp.ghosts[0].delay + gulpFly
	}
	if t < first || t > first+gulpRipple {
		steadyGap(c)
		return
	}
	v := float32(t-first) / float32(gulpRipple)
	d := float32(dockIconD) + 30*(1-(1-v)*(1-v))
	cx, cy := float32(pillPad+dockIconD/2), float32(promptBoxH/2)
	ui.Box(c.Key("gulp-ring")).Absolute().Left(cx-d/2).Top(cy-d/2).Size(d, d).Radius(k.R(d/2)).
		Border(2, k.Gold.Alpha(0.6*(1-v))).IgnoreInput(true)
}

// gulpGhosts are the words on their way, drawn over everything in the pill's frame: each waits
// where it stood until its turn, then is drawn in.
func (s *Store) gulpGhosts(c *ui.Context, k Ink, t time.Duration) {
	h := s.gulp.host
	to := ui.Point{X: h.X + pillPad + dockIconD/2, Y: h.Y + h.H/2}
	ui.Box(c.Key("gulp-ghosts")).Absolute().Left(0).Top(0).Size(0, 0).ZIndex(60).IgnoreInput(true).Children(func() {
		for i, g := range s.gulp.ghosts {
			u := float32(t-g.delay) / float32(gulpFly)
			if u >= 1 {
				steadyGap(c)
				continue
			}
			u = max(0, u)
			w, ht := min(g.from.W, 280), min(g.from.H, 64)
			at, sc := gulpPath(ui.Point{X: g.from.X + g.from.W/2, Y: g.from.Y + g.from.H/2}, to, u)
			alpha := float32(1)
			if u > 0.7 {
				alpha = 1 - (u-0.7)/0.3
			}
			// Shrunk by its size, not Scale: a scaled absolute element is not drawn where it stands.
			gw, gh := w*sc, ht*sc
			ui.Row(c.Key("gulp-ghost-"+itoa(i))).Absolute().Left(at.X-h.X-gw/2).Top(at.Y-h.Y-gh/2).Size(gw, gh).
				Padding(6*sc, 11*sc).Radius(k.R(14*sc)).Background(k.Paper2).InsetShadow(0, 0, 0, 1, k.Hair2).AlignItems(ui.Center).
				Clip().Opacity(alpha).IgnoreInput(true).Children(func() {
				ui.Text(c, g.text).FontSize(chatBubbleFontSize * sc).TextColor(k.Ink).SingleLine().Shrink(1)
			})
		}
	})
}

// gulpIconPop is the agents icon's scale while the pill swallows: it pops as each word lands.
func (s *Store) gulpIconPop(c *ui.Context) float32 {
	t, on := s.gulpOn()
	if !on || c.Preferences().ReduceMotion {
		return 1
	}
	return 1 + 0.22*max(0, s.gulpSpring(t))
}

// gulpBadge is the @'d agent drawn first: its face and name pop up from the pill's
// agents half, sit above the pill while words fly in, then rise and merge into the
// latest message row. The row keeps the existing format; the badge is only the hand-off.
func (s *Store) gulpBadge(c *ui.Context, k Ink, t time.Duration) {
	a := s.gulpAgent()
	h := s.gulp.host
	if a == nil || h.W == 0 {
		steadyGap(c)
		return
	}
	land := s.gulpLands()
	liftAt := land + gulpLiftDelay
	liftEnd := liftAt + gulpLift
	if t >= liftEnd {
		steadyGap(c)
		return
	}
	const faceD, chipH = float32(28), float32(40)
	tw, _ := c.MeasureText(0, ui.Span{Text: a.Name, Font: k.Face, Size: 12.5, Weight: 800})
	bw := min(float32(190), 6+faceD+7+tw+11)
	bh := chipH
	clamp01 := func(v float32) float32 { return max(0, min(1, v)) }
	cubic := func(u float32) float32 { return 1 - (1-u)*(1-u)*(1-u) }
	// Home: right above the pill, where the agent is introduced.
	homeX, homeY := h.X-4, h.Y-bh-8
	// One: emerge from the pill's agents half toward home.
	eu := clamp01(float32(t) / float32(gulpEmerge))
	fromX, fromY := h.X+pillPad+dockIconD/2-bw/2, h.Y+h.H/2-bh/2
	x := fromX + (homeX-fromX)*cubic(eu)
	y := fromY + (homeY-fromY)*cubic(eu)
	alpha := clamp01(float32(t) / (float32(gulpEmerge) * 0.45))
	// Two: lift from home into the avatar slot of the latest message row.
	if t >= liftAt {
		ru := clamp01(float32(t-liftAt) / float32(gulpLift))
		target := s.gulp.row
		if target.W > 0 && target.H > 0 {
			faceSize, padY := float32(32), float32(0)
			if k.sorbet != nil {
				faceSize, padY = sorbetAgentFace, 3
			}
			// Land the badge's face on the row's avatar centre.
			tx := target.X + faceSize/2 - (6 + faceD/2)
			ty := target.Y + padY + faceSize/2 - bh/2
			e := ru * ru * (3 - 2*ru) // ease in-out: gentle take-off, soft landing
			x = homeX + (tx-homeX)*e
			y = homeY + (ty-homeY)*e
			if ru > 0.78 {
				alpha *= 1 - (ru-0.78)/0.22
			}
		} else if ru > 0.4 {
			alpha *= 1 - (ru-0.4)/0.6 // no row to land in: fade where it is
		}
	}
	if alpha <= 0 {
		steadyGap(c)
		return
	}
	ui.Row(c.Key("gulp-badge")).Absolute().Left(x-h.X).Top(y-h.Y).Size(bw, bh).Padding(0, 5, 0, 6).Gap(7).
		AlignItems(ui.Center).Radius(k.R(bh/2)).Background(k.Card).InsetShadow(0, 0, 0, 1, k.Hair2).
		Shadow(0, 6, 18, 0, k.shadow(k.Shadow)).Opacity(alpha).IgnoreInput(true).Children(func() {
		s.barAgentFace(c, k, a, faceD)
		ui.Text(c, a.Name).Font(k.Face).FontSize(12.5).FontWeight(800).TextColor(k.Ink).SingleLine().Shrink(1)
	})
}
