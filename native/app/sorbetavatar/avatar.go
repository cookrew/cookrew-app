// Package sorbetavatar draws the mobile crew. ID alone determines identity.
// All parts are flat, closed shapes on a transparent canvas.
package sorbetavatar

import (
	"crypto/sha256"
	"fmt"
	"strings"
)

// Keep the selectors stable across artwork revisions and tuning changes.
type Portrait struct{ Shape, Color, Eyes, Mouth, Tilt uint8 }

func For(id string) Portrait {
	h := sha256.Sum256([]byte(id))
	return Portrait{h[5] % 12, h[6] % 8, h[1] % 6, h[3] % 5, h[7] % 3}
}

// The first two swatches are the two colours of the brand's mark.
var colors = [...]struct{ body, accent string }{
	{"#786EF5", "#FF8564"},
	{"#FF8564", "#786EF5"},
	{"#7066E9", "#FF8564"},
	{"#F17F69", "#786EF5"},
	{"#9180E4", "#FF8564"},
	{"#686DCB", "#FF906E"},
	{"#EB7984", "#786EF5"},
	{"#8C76DB", "#FA875E"},
}

const cream = "#FFF9F1"

type character struct {
	body, accent string
	y            int
}

// A single silhouette, sometimes with a second piece like the cap of the logo.
// Face centres are adjusted for ears, leaves and asymmetrical outlines.
var cast = [...]character{
	// Pip
	{"M52 29H89Q94 29 94 34V89Q94 95 88 95H47C-1 95-2 29 52 29Z",
		"M53 29Q29 30 28 9Q48 7 53 25Q59 4 82 7Q81 29 53 29Z", 60},
	// Pudding
	{"M12 80L24 35C29 13 79 13 84 35L96 80Q99 94 83 94H25Q9 94 12 80Z",
		"M23 39L24 35C29 13 79 13 84 35L85 39Q75 48 64 40Q54 49 44 40Q33 48 23 39Z", 62},
	// Chai
	{"M11 56L15 19Q16 8 26 15L44 28Q54 26 64 28L82 15Q92 8 93 19L97 56Q101 94 54 94Q7 94 11 56Z", "", 58},
	// Halo
	{"M17 54A37 37 0 1 1 91 54A37 37 0 1 1 17 54Z",
		"M17 55C-5 73 23 78 58 69C89 61 108 48 90 46L88 40C116 39 109 62 62 76C16 90-14 79 18 49Z", 44},
	// Dumpling
	{"M33 35Q54 28 75 35C110 60 102 95 54 95C6 95-2 60 33 35Z",
		"M33 35C8 11 28 6 43 20C46 1 62 1 65 20C80 6 100 11 75 35Q54 28 33 35Z", 62},
	// Mallow
	{"M14 55C14 1 94 1 94 55V82C94 99 75 99 68 88C62 99 46 99 40 88C33 99 14 99 14 82Z", "", 54},
	// Button
	{"M15 46C-4 20 28 1 41 24Q54 20 67 24C80 1 112 20 93 46Q111 94 54 94Q-3 94 15 46Z", "", 56},
	// Mochi
	{"M25 39C8 -1 43 -10 48 33H60C65 -10 100 -1 83 39C113 64 94 97 54 97C14 97-5 64 25 39Z", "", 62},
	// Nova
	{"M44 16Q54 -2 64 16L74 34L94 37Q111 40 98 55L83 69L86 88Q87 103 71 96L54 87L37 96Q21 103 22 88L25 69L10 55Q-3 40 14 37L34 34Z", "", 55},
	// Daisy
	{"M36 25C37 2 71 2 72 25C95 14 111 43 91 55C111 70 94 98 72 85C71 108 37 108 36 85C13 97-3 70 17 55C-3 42 14 14 36 25Z", "", 54},
	// Nimbus
	{"M25 42C23 15 56 4 70 27C84 24 93 33 93 46C113 56 104 89 82 89H28C-1 89-4 48 25 42Z", "", 56},
	// Pixel
	{"M10 49Q10 29 30 29H78Q98 29 98 49V74Q98 94 78 94H30Q10 94 10 74Z",
		"M50 29V22A10 10 0 1 1 58 22V29Z", 60},
}

// The mouth and eyes are solid cut-paper shapes in the logo's warm white.
var eyes = [...]string{
	"M35 -9a5 5 0 0 1 10 0V0a5 5 0 0 1-10 0ZM63 -9a5 5 0 0 1 10 0V0a5 5 0 0 1-10 0Z",
	"M35 -8a5 5 0 0 1 10 0V0a5 5 0 0 1-10 0ZM61 -1Q68 -12 76 -1C78 3 74 6 71 2Q68 -2 66 2C63 6 59 3 61 -1Z",
	"M33 -1Q40 -12 47 -1C49 3 45 6 42 2Q40 -2 38 2C35 6 31 3 33 -1ZM61 -1Q68 -12 75 -1C77 3 73 6 70 2Q68 -2 66 2C63 6 59 3 61 -1Z",
	"M32 -6Q31 -11 36 -10L46 -5Q51 -2 46 1L36 6Q31 7 32 2L39 -2ZM63 -8a5 5 0 0 1 10 0V0a5 5 0 0 1-10 0Z",
	"M35 -3a5 5 0 1 1 10 0a5 5 0 1 1-10 0ZM63 -3a5 5 0 1 1 10 0a5 5 0 1 1-10 0Z",
	"M35 -6H45a3.5 3.5 0 0 1 0 7H35a3.5 3.5 0 0 1 0-7ZM63 -6H73a3.5 3.5 0 0 1 0 7H63a3.5 3.5 0 0 1 0-7Z",
}
var mouths = [...]string{
	"M43 13C42 9 47 8 49 11C51 16 57 16 59 11C61 8 66 9 65 13C62 23 46 23 43 13Z",
	"M41 12C40 9 44 8 46 10Q49 15 52 10Q54 7 56 10Q59 15 62 10C64 8 68 9 67 12Q64 21 54 16Q44 21 41 12Z",
	"M49 13a5 6 0 1 1 10 0a5 6 0 1 1-10 0Z",
	"M46 13Q45 9 49 10Q55 12 60 8C64 6 66 11 63 14Q55 20 46 13Z",
	"M46 9H62Q65 9 64 12C61 23 47 23 44 12Q43 9 46 9Z",
}

// Keep the status layer separate for m15CutFace. In motion the small
// activity dot moves around the portrait without changing its drawing.
func (p Portrait) SVG(status string, lead bool) string {
	c, shape := colors[p.Color], cast[p.Shape]
	var b strings.Builder
	fmt.Fprintf(&b, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 108 108" width="108" height="108"><g><g transform="rotate(%d 54 54)"><path fill="%s" d="%s"/>`, (int(p.Tilt)-1)*5, c.body, shape.body)
	if shape.accent != "" {
		fmt.Fprintf(&b, `<path fill="%s" d="%s"/>`, c.accent, shape.accent)
	}
	fmt.Fprintf(&b, `<g transform="translate(0 %d)" fill="%s"><path d="%s"/><path d="%s"/></g></g></g>`, shape.y, cream, eyes[p.Eyes], mouths[p.Mouth])
	if lead && status != "waiting" {
		b.WriteString(`<path fill="#39345D" d="M80 14L90 7Q92 5 94 7L104 14Q106 19 101 19L92 14L83 19Q78 19 80 14Z"/>`)
	}
	switch status {
	case "working":
		b.WriteString(`<g fill="none"><circle cx="54" cy="6" r="5.5" fill="#39345D"/></g>`)
	case "waiting":
		if lead {
			b.WriteString(`<g fill="none"><path fill="#39345D" d="M80 93L90 86Q92 84 94 86L104 93Q106 98 101 98L92 93L83 98Q78 98 80 93Z"/></g>`)
		} else {
			b.WriteString(`<g fill="none"><circle cx="93" cy="89" r="9" fill="#39345D"/></g>`)
		}
	case "done", "failed":
		mark := "M80 88Q78 84 83 84L87 88L95 79Q100 78 99 83L89 95Q87 97 85 94Z"
		if status == "failed" {
			mark = "M85 80a3 3 0 1 1 6 0V87a3 3 0 1 1-6 0ZM85 95a3 3 0 1 1 6 0a3 3 0 1 1-6 0Z"
		}
		fmt.Fprintf(&b, `<circle cx="88" cy="88" r="14" fill="#39345D"/><path fill="%s" d="%s"/>`, cream, mark)
	case "offline":
		return strings.Replace(b.String(), "<g>", `<g opacity=".52">`, 1) + "</svg>"
	}
	return b.String() + "</svg>"
}
