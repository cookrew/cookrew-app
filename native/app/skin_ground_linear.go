package app

import (
	"fmt"
	"regexp"
	"strconv"
	"strings"
)

// The CSS linear gradients the skins use (phosphor's scan lines, neon's top
// line, blueprint's grid, dusk's warm horizon) as SVG gradients.

var svgSizeRe = regexp.MustCompile(`width='[\d.]+' height='[\d.]+'`)

type cssStop struct {
	color string // an SVG colour
	alpha string
	at    []float64 // px along the line; empty when the stop names none
	pct   []bool
}

// splitTop splits s at the commas outside parentheses.
func splitTop(s string) []string {
	var out []string
	depth, from := 0, 0
	for i, r := range s {
		switch r {
		case '(':
			depth++
		case ')':
			depth--
		case ',':
			if depth == 0 {
				out = append(out, strings.TrimSpace(s[from:i]))
				from = i + 1
			}
		}
	}
	return append(out, strings.TrimSpace(s[from:]))
}

func parseStop(s string) cssStop {
	var st cssStop
	rest := s
	switch {
	case strings.HasPrefix(s, "rgba("):
		end := strings.IndexByte(s, ')')
		p := strings.Split(s[5:end], ",")
		for i := range p {
			p[i] = strings.TrimSpace(p[i])
		}
		st.color, st.alpha = "rgb("+p[0]+","+p[1]+","+p[2]+")", p[3]
		rest = s[end+1:]
	default:
		f := strings.Fields(s)
		st.color, st.alpha = f[0], "1"
		if f[0] == "transparent" {
			st.color, st.alpha = "rgb(0,0,0)", "0"
		}
		rest = strings.TrimPrefix(s, f[0])
	}
	for _, f := range strings.Fields(rest) {
		if v, ok := strings.CutSuffix(f, "%"); ok {
			n, _ := strconv.ParseFloat(v, 64)
			st.at, st.pct = append(st.at, n), append(st.pct, true)
		} else {
			n, _ := strconv.ParseFloat(strings.TrimSuffix(f, "px"), 64)
			st.at, st.pct = append(st.at, n), append(st.pct, false)
		}
	}
	return st
}

// linearSVG draws a (repeating-)linear-gradient into tw×th DIPs.
func linearSVG(img string, tw, th float64) (string, bool) {
	repeating := strings.HasPrefix(img, "repeating-")
	open := strings.IndexByte(img, '(')
	parts := splitTop(img[open+1 : len(img)-1])
	dir := "to bottom"
	if p := parts[0]; strings.HasPrefix(p, "to ") || strings.HasSuffix(p, "deg") {
		dir, parts = p, parts[1:]
	}
	horizontal := dir == "to right" || dir == "90deg"
	if !horizontal && dir != "to bottom" && dir != "180deg" {
		return "", false
	}
	length := th
	if horizontal {
		length = tw
	}
	// Every stop's positions in px; one with none is spread as CSS spreads it
	// (the first at 0, the last at the end, the ones between evenly).
	type at struct {
		color, alpha string
		px           float64
	}
	var stops []at
	var loose []int
	for i, s := range parts {
		st := parseStop(s)
		if len(st.at) == 0 {
			switch i {
			case 0:
				stops = append(stops, at{st.color, st.alpha, 0})
			case len(parts) - 1:
				stops = append(stops, at{st.color, st.alpha, length})
			default:
				loose = append(loose, len(stops))
				stops = append(stops, at{st.color, st.alpha, -1})
			}
			continue
		}
		for j, v := range st.at {
			if st.pct[j] {
				v = v / 100 * length
			}
			stops = append(stops, at{st.color, st.alpha, v})
		}
	}
	for _, i := range loose {
		// Between its neighbours (the skins have at most one loose stop in a row).
		stops[i].px = (stops[i-1].px + stops[i+1].px) / 2
	}
	end := length
	spread := ""
	if repeating {
		end = stops[len(stops)-1].px
		spread = ` spreadMethod="repeat"`
	}
	if end <= 0 {
		return "", false
	}
	var b strings.Builder
	for _, s := range stops {
		fmt.Fprintf(&b, `<stop offset="%g" stop-color="%s" stop-opacity="%s"/>`, s.px/end, s.color, s.alpha)
	}
	x2, y2 := 0.0, end
	if horizontal {
		x2, y2 = end, 0
	}
	return fmt.Sprintf(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 %g %g" width="%g" height="%g" preserveAspectRatio="none"><defs><linearGradient id="l" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="%g" y2="%g"%s>%s</linearGradient></defs><rect width="%g" height="%g" fill="url(#l)"/></svg>`,
		tw, th, tw, th, x2, y2, spread, b.String(), tw, th), true
}
