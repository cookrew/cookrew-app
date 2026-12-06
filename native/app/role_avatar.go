package app

import (
	_ "embed"
	"encoding/json"
	"fmt"
	"strings"
	"sync"
	"unicode/utf16"

	"github.com/egoist/mygo/ui"
)

// Deterministic role avatars (nodes/RoleAvatar.tsx): a saved role's name
// hashes to a mirror-symmetric 7×7 pixel creature on the agent coins' 2.4px
// grid, stamped on an ink-rimmed violet disc. Same name, same creature;
// roleGrid equals the TS on random names (cards_oracle_test.go).

const (
	roleCell = 2.4
	roleCols = 7
	roleRows = 7
)

var roleStamp = ui.Hex("#1c1408")

// hashName is FNV-1a over the name's UTF-16 code units.
func hashName(name string) uint32 {
	h := uint32(0x811c9dc5)
	for _, u := range utf16.Encode([]rune(name)) {
		h ^= uint32(u)
		h *= 0x01000193
	}
	return h
}

// roleGrid is the creature: left four columns from the hash, mirrored; eyes on row 1, a centre on row 3, no empty rows.
func roleGrid(name string) [roleRows][roleCols]bool {
	s := hashName(strings.ToLower(jsTrim(name)))
	if s == 0 {
		s = 1
	}
	next := func() bool {
		s ^= s << 13
		s ^= s >> 17
		s ^= s << 5
		return s&1 == 1
	}
	var g [roleRows][roleCols]bool
	for y := 0; y < roleRows; y++ {
		var half [4]bool
		for x := range half {
			half[x] = next()
		}
		g[y] = [roleCols]bool{half[0], half[1], half[2], half[3], half[2], half[1], half[0]}
		switch y {
		case 1:
			g[y] = [roleCols]bool{g[y][0], true, false, false, false, true, g[y][6]}
		case 3:
			g[y][3] = true
		}
		empty := true
		for _, on := range g[y] {
			empty = empty && !on
		}
		if empty {
			g[y][3] = true
		}
	}
	return g
}

// RoleAvatar draws name's coin at size (the 26-unit viewBox scaled to it).
func RoleAvatar(c *ui.Context, k Ink, name string, size float32) ui.Element {
	g := roleGrid(name)
	return ui.Box(c).Size(size, size).Draw(func(p *ui.Painter, r ui.Rect) {
		u := r.W / 26
		disc := ui.Rect{X: r.X + 1.5*u, Y: r.Y + 1.5*u, W: 23 * u, H: 23 * u}
		p.Fill(disc, k.Violet, 11.5*u)
		p.Stroke(disc, k.Ink, 11.5*u, 2*u)
		ring := ui.Rect{X: r.X + 4.1*u, Y: r.Y + 4.1*u, W: 17.8 * u, H: 17.8 * u}
		p.Stroke(ring, roleStamp.Alpha(0.35), 8.9*u, 1.2*u)
		ox, oy := float32(13-roleCols*roleCell/2), float32(13-roleRows*roleCell/2)
		for y := range g {
			for x, on := range g[y] {
				if on {
					p.Fill(ui.Rect{X: r.X + (ox+float32(x)*roleCell)*u, Y: r.Y + (oy+float32(y)*roleCell)*u, W: roleCell * u, H: roleCell * u}, roleStamp, 0)
				}
			}
		}
	})
}

// ── the CrIcon set (icons.tsx), as parity/oracle/cr-icons.mjs renders it ──

//go:embed cr-icons.json
var crIconData []byte

var (
	crIconOnce sync.Once
	crIcons    map[string]string
	crIconMu   sync.Mutex
	crIconSVG  = map[string]*ui.SVG{}
)

// CrGlyph draws a CrIcon in col at size, as the app's own hand draws it.
func CrGlyph(c *ui.Context, name string, col ui.Color, size float32) ui.Element {
	return crGlyphFor(c, name, col, size, false)
}

// CrGlyph is the CrIcon in this theme's hand: a square VI's 1.5px square-ended line.
func (k Ink) CrGlyph(c *ui.Context, name string, col ui.Color, size float32) ui.Element {
	return crGlyphFor(c, name, col, size, k.squareChrome())
}

func crGlyphFor(c *ui.Context, name string, col ui.Color, size float32, square bool) ui.Element {
	crIconOnce.Do(func() { json.Unmarshal(crIconData, &crIcons) })
	key := fmt.Sprintf("%s/%02x%02x%02x%02x/%v", name, col.R, col.G, col.B, col.A, square)
	crIconMu.Lock()
	g, ok := crIconSVG[key]
	if !ok {
		src := strings.ReplaceAll(crIcons[name], "currentColor", fmt.Sprintf("#%02x%02x%02x", col.R, col.G, col.B))
		if square {
			src = squareGlyph(src)
		}
		if col.A < 255 {
			src = strings.Replace(src, "<svg ", fmt.Sprintf(`<svg opacity="%.3f" `, float32(col.A)/255), 1)
		}
		if src == "" {
			src = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16"></svg>`
		}
		g = ui.MustParseSVG([]byte(src))
		crIconSVG[key] = g
	}
	crIconMu.Unlock()
	return ui.Image(c, g).Size(size, size)
}
