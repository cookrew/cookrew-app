package app

import (
	"math"
	"strconv"
	"strings"
)

// The rest of skin-look.ts's textures: hills, fibres, crackle, curtains,
// halftone and facets (skin_look.go has the specks, stars and petals).

func skinHills(color string, dark bool) skinLayer {
	const w, h = 1200.0, 420.0
	var defs, body strings.Builder
	for k := 0; k < 4; k++ {
		fk := float64(k)
		base := h * (0.42 + 0.13*fk)
		amp := h * (0.2 - 0.02*fk)
		var d strings.Builder
		d.WriteString("M0 " + jsNum(h))
		for x := 0; x <= int(w); x += 8 {
			fx := float64(x)
			f := (fx/w)*(1.6+0.5*fk) + fk*3.7
			y := 0.55*math.Sin(f*2.1+1.3*fk) + 0.28*math.Sin(f*5.3+fk) + 0.12*math.Sin(f*11.7+2*fk) + 0.05*math.Sin(f*29)
			y = jsSign(y) * math.Pow(math.Abs(y), 0.8)
			d.WriteString("L" + strconv.Itoa(x) + " " + skinN1(base-amp*y))
		}
		d.WriteString("L" + jsNum(w) + " " + jsNum(h) + "Z")
		a := (0.05 + 0.028*fk)
		if dark {
			a *= 0.8
		} else {
			a *= 1
		}
		id := strconv.Itoa(k)
		defs.WriteString("<linearGradient id='h" + id + "' x1='0' y1='0' x2='0' y2='1'><stop offset='0' stop-color='" + color + "' stop-opacity='" + jsToFixed(a, 3) + "'/><stop offset='.35' stop-color='" + color + "' stop-opacity='" + jsToFixed(a*0.5, 3) + "'/><stop offset='.8' stop-color='" + color + "' stop-opacity='0'/></linearGradient>")
		body.WriteString("<path d='" + d.String() + "' fill='url(#h" + id + ")'/>")
	}
	return skinLayer{Image: skinSVGURL(w, h, "<defs>"+defs.String()+"</defs>"+body.String(), "none"), Size: "100% 46%", Position: "bottom center", Repeat: "no-repeat"}
}

// jsSign is Math.sign.
func jsSign(x float64) float64 {
	switch {
	case x > 0:
		return 1
	case x < 0:
		return -1
	}
	return x
}

func skinFibres(color string) skinLayer {
	const tile = 300.0
	var d strings.Builder
	for i := 0; i < 26; i++ {
		x, y := skinHash(4*i)*tile, skinHash(4*i+1)*tile
		ang := skinHash(4*i+2) * math.Pi
		l := 6 + skinHash(4*i+3)*14
		d.WriteString("M" + skinN1(x) + " " + skinN1(y) + "l" + skinN1(l*math.Cos(ang)) + " " + skinN1(l*math.Sin(ang)))
	}
	return skinLayer{Image: skinSVGURL(tile, tile, "<path d='"+d.String()+"' stroke='"+color+"' stroke-opacity='.06' stroke-width='.8' fill='none'/>", ""), Size: "300px 300px", Repeat: "repeat"}
}

func skinCrackle(color string) skinLayer {
	const tile = 640.0
	var d strings.Builder
	for i := 0; i < 14; i++ {
		x, y := skinHash(5*i)*tile, skinHash(5*i+1)*tile
		ang := skinHash(5*i+2) * math.Pi * 2
		d.WriteString("M" + skinN1(x) + " " + skinN1(y))
		for j := 0; j < 6; j++ {
			ang += (skinHash(5*i+3+j*13) - 0.5) * 1.7
			l := 22 + skinHash(5*i+4+j*29)*46
			x += l * math.Cos(ang)
			y += l * math.Sin(ang)
			d.WriteString("L" + skinN1(x) + " " + skinN1(y))
		}
	}
	return skinLayer{Image: skinSVGURL(tile, tile, "<path d='"+d.String()+"' stroke='"+color+"' stroke-opacity='.08' stroke-width='.8' fill='none'/>", ""), Size: "640px 640px", Repeat: "repeat"}
}

func skinCurtains(colors []string) skinLayer {
	const w, h, step = 1200.0, 700.0, 10
	var defs, body strings.Builder
	for k, color := range colors {
		fk := float64(k)
		id := strconv.Itoa(k)
		defs.WriteString("<linearGradient id='a" + id + "' x1='0' y1='0' x2='0' y2='1'><stop offset='0' stop-color='" + color + "' stop-opacity='0'/><stop offset='.18' stop-color='" + color + "'/><stop offset='.55' stop-color='" + color + "' stop-opacity='.35'/><stop offset='1' stop-color='" + color + "' stop-opacity='0'/></linearGradient>")
		for x := 0; x < int(w); x += step {
			f := float64(x) / w
			top := h * (0.03 + 0.05*fk + 0.05*math.Sin(f*5.5+fk*2.1))
			fold := 0.5 + 0.5*math.Sin(f*9+fk*1.7+2*math.Sin(f*4+fk))
			ray := 0.6 + 0.4*math.Sin(f*140+fk*3+6*math.Sin(f*17))
			a := fold * fold * ray * (0.15 - 0.03*fk)
			if a < 0.01 {
				continue
			}
			body.WriteString("<rect x='" + strconv.Itoa(x) + "' y='" + skinN1(top) + "' width='" + strconv.Itoa(step) + "' height='" + skinN1(h*(0.16+0.2*fold)) + "' fill='url(#a" + id + ")' opacity='" + jsToFixed(a, 3) + "'/>")
		}
	}
	return skinLayer{Image: skinSVGURL(w, h, "<defs>"+defs.String()+"</defs>"+body.String(), "none"), Size: "100% 100%", Position: "top center", Repeat: "no-repeat"}
}

func skinHalftone(color string, a float64, corner string) skinLayer {
	const side, pitch = 460.0, 9.0
	cx, cy := 0.0, side
	if corner == "right" {
		cx = side
	}
	// A Map keeps its keys in the order they first came.
	var order []float64
	buckets := map[float64]*strings.Builder{}
	for gy := 0; float64(gy)*pitch < side; gy++ {
		for gx := 0; float64(gx)*pitch < side; gx++ {
			x := float64(gx)*pitch + float64(gy%2)*(pitch/2)
			y := float64(gy) * pitch
			d := math.Hypot(x-cx, y-cy) / side
			if d >= 1 {
				continue
			}
			s := jsRound((1-d)*(1-d)*6.5*2) / 2
			if s < 1 {
				continue
			}
			b, ok := buckets[s]
			if !ok {
				b = &strings.Builder{}
				buckets[s] = b
				order = append(order, s)
			}
			b.WriteString("M" + skinN1(x) + " " + jsNum(y) + "h0")
		}
	}
	var body strings.Builder
	for _, s := range order {
		body.WriteString("<path d='" + buckets[s].String() + "' stroke-width='" + jsNum(s) + "'/>")
	}
	return skinLayer{
		Image:    skinSVGURL(side, side, "<g stroke='"+color+"' stroke-opacity='"+jsNum(a)+"' stroke-linecap='round' fill='none'>"+body.String()+"</g>", ""),
		Size:     "460px 460px",
		Position: "bottom " + corner,
		Repeat:   "no-repeat",
	}
}

func skinFacets() skinLayer {
	return skinLayer{
		Image: skinSVGURL(100, 100,
			"<defs><linearGradient id='f' x1='1' y1='0' x2='0' y2='1'><stop offset='0' stop-color='#fff' stop-opacity='.055'/><stop offset='1' stop-color='#fff' stop-opacity='.01'/></linearGradient>"+
				"<linearGradient id='g' x1='0' y1='0' x2='0' y2='1'><stop offset='0' stop-color='#fff' stop-opacity='.03'/><stop offset='1' stop-color='#fff' stop-opacity='.005'/></linearGradient></defs>"+
				"<path d='M52 0H100V62Z' fill='url(#f)'/><path d='M0 45L42 100H0Z' fill='url(#g)'/>"+
				"<path d='M52 0L100 62M0 45L42 100' stroke='#fff' stroke-opacity='.07' stroke-width='1' vector-effect='non-scaling-stroke' fill='none'/>",
			"none"),
		Size:   "100% 100%",
		Repeat: "no-repeat",
	}
}

// skinLayered is skin-look.ts · layered: the layers as the four background
// properties, the overview's grain under them all when grain is on.
func skinLayered(layers []skinLayer, grain bool) [4]string {
	all := layers
	if grain {
		all = append(append([]skinLayer(nil), layers...), skinLayer{Image: "radial-gradient(var(--zv-grain) 1px, transparent 1px)", Size: "3px 3px", Repeat: "repeat"})
	}
	or := func(v, d string) string {
		if v == "" {
			return d
		}
		return v
	}
	var img, size, pos, rep []string
	for _, l := range all {
		img = append(img, l.Image)
		size = append(size, or(l.Size, "auto"))
		pos = append(pos, or(l.Position, "0 0"))
		rep = append(rep, or(l.Repeat, "repeat"))
	}
	return [4]string{strings.Join(img, ",\n    "), strings.Join(size, ", "), strings.Join(pos, ", "), strings.Join(rep, ", ")}
}
