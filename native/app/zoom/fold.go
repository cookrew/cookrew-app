package zoom

import (
	"math"
	"sort"
)

// THE CREW'S FOLD AND ITS LIGHT (zoom-frame.ts · foldHeight, foldAt,
// foldFaces, terrainFaces, foldFacesSvg; ⋯ → Agent light, fold-light.ts).
//
// Hovering an agent bends the crew's space along its ties: the agent is a
// peak, its ties ridges down from it, each tied agent part-way up its ridge;
// what stands higher grows and moves out from the peak, an agent neither
// hovered nor tied steps back. The faces the fold raises are drawn in the
// paper's own tone, lighter where they face the light, darker where they turn
// away. At rest the crew can be lit too: every agent its own peak, or the
// whole crew one terrain (owner 2026-11-12: "do both, so the real effect can
// be seen").

// Fold heights: the peak, a tied agent on its ridge, the ground the fold sinks to.
const (
	FoldPeak   = 1.0
	FoldRidge  = 0.55
	FoldGround = -0.3
	FoldDepth  = 0.16
	FoldReach  = 260.0
)

// Fold is where the fold carries a point (DX, DY, in the crew's units), how
// much what stands there grows (K), and how high it stands (H).
type Fold struct{ DX, DY, K, H float64 }

// FoldFace is one face the fold raises: its corners, the peak first, and how
// squarely it faces the light (0 to 1).
type FoldFace struct {
	Pts   [3]Pos
	Light float64
}

// The light at rest: how strong it is under a hovered fold's.
var foldAtRest = map[string]float64{"every": 0.55, "terrain": 0.85}

type foldSpoke struct {
	r   Pos
	id  string
	ang float64
	len float64
}

// sortSpokes orders spokes round the turn, as Array.sort (stable) does.
func sortSpokes(s []foldSpoke) {
	sort.SliceStable(s, func(i, j int) bool { return s[i].ang < s[j].ang })
}

func spokesOf(peak Pos, ridges []Pos) []foldSpoke {
	var out []foldSpoke
	for _, r := range ridges {
		q := foldSpoke{r: r, ang: math.Atan2(r.Y-peak.Y, r.X-peak.X), len: math.Hypot(r.X-peak.X, r.Y-peak.Y)}
		if q.len > 1 {
			out = append(out, q)
		}
	}
	sortSpokes(out)
	return out
}

// gapOf is the angle from one spoke round to the next: a whole turn where they meet.
func gapOf(one, two float64) float64 {
	g := math.Mod(two-one+2*math.Pi, 2*math.Pi)
	if g == 0 {
		return 2 * math.Pi
	}
	return g
}

// FoldHeight is the fold's height at p: on the face between the two ridges p
// lies between, or a cone where no two close round it.
func FoldHeight(p, peak Pos, ridges []Pos) float64 {
	vx, vy := p.X-peak.X, p.Y-peak.Y
	far := math.Hypot(vx, vy)
	if far < 1e-6 {
		return FoldPeak
	}
	spokes := spokesOf(peak, ridges)
	reach := FoldReach
	if len(spokes) > 0 {
		t := 0.0
		for _, q := range spokes {
			t += q.len
		}
		reach = t / float64(len(spokes))
	}
	cone := FoldPeak - (FoldPeak-FoldRidge)*far/reach
	if len(spokes) < 2 {
		return math.Max(FoldGround, cone)
	}
	ang := math.Atan2(vy, vx)
	next := -1
	for i, q := range spokes {
		if q.ang > ang {
			next = i
			break
		}
	}
	oneAt, twoAt := next-1, next
	if next <= 0 {
		oneAt = len(spokes) - 1
	}
	if next == -1 {
		twoAt = 0
	}
	one, two := spokes[oneAt], spokes[twoAt]
	// A face wider than a half turn is the fold's open side: a cone there, not a plane run off to the sky.
	if gapOf(one.ang, two.ang) >= math.Pi-0.05 {
		return math.Max(FoldGround, cone)
	}
	ax, ay := one.r.X-peak.X, one.r.Y-peak.Y
	bx, by := two.r.X-peak.X, two.r.Y-peak.Y
	det := ax*by - ay*bx
	if math.Abs(det) < 1e-6 {
		return math.Max(FoldGround, cone)
	}
	drop := FoldRidge - FoldPeak
	gx := (drop*by - drop*ay) / det
	gy := (ax*drop - bx*drop) / det
	return math.Max(FoldGround, FoldPeak+gx*vx+gy*vy)
}

// FoldAt is where the fold carries p, and how much it grows there, seen from above the peak.
func FoldAt(p, peak Pos, ridges []Pos) Fold {
	h := FoldHeight(p, peak, ridges)
	k := 1 / (1 - FoldDepth*h)
	return Fold{DX: (p.X - peak.X) * (k - 1), DY: (p.Y - peak.Y) * (k - 1), K: k, H: h}
}

// The fold's height in px, to turn heights into slopes; and where the light
// comes from (top left, in front).
const foldFaceDepth = 140

var light3D = func() [3]float64 {
	v := [3]float64{-0.5, -0.7, 0.6}
	n := math.Sqrt(v[0]*v[0] + v[1]*v[1] + v[2]*v[2])
	return [3]float64{v[0] / n, v[1] / n, v[2] / n}
}()

// FoldFlatLight is how a face lying flat is lit: the paper's own tone.
var FoldFlatLight = light3D[2]

// litFace is a face through three points at their heights, lit by the way it turns.
func litFace(p0 Pos, z0 float64, p1 Pos, z1 float64, p2 Pos, z2 float64) FoldFace {
	u := [3]float64{p1.X - p0.X, p1.Y - p0.Y, (z1 - z0) * foldFaceDepth}
	v := [3]float64{p2.X - p0.X, p2.Y - p0.Y, (z2 - z0) * foldFaceDepth}
	n := [3]float64{u[1]*v[2] - u[2]*v[1], u[2]*v[0] - u[0]*v[2], u[0]*v[1] - u[1]*v[0]}
	m := math.Sqrt(n[0]*n[0] + n[1]*n[1] + n[2]*n[2])
	if m == 0 {
		m = 1
	}
	for i := range n {
		n[i] /= m
	}
	if n[2] < 0 {
		for i := range n {
			n[i] = -n[i]
		}
	}
	l := math.Max(0, n[0]*light3D[0]+n[1]*light3D[1]+n[2]*light3D[2])
	return FoldFace{Pts: [3]Pos{p0, p1, p2}, Light: jsRound(l*100) / 100}
}

// jsRound is Math.round: halves go up.
func jsRound(v float64) float64 { return math.Floor(v + 0.5) }

// FoldFaces are the faces the fold raises round peak: one between each two
// of its ties that close an angle, and a narrow one on a tie's open side, so
// every ridge has a face either way.
func FoldFaces(peak Pos, ridges []Pos) []FoldFace {
	spokes := spokesOf(peak, ridges)
	var out []FoldFace
	sliver := func(s foldSpoke, side float64) {
		w := math.Min(46, math.Max(14, s.len*0.22))
		normal := s.ang + side*math.Pi/2
		tip := Pos{(peak.X+s.r.X)/2 + w*math.Cos(normal), (peak.Y+s.r.Y)/2 + w*math.Sin(normal)}
		out = append(out, litFace(peak, FoldPeak, s.r, FoldRidge, tip, (FoldPeak+FoldRidge)/2-0.35))
	}
	if len(spokes) == 1 {
		sliver(spokes[0], 1)
		sliver(spokes[0], -1)
		return out
	}
	for i, one := range spokes {
		two := spokes[(i+1)%len(spokes)]
		if gapOf(one.ang, two.ang) < math.Pi-0.05 {
			out = append(out, litFace(peak, FoldPeak, one.r, FoldRidge, two.r, FoldRidge))
		} else {
			sliver(one, 1)
			sliver(two, -1)
		}
	}
	return out
}

// tiedTo is each agent's tied agents, in the order the ties first name them
// (a JS Map's order): the ids, and the ties each has.
func tiedTo(at map[string]Pos, ties []Tie) ([]string, map[string][]string) {
	var order []string
	near := map[string][]string{}
	add := func(a, b string) {
		if _, ok := near[a]; !ok {
			order = append(order, a)
		}
		near[a] = append(near[a], b)
	}
	for _, t := range ties {
		_, okA := at[t.A]
		_, okB := at[t.B]
		if t.A == t.B || !okA || !okB {
			continue
		}
		add(t.A, t.B)
		add(t.B, t.A)
	}
	return order, near
}

// TerrainFaces is the crew as one terrain: each agent as high as it has ties
// (a hub is a peak), and in each angle two of an agent's ties close a face
// out to their middles, so the faces from a tie's two ends meet on it.
func TerrainFaces(at map[string]Pos, ties []Tie) []FoldFace {
	order, near := tiedTo(at, ties)
	top := 1
	for _, id := range order {
		top = max(top, len(near[id]))
	}
	z := func(id string) float64 { return float64(len(near[id])) / float64(top) }
	var out []FoldFace
	for _, id := range order {
		list := near[id]
		if len(list) < 2 {
			continue
		}
		p := at[id]
		spokes := make([]foldSpoke, len(list))
		for i, n := range list {
			spokes[i] = foldSpoke{r: at[n], id: n, ang: math.Atan2(at[n].Y-p.Y, at[n].X-p.X)}
		}
		sortSpokes(spokes)
		for i, one := range spokes {
			two := spokes[(i+1)%len(spokes)]
			if gapOf(one.ang, two.ang) >= math.Pi-0.05 {
				continue
			}
			h1 := Pos{(p.X + one.r.X) / 2, (p.Y + one.r.Y) / 2}
			h2 := Pos{(p.X + two.r.X) / 2, (p.Y + two.r.Y) / 2}
			out = append(out, litFace(p, z(id), h1, (z(id)+z(one.id))/2-0.15, h2, (z(id)+z(two.id))/2-0.15))
		}
	}
	return out
}

// EveryFaces is every tied agent its own peak, its ties its ridges.
func EveryFaces(at map[string]Pos, ties []Tie) [][]FoldFace {
	order, near := tiedTo(at, ties)
	out := make([][]FoldFace, 0, len(order))
	for _, id := range order {
		spokes := make([]Pos, len(near[id]))
		for i, n := range near[id] {
			spokes[i] = at[n]
		}
		out = append(out, FoldFaces(at[id], spokes))
	}
	return out
}

// RestLight is the crew's light at rest for a light mode ("hover", "every",
// "terrain"), drawn where the agents rest: nothing for hover only.
func RestLight(mode string, at map[string]Pos, ties []Tie) []FoldFace {
	switch mode {
	case "terrain":
		return TerrainFaces(at, ties)
	case "every":
		var out []FoldFace
		for _, f := range EveryFaces(at, ties) {
			out = append(out, f...)
		}
		return out
	}
	return nil
}

// RestLightOpacity is how much of the light at rest shows: none for hover
// only or where it draws nothing, and giving way to a hovered fold (fw).
func RestLightOpacity(mode string, drawn bool, tieIn, fw float64) float64 {
	a, ok := foldAtRest[mode]
	if !ok || !drawn {
		return 0
	}
	return a * tieIn * (1 - fw)
}

// TieIn is how much the crew's ties (and so its light) show at the zoom's z and P.
func TieIn(z, P float64) float64 {
	in := 0.9
	if z <= 1 {
		in = M15Ramp(z, 0.55, 0.95) * 0.9
	}
	return in * (1 - M15Ramp(P, 0, 0.25)) * (1 - M15Ramp(z, 2, 2.2))
}

// FoldWeight is how far the fold round a hovered agent stands at amt (its
// eased arrival): at the crew only, never on the way to a card or the thumbnails.
func FoldWeight(amt, z, pc float64) float64 {
	return amt * M15Ramp(z, 0.8, 0.98) * (1 - M15Ramp(z, 1.05, 1.3)) * (1 - pc)
}

// CrewFold is the fold round hovered at weight fw over the crew resting at
// rest: what each agent's place becomes, and the faces it raises.
type CrewFold struct {
	FW     float64
	Peak   string
	onFold map[string]bool
	peak   Pos
	ridges []Pos
}

// NewCrewFold reckons the fold round hovered (an agent of rest) at weight fw; none when fw is 0.
func NewCrewFold(rest map[string]Pos, ties []Tie, hovered string, fw float64) CrewFold {
	peak, ok := rest[hovered]
	if !ok || fw <= 0 {
		return CrewFold{}
	}
	f := CrewFold{FW: fw, Peak: hovered, peak: peak, onFold: map[string]bool{}}
	var order []string
	for _, t := range ties {
		other := ""
		switch hovered {
		case t.A:
			other = t.B
		case t.B:
			other = t.A
		default:
			continue
		}
		if !f.onFold[other] {
			f.onFold[other] = true
			order = append(order, other)
		}
	}
	for _, id := range order {
		if p, ok := rest[id]; ok {
			f.ridges = append(f.ridges, p)
		}
	}
	return f
}

// FoldedAgent is an agent on the fold: moved by (DX, DY), grown by K, lifted
// off the page by Lift (its shadow), and Back: how much of it shows (one
// neither hovered nor tied to it steps back).
type FoldedAgent struct{ DX, DY, K, Lift, Back float64 }

// Agent is where the fold takes the agent id resting at mid.
func (f CrewFold) Agent(id string, mid Pos) FoldedAgent {
	if f.FW <= 0 {
		return FoldedAgent{K: 1, Back: 1}
	}
	fold := FoldAt(mid, f.peak, f.ridges)
	out := FoldedAgent{DX: f.FW * fold.DX, DY: f.FW * fold.DY, K: 1 + f.FW*(fold.K-1), Lift: math.Max(0, fold.H) * f.FW, Back: 1}
	if id != f.Peak && !f.onFold[id] {
		out.Back = 1 - 0.45*f.FW
	}
	return out
}

// Faces are the fold's faces where the fold takes the agents when it is all
// the way up: brought in by their opacity alone (fw · tieIn), the same drawing
// easing in or out.
func (f CrewFold) Faces() []FoldFace {
	if f.FW <= 0 {
		return nil
	}
	up := make([]Pos, len(f.ridges))
	for i, p := range f.ridges {
		d := FoldAt(p, f.peak, f.ridges)
		up[i] = Pos{p.X + d.DX, p.Y + d.DY}
	}
	return FoldFaces(f.peak, up)
}

// FoldTone is how a face is drawn in the paper: toward white (lit) or black
// (turned away), by share percent; a face lying flat is the paper itself.
func FoldTone(f FoldFace) (white bool, share int) {
	tone := math.Max(-1, math.Min(1, (f.Light-FoldFlatLight)*2.4))
	if tone >= 0 {
		return true, int(jsRound(tone * 55))
	}
	return false, int(jsRound(-tone * 35))
}

// FoldRim is the middle of a face's far edge: its gradient runs from the peak to it.
func FoldRim(f FoldFace) Pos {
	return Pos{(f.Pts[1].X + f.Pts[2].X) / 2, (f.Pts[1].Y + f.Pts[2].Y) / 2}
}

// FoldStops are the face's gradient alphas along peak → rim (offsets 0, .6, 1).
var FoldStops = [3]struct{ At, Alpha float64 }{{0, 0.9}, {0.6, 0.55}, {1, 0.1}}
