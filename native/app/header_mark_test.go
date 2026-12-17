package app

import (
	"fmt"
	"image/color"
	"testing"

	"github.com/egoist/mygo/ui"
)

func TestBarMarkKeepsBrandColors(t *testing.T) {
	for _, width := range []int{390, 800, 1180} {
		for _, dark := range []bool{false, true} {
			t.Run(fmt.Sprintf("%d/dark=%v", width, dark), func(t *testing.T) {
				s := winCaptionStore(t, nil)
				tt := ui.NewTester(s.View, width, 200)
				tt.SetDark(dark)
				tt.Frame()
				img := tt.Image()
				scale := float64(img.Bounds().Dx()) / float64(width)
				right := 44
				if width >= 940 {
					right = 130
				}
				colors := []color.RGBA{{120, 110, 245, 255}, {255, 133, 100, 255}}
				for _, want := range colors {
					found := false
					for y := int(10 * scale); !found && y < int(40*scale); y++ {
						for x := int(16 * scale); x < int(float64(right)*scale); x++ {
							if dist(img.RGBAAt(x, y), want) <= 8 {
								found = true
								break
							}
						}
					}
					if !found {
						t.Errorf("the header does not paint brand color %v", want)
					}
				}
			})
		}
	}
}

func dist(a, b color.RGBA) int {
	d := func(x, y uint8) int {
		if x > y {
			return int(x - y)
		}
		return int(y - x)
	}
	return max(d(a.R, b.R), d(a.G, b.G), d(a.B, b.B))
}
