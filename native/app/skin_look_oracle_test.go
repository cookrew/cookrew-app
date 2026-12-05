package app

import (
	"encoding/json"
	"fmt"
	"math"
	"math/rand/v2"
	"strings"
	"testing"
)

// skin-look.ts against skin_look.go & co, value by value (parity/oracle/skin-look.mjs).

func skinRandHex(r *rand.Rand) string {
	const digits = "0123456789abcdefABCDEF"
	n := 6
	if r.IntN(4) == 0 {
		n = 3
	}
	var b strings.Builder
	b.WriteByte('#')
	for i := 0; i < n; i++ {
		b.WriteByte(digits[r.IntN(len(digits))])
	}
	return b.String()
}

// randWords mixes the characters that break ports: url() escapes, İ, CJK, emoji, quotes.
func skinRandWords(r *rand.Rand) string {
	pool := []string{"a", "Z", "0", " ", "%", "#", "<", ">", "\"", "'", "{", "}", "\n", "İ", "ı", "中文", "纸墨", "🎨", "👩‍💻", "\u00a0", "&", "/", "\\", "=", "url(", ")"}
	var b strings.Builder
	for i, n := 0, r.IntN(12); i < n; i++ {
		b.WriteString(pool[r.IntN(len(pool))])
	}
	return b.String()
}

func skinRandPal(r *rand.Rand) skinPal {
	h := func() string { return skinRandHex(r) }
	return skinPal{Dark: r.IntN(2) == 0, Paper: h(), Paper2: h(), Card: h(), Sheet: h(), Ink: h(), Ink2: h(), Mute: h(), Faint: h(), Signal: h(), Good: h(), Warn: h(), Blue: h(), AI: h(), Media: h(), Dev: h()}
}

func palJSON(p skinPal) map[string]any {
	return map[string]any{"dark": p.Dark, "paper": p.Paper, "paper2": p.Paper2, "card": p.Card, "sheet": p.Sheet, "ink": p.Ink, "ink2": p.Ink2, "mute": p.Mute, "faint": p.Faint, "signal": p.Signal, "good": p.Good, "warn": p.Warn, "blue": p.Blue, "ai": p.AI, "media": p.Media, "dev": p.Dev}
}

func layerJSON(l skinLayer) []string { return []string{l.Image, l.Size, l.Position, l.Repeat} }

func TestSkinLookOracle(t *testing.T) {
	r := rand.New(rand.NewPCG(14, 2026))
	var cases []map[string]any
	var gots []any
	add := func(c map[string]any, got any) { cases = append(cases, c); gots = append(gots, got) }

	add(map[string]any{"op": "catalog"}, func() any {
		var out [][]string
		for _, s := range skinCatalog {
			out = append(out, []string{s.ID, s.Name, s.Zh, s.Note, s.Mode, s.Accent})
		}
		return out
	}())
	ids := []string{"nope", "", "INK", "İnk", "墨", "🎨"}
	for _, s := range skinCatalog {
		ids = append(ids, s.ID)
	}
	for _, id := range ids {
		for _, night := range []bool{false, true} {
			info := skinOf(id)
			var swatch any
			if isSkinID(id) {
				sw := skinSwatchOf(id, night)
				swatch = []string{sw.Paper, sw.Card, sw.Ink, sw.Muted, sw.Accent, sw.OnAccent, sw.Display}
			}
			got := map[string]any{
				"info":    []any{info.ID, info.Name, info.Zh, info.Note, info.Mode, info.Accent, isSkinID(id)},
				"swatch":  swatch,
				"pal":     nil,
				"look":    nil,
				"tokens":  nil,
				"texture": [][]string{},
				"bare":    nil,
				"grain":   nil,
			}
			if isDrawnSkin(id) {
				p := skinPaletteOf(id, night)
				look := skinLooks[id]
				got["pal"] = palJSON(p)
				glassWords := ""
				if g := look.Glass; g != nil {
					glassWords = jsNum(g.Tint) + " " + jsNum(g.Blur) + " " + jsNum(g.Radius)
				}
				got["look"] = []string{look.Display, look.Body, look.Glow, glassWords}
				var toks [][]string
				for _, tk := range skinSumiTokens(p, info.Accent) {
					toks = append(toks, []string{tk.Name, tk.Value})
				}
				got["tokens"] = toks
				tex := skinTextureOf(id, night)
				var ls [][]string
				for _, l := range tex {
					ls = append(ls, layerJSON(l))
				}
				got["texture"] = ls
				bare, grain := skinLayered(tex, false), skinLayered(tex, true)
				got["bare"], got["grain"] = bare[:], grain[:]
			}
			add(map[string]any{"op": "skin", "id": id, "night": night}, got)
		}
	}
	for i := 0; i < 1500; i++ {
		a, b := skinRandHex(r), skinRandHex(r)
		tt := r.Float64()
		if i%10 == 0 {
			tt = float64(r.IntN(21)) / 20
		}
		least := []float64{3, 4.5, 4.6, 6, r.Float64() * 8}[r.IntN(5)]
		p := skinRandPal(r)
		add(map[string]any{"op": "colour", "a": a, "b": b, "t": tt, "min": least, "pal": map[string]any{"Dark": p.Dark, "Paper": p.Paper, "Paper2": p.Paper2, "Card": p.Card, "Sheet": p.Sheet, "Ink": p.Ink, "Ink2": p.Ink2, "Mute": p.Mute, "Faint": p.Faint, "Signal": p.Signal, "Good": p.Good, "Warn": p.Warn, "Blue": p.Blue, "AI": p.AI, "Media": p.Media, "Dev": p.Dev}},
			[]any{skinMix(a, b, tt), skinAlpha(a, tt), skinContrast(a, b), skinLegible(a, b, least), skinOnFill(a, p)})
	}
	for i := 0; i < 1500; i++ {
		n := r.IntN(5000)
		if i%3 == 0 {
			n = r.IntN(1 << 31)
		}
		x := (r.Float64() - 0.5) * 4000
		if i%4 == 0 {
			x = float64(r.IntN(4000)-2000) / 20
		}
		add(map[string]any{"op": "hash", "i": n, "x": x}, []any{skinHash(n), skinN1(x)})
	}
	aspects := []string{"", "none", "xMidYMin slice", "xMidYMid meet"}
	for i := 0; i < 800; i++ {
		w, h := float64(r.IntN(2000)+1), float64(r.IntN(2000)+1)
		body, asp := skinRandWords(r), aspects[r.IntN(len(aspects))]
		add(map[string]any{"op": "svg", "w": w, "h": h, "body": body, "aspect": asp}, skinSVGURL(w, h, body, asp))
	}
	for i := 0; i < 1200; i++ {
		col := skinRandWords(r)
		if r.IntN(2) == 0 {
			col = skinRandHex(r)
		}
		a := math.Round(r.Float64()*1000) / 1000
		var fn string
		var args []any
		var got skinLayer
		switch k := r.IntN(11); k {
		case 0:
			c := skinRandHex(r)
			fn, args, got = "vignette", []any{c, a}, skinVignette(c, a)
		case 1:
			c := skinRandHex(r)
			x, y, reach := fmt.Sprintf("%d%%", r.IntN(120)), fmt.Sprintf("%d%%", r.IntN(120)), fmt.Sprintf("%dvmax", r.IntN(80))
			fn, args, got = "glowAt", []any{x, y, reach, c, a}, skinGlowAt(x, y, reach, c, a)
		case 2:
			n, tile := r.IntN(150), r.IntN(400)+1
			fn, args, got = "specks", []any{col, a, n, tile}, skinSpecks(col, a, n, tile)
		case 3:
			n, w, h := r.IntN(150), float64(r.IntN(2000)+1), float64(r.IntN(1000)+1)
			fn, args, got = "stars", []any{col, n, w, h}, skinStars(col, n, w, h)
		case 4:
			fn, args, got = "petals", []any{col}, skinPetals(col)
		case 5:
			d := r.IntN(2) == 0
			fn, args, got = "hills", []any{col, d}, skinHills(col, d)
		case 6:
			fn, args, got = "fibres", []any{col}, skinFibres(col)
		case 7:
			fn, args, got = "crackle", []any{col}, skinCrackle(col)
		case 8:
			cs := []string{col, skinRandHex(r), skinRandWords(r)}[:r.IntN(3)+1]
			fn, args, got = "curtains", []any{cs}, skinCurtains(cs)
		case 9:
			corner := []string{"left", "right"}[r.IntN(2)]
			fn, args, got = "halftone", []any{col, a, corner}, skinHalftone(col, a, corner)
		case 10:
			x, y, s, ang := r.Float64()*800, r.Float64()*800, r.Float64()*20, r.Float64()*7
			fn, args, got = "petalPath", []any{x, y, s, ang}, skinLayer{Image: skinPetalPath(x, y, s, ang)}
		}
		add(map[string]any{"op": "tex", "fn": fn, "args": args}, layerJSON(got))
	}
	add(map[string]any{"op": "tex", "fn": "facets", "args": []any{}}, layerJSON(skinFacets()))

	lines := oracleRun(t, "skin-look.mjs", cases)
	bad := 0
	for i, want := range lines {
		if ok, g := sameSkinJSON(gots[i], want); !ok {
			bad++
			if bad <= 5 {
				t.Errorf("case %d %v\n got  %.600s\n want %.600s", i, cases[i]["op"], g, want)
			}
		}
	}
	if bad > 0 {
		t.Fatalf("%d of %d cases differ", bad, len(cases))
	}
	t.Logf("%d cases, 0 differ", len(cases))
}

// The tokens the views read (tokens.json, InkOf) are sumiTokens of each
// drawn skin's palette, by day and at night: the colours a skin switch
// paints are skin-look.ts's, value for value.
func TestSkinTokensFile(t *testing.T) {
	for id := range skinLooks {
		mode := skinOf(id).Mode
		for _, night := range []bool{false, true} {
			file := skins[id].Light.Tokens
			pal := skinPaletteOf(id, mode == "dark")
			if night {
				file, pal = skins[id].Dark.Tokens, skinPaletteOf(id, mode != "light")
			}
			n := 0
			for _, tk := range skinSumiTokens(pal, skinOf(id).Accent) {
				name, ok := strings.CutPrefix(tk.Name, "--sumi-")
				if !ok {
					continue
				}
				n++
				if file[name] != tk.Value {
					t.Errorf("%s night=%v %s: tokens.json %q, skin-look %q", id, night, name, file[name], tk.Value)
				}
			}
			if n != len(file) {
				t.Errorf("%s night=%v: %d tokens in the file, %d from the palette", id, night, len(file), n)
			}
		}
	}
}

// sameSkinJSON compares as JSON values, numbers within 1e-12 (Math.pow and ** may part in the last bit).
func sameSkinJSON(got any, want []byte) (bool, string) {
	gb, _ := json.Marshal(got)
	var g, w any
	json.Unmarshal(gb, &g)
	json.Unmarshal(want, &w)
	return closeJSON(g, w), string(gb)
}

func closeJSON(a, b any) bool {
	switch x := a.(type) {
	case float64:
		y, ok := b.(float64)
		return ok && (x == y || math.Abs(x-y) <= 1e-12*math.Max(1, math.Abs(y)))
	case []any:
		y, ok := b.([]any)
		if !ok || len(x) != len(y) {
			return false
		}
		for i := range x {
			if !closeJSON(x[i], y[i]) {
				return false
			}
		}
		return true
	case map[string]any:
		y, ok := b.(map[string]any)
		if !ok || len(x) != len(y) {
			return false
		}
		for k := range x {
			if !closeJSON(x[k], y[k]) {
				return false
			}
		}
		return true
	}
	return fmt.Sprint(a) == fmt.Sprint(b)
}
