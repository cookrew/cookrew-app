// Command brandicons draws the Windows tray icons from the brand symbol
// (app/brand/symbol.svg): one colour on transparent, the cut-outs (eyes, smile,
// spark) left open, so the taskbar can tint it for a light or dark bar
// (win_window_windows.go · trayIcons). Run from native/: go run ./tools/brandicons
package main

import (
	"bytes"
	"image"
	"image/color"
	"image/png"
	"log"
	"os"
	"path/filepath"
	"strings"

	"github.com/egoist/mygo/ui"
)

func main() {
	raw, err := os.ReadFile(filepath.Join("app", "brand", "symbol.svg"))
	if err != nil {
		log.Fatal(err)
	}
	// The mark black, its cut-outs white: on a white ground, darkness becomes the alpha.
	svg := strings.NewReplacer(`"#786EF5"`, `"#000000"`, `"#FF8564"`, `"#000000"`, `"#FFF9F1"`, `"#FFFFFF"`).Replace(string(raw))
	mark := ui.MustParseSVG([]byte(svg))
	for _, size := range []int{16, 24, 32, 48} {
		if err := write(mark, size, filepath.Join("win", "tray"+itoa(size)+".png")); err != nil {
			log.Fatal(err)
		}
	}
}

// write draws the mark centred in a size×size square, its width the square's less a pixel each side.
func write(mark *ui.SVG, size int, to string) error {
	const over = 8 // drawn large, then averaged down: crisp edges at 16 px
	big := float32(size * over)
	inner := big - 2*over
	h := inner * 423 / 493
	pic := ui.Render(func(c *ui.Context) {
		ui.Box(c).Size(big, big).Background(ui.RGB(0xff, 0xff, 0xff)).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
			ui.Image(c, mark).Size(inner, h)
		})
	}, size*over, size*over, 1)
	out := image.NewNRGBA(image.Rect(0, 0, size, size))
	for y := range size {
		for x := range size {
			var dark float64
			for j := range over {
				for i := range over {
					r, g, b, _ := pic.At(x*over+i, y*over+j).RGBA()
					lum := (0.2126*float64(r) + 0.7152*float64(g) + 0.0722*float64(b)) / 65535
					dark += 1 - lum
				}
			}
			a := dark / float64(over*over)
			out.SetNRGBA(x, y, color.NRGBA{A: uint8(min(255, a*255+0.5))})
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, out); err != nil {
		return err
	}
	return os.WriteFile(to, buf.Bytes(), 0o644)
}

func itoa(n int) string {
	s := ""
	for ; n > 0; n /= 10 {
		s = string(rune('0'+n%10)) + s
	}
	return s
}
