package app

import (
	"math"
	"strconv"
	"strings"
)

// HOW EACH SKIN IS DRAWN (skins/skin-look.ts): a palette, the tokens derived
// from it, a face for what is named, and a texture on the ground. This file is
// the colour arithmetic and the textures, ported line for line and checked
// against the renderer (parity/oracle/skin-look.mjs, skin_look_oracle_test.go).
// The palettes are in skin_looks.go; the tokens and the swatch in skin_tokens.go.

// skinLayer is one CSS background layer: an image and where it lies. An empty
// field is the one the renderer leaves out (size auto, position 0 0, repeat).
type skinLayer struct {
	Image, Size, Position, Repeat string
}

// skinPal is skin-look.ts · Pal.
type skinPal struct {
	Dark                                     bool
	Paper, Paper2, Card, Sheet               string
	Ink, Ink2, Mute, Faint                   string
	Signal, Good, Warn, Blue, AI, Media, Dev string
}

// ── colour ──────────────────────────────────────────────────────────────

type skinRGB [3]float64

func skinParse(hex string) skinRGB {
	h := strings.Replace(hex, "#", "", 1)
	if len([]rune(h)) == 3 {
		var b strings.Builder
		for _, c := range h {
			b.WriteRune(c)
			b.WriteRune(c)
		}
		h = b.String()
	}
	var out skinRGB
	for i := 0; i < 3; i++ {
		part := ""
		if 2*i < len(h) {
			part = h[2*i : min(len(h), 2*i+2)]
		}
		out[i] = jsParseHex(part)
	}
	return out
}

// jsParseHex is parseInt(s, 16): the leading hex digits, NaN when there are none.
func jsParseHex(s string) float64 {
	n, digits := 0.0, 0
	for _, c := range s {
		var d int
		switch {
		case c >= '0' && c <= '9':
			d = int(c - '0')
		case c >= 'a' && c <= 'f':
			d = int(c-'a') + 10
		case c >= 'A' && c <= 'F':
			d = int(c-'A') + 10
		default:
			if digits == 0 {
				return math.NaN()
			}
			return n
		}
		n = n*16 + float64(d)
		digits++
	}
	if digits == 0 {
		return math.NaN()
	}
	return n
}

func skinHex(c skinRGB) string {
	var b strings.Builder
	b.WriteByte('#')
	for _, v := range c {
		v = jsRound(math.Min(255, math.Max(0, v)))
		s := "NaN"
		if !math.IsNaN(v) {
			s = strconv.FormatInt(int64(v), 16)
		}
		if len(s) < 2 {
			s = "0" + s
		}
		b.WriteString(s)
	}
	return b.String()
}

// skinMix is a toward b by t (0 is a, 1 is b).
func skinMix(a, b string, t float64) string {
	x, y := skinParse(a), skinParse(b)
	var out skinRGB
	for i := range out {
		// float64(...) rounds the product on its own, as JS does: no fused multiply-add.
		out[i] = x[i] + float64((y[i]-x[i])*t)
	}
	return skinHex(out)
}

// skinNum is +n.toFixed(digits), as a template literal writes it.
func skinNum(x float64, digits int) string {
	v, _ := strconv.ParseFloat(jsToFixed(x, digits), 64)
	return jsNum(v)
}

func skinAlpha(color string, a float64) string {
	c := skinParse(color)
	return "rgba(" + jsNum(c[0]) + ", " + jsNum(c[1]) + ", " + jsNum(c[2]) + ", " + skinNum(a, 3) + ")"
}

func skinLuminance(color string) float64 {
	c := skinParse(color)
	var lin [3]float64
	for i, v := range c {
		v /= 255
		if v <= 0.03928 {
			lin[i] = v / 12.92
		} else {
			lin[i] = math.Pow((v+0.055)/1.055, 2.4)
		}
	}
	return 0.2126*lin[0] + 0.7152*lin[1] + 0.0722*lin[2]
}

func skinContrast(a, b string) float64 {
	x, y := skinLuminance(a), skinLuminance(b)
	if y > x || math.IsNaN(x) && !math.IsNaN(y) {
		x, y = y, x
	}
	return (x + 0.05) / (y + 0.05)
}

// skinLegible is color, pushed away from ground until it reads as small text on it.
func skinLegible(color, ground string, least float64) string {
	away := "#ffffff"
	if skinLuminance(ground) > 0.4 {
		away = "#000000"
	}
	for t := 0.0; t <= 1; t += 0.05 {
		next := skinMix(color, away, t)
		if skinContrast(next, ground) >= least {
			return next
		}
	}
	return away
}

// skinOnFill is the palette's darker or lighter end, whichever reads better on fill.
func skinOnFill(fill string, p skinPal) string {
	darkEnd, lightEnd := p.Ink, p.Paper
	if p.Dark {
		darkEnd, lightEnd = p.Paper, p.Ink
	}
	if skinContrast(darkEnd, fill) >= skinContrast(lightEnd, fill) {
		return darkEnd
	}
	return lightEnd
}

// ── textures ────────────────────────────────────────────────────────────

// skinHash is bowel's fixed scatter: the same specks on every boot.
func skinHash(i int) float64 {
	x := uint32(i)*2654435761 ^ 0x9e3779b9
	x ^= x >> 15
	x *= 2246822519
	x ^= x >> 13
	return float64(x%10000) / 10000
}

func skinN1(v float64) string { return jsNum(jsRound(v*10) / 10) }

// skinSVGURL is svgUrl: an SVG as a CSS image, the characters a url() cannot carry escaped.
func skinSVGURL(width, height float64, body, aspect string) string {
	if aspect == "" {
		aspect = "xMidYMid meet"
	}
	w, h := jsNum(width), jsNum(height)
	svg := "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 " + w + " " + h + "' width='" + w + "' height='" + h + "' preserveAspectRatio='" + aspect + "'>" + body + "</svg>"
	return `url("data:image/svg+xml,` + svgEscaper.Replace(svg) + `")`
}

var svgEscaper = strings.NewReplacer("%", "%25", "#", "%23", "<", "%3C", ">", "%3E", `"`, "%22", "{", "%7B", "}", "%7D", "\n", "%0A")

func skinVignette(color string, a float64) skinLayer {
	return skinLayer{Image: "radial-gradient(ellipse at center, " + skinAlpha(color, 0) + " 0%, " + skinAlpha(color, 0) + " 55%, " + skinAlpha(color, a) + " 100%)"}
}

func skinGlowAt(x, y, reach, color string, a float64) skinLayer {
	return skinLayer{Image: "radial-gradient(circle " + reach + " at " + x + " " + y + ", " + skinAlpha(color, a) + " 0%, " + skinAlpha(color, a*0.45) + " 40%, " + skinAlpha(color, 0) + " 100%)"}
}

func skinSpecks(color string, a float64, count, tile int) skinLayer {
	var body strings.Builder
	t := float64(tile)
	for i := 0; i < count; i++ {
		s := jsNum(1 + math.Floor(skinHash(i+7)*2))
		body.WriteString("<rect x='" + skinN1(skinHash(2*i)*t) + "' y='" + skinN1(skinHash(2*i+1)*t) + "' width='" + s + "' height='" + s + "'/>")
	}
	px := jsNum(t) + "px"
	return skinLayer{Image: skinSVGURL(t, t, "<g fill='"+color+"' fill-opacity='"+jsNum(a)+"'>"+body.String()+"</g>", ""), Size: px + " " + px, Repeat: "repeat"}
}

func skinStars(color string, count int, w, h float64) skinLayer {
	var body strings.Builder
	for i := 0; i < count; i++ {
		v := skinHash(3*i + 1)
		r := (1 + math.Floor(skinHash(3*i+2)*2.2)) / 2
		body.WriteString("<circle cx='" + skinN1(skinHash(3*i)*w) + "' cy='" + skinN1(v*v*h) + "' r='" + jsNum(r) + "' fill-opacity='" + jsToFixed(0.18+0.3*skinHash(i+5)*(1-v), 2) + "'/>")
	}
	return skinLayer{Image: skinSVGURL(w, h, "<g fill='"+color+"'>"+body.String()+"</g>", "xMidYMin slice"), Size: "100% 100%", Position: "top center", Repeat: "no-repeat"}
}

func skinPetalPath(x, y, size, angle float64) string {
	cos, sin := math.Cos(angle), math.Sin(angle)
	at := func(px, py float64) string {
		return skinN1(x+px*cos-py*sin) + " " + skinN1(y+px*sin+py*cos)
	}
	l, w := size, size*0.62
	return "M" + at(0, 0) + "C" + at(-w, -l*0.45) + " " + at(-w*0.5, -l) + " " + at(-w*0.12, -l*0.92) +
		"L" + at(0, -l*0.8) + "L" + at(w*0.12, -l*0.92) + "C" + at(w*0.5, -l) + " " + at(w, -l*0.45) + " " + at(0, 0) + "Z"
}

func skinPetals(color string) skinLayer {
	const side = 720.0
	var body strings.Builder
	for i := 0; i < 16; i++ {
		u, v := skinHash(3*i), skinHash(3*i+1)
		size := 6 + skinHash(3*i+2)*8
		a := 0.12 + 0.16*(1-v)
		body.WriteString("<path d='" + skinPetalPath((1-u*u)*side, v*v*side, size, skinHash(i+11)*math.Pi*2) + "' fill-opacity='" + jsToFixed(a, 2) + "'/>")
	}
	return skinLayer{Image: skinSVGURL(side, side, "<g fill='"+color+"'>"+body.String()+"</g>", ""), Size: "720px 720px", Position: "top right", Repeat: "no-repeat"}
}
