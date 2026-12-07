package app

import (
	"fmt"
	"math"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf16"
)

// The brush an agent's status is written with: src/renderer/src/zoom/
// ink-marks.ts, ported for the marks a face's status draws (the shell's
// prompt, the working and waiting rings, done's tick, offline's z). The path
// strings are the TS's to the character (ink_oracle_test.go), so a face can
// be re-inked for any agent's seed and any size's weight.

type pt struct{ x, y, p float64 }

const tau = math.Pi * 2

func arc(cx, cy, r0, a0, a1, p0, p1, r1 float64) []pt {
	n := max(8, int(math.Ceil(math.Abs(a1-a0)/0.12)))
	out := make([]pt, 0, n+1)
	for i := 0; i <= n; i++ {
		u := float64(i) / float64(n)
		a := a0 + (a1-a0)*u
		r := r0 + (r1-r0)*u
		out = append(out, pt{cx + r*math.Cos(a), cy + r*math.Sin(a), p0 + (p1-p0)*u})
	}
	return out
}

func spline(pts []pt) []pt {
	var out []pt
	for i := 0; i < len(pts)-1; i++ {
		p0 := pts[max(0, i-1)]
		p1, p2 := pts[i], pts[i+1]
		p3 := p2
		if i+2 < len(pts) {
			p3 = pts[i+2]
		}
		steps := max(2, int(math.Ceil(math.Hypot(p2.x-p1.x, p2.y-p1.y)/0.8)))
		for s := 0; s < steps; s++ {
			t := float64(s) / float64(steps)
			t2 := t * t
			t3 := t2 * t
			c := func(a, b, cc, d float64) float64 {
				return 0.5 * (2*b + (-a+cc)*t + (2*a-5*b+4*cc-d)*t2 + (-a+3*b-3*cc+d)*t3)
			}
			out = append(out, pt{c(p0.x, p1.x, p2.x, p3.x), c(p0.y, p1.y, p2.y, p3.y), p1.p + (p2.p-p1.p)*t})
		}
	}
	return append(out, pts[len(pts)-1])
}

func linear(pts []pt) []pt {
	line := append([]pt(nil), pts...)
	for pass := 0; pass < 2; pass++ {
		next := []pt{line[0]}
		for i := 0; i < len(line)-1; i++ {
			a, b := line[i], line[i+1]
			next = append(next, pt{0.75*a.x + 0.25*b.x, 0.75*a.y + 0.25*b.y, 0.75*a.p + 0.25*b.p})
			next = append(next, pt{0.25*a.x + 0.75*b.x, 0.25*a.y + 0.75*b.y, 0.25*a.p + 0.75*b.p})
		}
		line = append(next, line[len(line)-1])
	}
	var out []pt
	for i := 0; i < len(line)-1; i++ {
		a, b := line[i], line[i+1]
		steps := max(1, int(math.Ceil(math.Hypot(b.x-a.x, b.y-a.y)/0.8)))
		for s := 0; s < steps; s++ {
			t := float64(s) / float64(steps)
			out = append(out, pt{a.x + (b.x-a.x)*t, a.y + (b.y-a.y)*t, a.p + (b.p-a.p)*t})
		}
	}
	return append(out, line[len(line)-1])
}

func resample(line []pt) []pt {
	const step = 0.55
	out := []pt{line[0]}
	carry := 0.0
	for i := 1; i < len(line); i++ {
		a, b := line[i-1], line[i]
		l := math.Hypot(b.x-a.x, b.y-a.y)
		if l == 0 {
			continue
		}
		d := step - carry
		for d <= l {
			t := d / l
			out = append(out, pt{a.x + (b.x-a.x)*t, a.y + (b.y-a.y)*t, a.p + (b.p-a.p)*t})
			d += step
		}
		carry = l - (d - step)
	}
	return append(out, line[len(line)-1])
}

const land = -1.95

var cornerAtPt = struct{ x, y float64 }{86, 14}

func atCorner(pts []pt) []pt {
	out := make([]pt, len(pts))
	for i, p := range pts {
		out[i] = pt{cornerAtPt.x + p.x, cornerAtPt.y + p.y, p.p}
	}
	return out
}

// strokeLine is ink-marks.ts · strokeOf for the marks a face's status draws.
func strokeLine(name string) []pt {
	switch name {
	case "shell":
		return resample(linear([]pt{{22, 29, 0.55}, {36, 40, 1.05}, {49, 50, 0.95}, {36, 60, 1.05}, {22, 71, 0.55}, {36, 73.5, 0.22}, {53, 75, 0.6}, {67, 75, 1.05}, {83, 74, 0.7}}))
	case "ringWorking":
		return resample(spline(arc(50, 50.5, 44.7, land+tau*0.3, land, 1.25, 0.4, 44.7)))
	case "ringWaiting":
		return resample(spline(arc(50, 50.5, 45.2, land, land+tau*1.06, 1.3, 0.75, 44)))
	case "tick":
		return resample(linear(atCorner([]pt{{-12, 0, 0.7}, {-4, 9.5, 1.15}, {-4, 9.5, 1.15}, {14, -13.5, 0.4}})))
	case "zee":
		return resample(linear(atCorner([]pt{{-7.8, -8.2, 0.75}, {7.2, -8.9, 1}, {7.2, -8.9, 1}, {-7.8, 7.9, 1.05}, {-7.8, 7.9, 1.05}, {8.4, 7.2, 0.6}})))
	}
	return nil
}

type brushOpts struct{ width, nib, angle, jitter, dry, seed float64 }

var defaultBrush = brushOpts{width: 5.2, nib: 0.55, angle: -0.6, jitter: 0.12, dry: 0.22, seed: 7}

func noise(i, seed float64) float64 {
	return 0.5*math.Sin(i*0.31+seed) + 0.3*math.Sin(i*0.087+seed*1.7) + 0.2*math.Sin(i*1.13+seed*0.4)
}

func widthAt(line []pt, i int, o brushOpts) float64 {
	n := len(line)
	u := float64(i) / float64(n-1)
	prev, next := line[max(0, i-2)], line[min(n-1, i+2)]
	theta := math.Atan2(next.y-prev.y, next.x-prev.x)
	nib := 1 - o.nib + o.nib*math.Abs(math.Sin(theta-o.angle))
	landing := 1.0
	if u < 0.04 {
		landing = 0.6 + 0.4*(u/0.04)
	}
	lift := 1.0
	if u > 0.86 {
		lift = math.Pow(math.Max(0, (1-u)/0.14), 0.65)
	}
	return math.Max(0.12, (o.width/2)*nib*landing*lift*line[i].p*(1+o.jitter*noise(float64(i), o.seed)))
}

// toFixed2 is Number.prototype.toFixed(2): the nearest, the larger on a tie.
func toFixed2(x float64) string {
	s := strconv.FormatFloat(x, 'f', 2, 64)
	// Go breaks an exact tie to even; JS to the larger magnitude. Ties are exact binary values only.
	if r := x * 100; r == math.Trunc(r)+0.5 || r == math.Trunc(r)-0.5 {
		v := math.Floor(math.Abs(r)) + 1
		if x < 0 {
			v = -v
		}
		s = strconv.FormatFloat(v/100, 'f', 2, 64)
	}
	if s == "-0.00" && x > -0.005 && x <= 0 {
		return s
	}
	return s
}

// jsNum is a number as JS writes it into an attribute (String(n)).
func jsNum(x float64) string {
	if x == math.Trunc(x) && math.Abs(x) < 1e21 {
		return strconv.FormatFloat(x, 'f', -1, 64)
	}
	return strconv.FormatFloat(x, 'f', -1, 64)
}

type brushPaths struct {
	body, bristles  string
	dropX, dropY, r float64
}

// brushPath is ink-marks.ts · brushPath.
func brushPath(name string, o brushOpts) brushPaths {
	line := strokeLine(name)
	n := len(line)
	dryFrom := int(math.Floor(float64(n-1) * (1 - o.dry)))
	bodyEnd := min(n, max(2, dryFrom+int(math.Floor(float64(n-dryFrom)*0.35))))
	var left, right []string
	type nw struct{ nx, ny, w float64 }
	widths := make([]nw, n)
	for i := 0; i < n; i++ {
		a, b := line[max(0, i-1)], line[min(n-1, i+1)]
		l := math.Hypot(b.x-a.x, b.y-a.y)
		if l == 0 {
			l = 1
		}
		nx, ny := -(b.y-a.y)/l, (b.x-a.x)/l
		w := widthAt(line, i, o)
		widths[i] = nw{nx, ny, w}
		if i < bodyEnd {
			left = append(left, toFixed2(line[i].x+nx*w)+" "+toFixed2(line[i].y+ny*w))
			right = append(right, toFixed2(line[i].x-nx*w)+" "+toFixed2(line[i].y-ny*w))
		}
	}
	for i, j := 0, len(right)-1; i < j; i, j = i+1, j-1 {
		right[i], right[j] = right[j], right[i]
	}
	body := "M" + strings.Join(left, "L") + "L" + strings.Join(right, "L") + "Z"
	var bristles strings.Builder
	if o.dry > 0 {
		for k, f := range []float64{-0.78, -0.42, -0.1, 0.22, 0.55, 0.86} {
			kk := float64(k)
			stop := min(n, n-int(math.Floor(math.Mod(kk*37+o.seed*11, 23)*float64(n-dryFrom)*0.025)))
			pen := false
			for i := dryFrom; i < stop; i++ {
				if math.Sin(float64(i)*(0.21+kk*0.05)+kk*2.1+o.seed) > 0.72-(float64(i-dryFrom)/math.Max(1, float64(n-dryFrom)))*0.5 {
					pen = false
					continue
				}
				w := widths[i]
				if pen {
					bristles.WriteByte('L')
				} else {
					bristles.WriteByte('M')
				}
				bristles.WriteString(toFixed2(line[i].x+w.nx*w.w*f) + " " + toFixed2(line[i].y+w.ny*w.w*f))
				pen = true
			}
		}
	}
	return brushPaths{body: body, bristles: bristles.String(), dropX: line[0].x, dropY: line[0].y, r: widthAt(line, 3, o) * 1.15}
}

// seedOf is InkAvatar.tsx · seedOf: a steady small seed per agent.
func seedOf(id string) float64 {
	h := 7
	for _, u := range utf16.Encode([]rune(id)) {
		h = (h*17 + int(u)) % 23
	}
	return float64(5 + h)
}

// weightK is InkAvatar.tsx · WEIGHT: the smaller the face, the fatter the red.
var weightK = map[string]float64{"large": 1, "regular": 1.2, "small": 1.45, "mini": 1.9}

// statusStrokes is what InkAvatar.tsx inks for a status at a weight (name and options).
func statusStrokes(harness, status, weight string, seed float64) []struct {
	name string
	o    brushOpts
} {
	type st = struct {
		name string
		o    brushOpts
	}
	k := weightK[weight]
	with := func(width, dry float64) brushOpts {
		o := defaultBrush
		o.width, o.dry, o.seed = width, dry, seed
		return o
	}
	var out []st
	if harness == "shell" {
		w := 6.2
		if weight == "mini" {
			w = 9
		}
		out = append(out, st{"shell", with(w, defaultBrush.dry)})
	}
	const ride = 5.6
	switch status {
	case "working":
		out = append(out, st{"ringWorking", with(ride*1.08*k, 0.42)})
	case "waiting":
		out = append(out, st{"ringWaiting", with(ride*1.22*k, 0.08)})
	case "done":
		out = append(out, st{"tick", with(7, 0.28)})
	case "offline":
		out = append(out, st{"zee", with(4.3, 0.12)})
	}
	return out
}

func cornerTransform(k float64) string {
	return "translate(86 14) scale(" + jsNum(k) + ") translate(-86 -14)"
}

// reink rewrites a face rendered for seed0 at the large weight into the one
// for seed at weight: its status's strokes, their drops, and the corner
// mark's scale.
// poiFaceSVG turns a face's colours into the POI duotone: every colour becomes a step between the
// monitor's navy and the paper's cream by its luminance, so the artwork keeps its shape and the
// screen keeps one family of colour. Status is the LED over it (skin_poi.go · screenBox).
func poiFaceSVG(svg string) string {
	return poiColors.ReplaceAllStringFunc(svg, func(c string) string {
		r, g, b, ok := hexRgb(c)
		if !ok {
			_, err := fmt.Sscanf(c, "rgb(%d, %d, %d)", &r, &g, &b)
			if err != nil {
				return c
			}
		}
		l := (0.2126*float64(r) + 0.7152*float64(g) + 0.0722*float64(b)) / 255
		return hexRgbString(
			uint8(0x16+(0xf1-0x16)*l),
			uint8(0x26+(0xea-0x26)*l),
			uint8(0x4a+(0xd8-0x4a)*l),
		)
	})
}

var poiColors = regexp.MustCompile(`#[0-9a-fA-F]{6}|rgb\(\s*[0-9]+\s*,\s*[0-9]+\s*,\s*[0-9]+\s*\)`)

func hexRgb(s string) (uint8, uint8, uint8, bool) {
	var r, g, b uint8
	if _, err := fmt.Sscanf(s, "#%02x%02x%02x", &r, &g, &b); err != nil {
		return 0, 0, 0, false
	}
	return r, g, b, true
}

func hexRgbString(r, g, b uint8) string { return fmt.Sprintf("#%02x%02x%02x", r, g, b) }

func reink(svg, harness, status string, seed0, seed float64, weight string) string {
	if seed == seed0 && weight == "large" {
		return svg
	}
	olds := statusStrokes(harness, status, "large", seed0)
	news := statusStrokes(harness, status, weight, seed)
	var pairs []string
	var drops [][2]string // a drop's circle (found by its centre) and its new radius
	for i := range olds {
		a, b := brushPath(olds[i].name, olds[i].o), brushPath(news[i].name, news[i].o)
		pairs = append(pairs, `d="`+a.body+`"`, `d="`+b.body+`"`)
		if a.bristles != "" {
			pairs = append(pairs, `d="`+a.bristles+`"`, `d="`+b.bristles+`"`)
		}
		drops = append(drops, [2]string{`d="` + b.body + `"`, `<circle cx="` + jsNum(b.dropX) + `" cy="` + jsNum(b.dropY) + `" r="` + jsNum(b.r) + `"`})
	}
	if weight != "large" {
		pairs = append(pairs, cornerTransform(1), cornerTransform(weightK[weight]))
	}
	svg = strings.NewReplacer(pairs...).Replace(svg)
	// Each stroke's drop is the circle that follows its body (InkAvatar.tsx · Stroke):
	// rewrite its centre and radius there, whatever digits the template has.
	for _, d := range drops {
		var out strings.Builder
		rest := svg
		for {
			at := strings.Index(rest, d[0])
			if at < 0 {
				break
			}
			// The drop is the very next element after this path closes; a mask's copy of the body is followed by something else.
			tail := rest[at+len(d[0]):]
			closeAt := strings.Index(tail, "</path>")
			c := -1
			if closeAt >= 0 && !strings.Contains(tail[:closeAt], "<") && strings.HasPrefix(tail[closeAt+7:], "<circle cx=") {
				c = at + len(d[0]) + closeAt + 7
			}
			if c < 0 {
				out.WriteString(rest[:at+len(d[0])])
				rest = rest[at+len(d[0]):]
				continue
			}
			r := strings.Index(rest[c:], ` r="`) + c + 4
			end := strings.IndexByte(rest[r:], '"') + r + 1
			out.WriteString(rest[:c])
			out.WriteString(d[1])
			rest = rest[end:]
		}
		out.WriteString(rest)
		svg = out.String()
	}
	return svg
}

// poiInkSVG draws a glyph as one ink: every colour becomes ink, so a harness mark
// reads on the theme's card instead of carrying its own palette (skin_poi.go · machineFace).
func poiInkSVG(svg, ink string) string {
	return poiColors.ReplaceAllString(svg, ink)
}
