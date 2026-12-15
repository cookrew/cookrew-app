package app

import (
	"fmt"
	"image"
	"os"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// A light skin on a Mac in Dark mode: text that names no color of its own (an
// agent's name on the board) wears the skin's ink, not the system's near-white.
func TestSkinThemeTextOnLightSkinInDarkMode(t *testing.T) {
	s := p7Board(t)
	s.Skin = "ink"
	s.board.query = "release"
	tt := ui.NewTester(s.View, 1180, 760)
	tt.SetDark(true)
	tt.Frame()
	if os.Getenv("COOKREW_CONTRAST_PNG") != "" {
		writePNG(t, os.Getenv("COOKREW_CONTRAST_PNG"), tt.Image())
	}
	// The name stands just left of its first chip (Find finds the tiles' faces by name first).
	chip, ok := tt.Find("CLAUDE CODE")
	if !ok {
		t.Fatalf("no Planner row on the board: %q", tt.Texts())
	}
	name := ui.Rect{X: chip.X - 62, Y: chip.Y, W: 56, H: chip.H}
	if got := spread(tt.Image(), name); got < 0.6 {
		t.Errorf("Planner's name barely differs from the paper (luminance spread %.2f)", got)
	}
}

// Every skin, under either system appearance: an agent's name stands out from its paper.
func TestSkinThemeEverySkinEitherAppearance(t *testing.T) {
	for id := range skins {
		for _, dark := range []bool{false, true} {
			s := p7Board(t)
			s.Skin = id
			s.board.query = "release"
			tt := ui.NewTester(s.View, 1180, 760)
			tt.SetDark(dark)
			tt.Frame()
			if dir := os.Getenv("COOKREW_CONTRAST_DIR"); dir != "" {
				writePNG(t, fmt.Sprintf("%s/%s-%v.png", dir, id, dark), tt.Image())
			}
			// The harness chip is a label: capitals, or the words as written under a
			// sentence-case skin (skin_labels.go).
			chip, ok := tt.Find(InkOf(id, dark).caps("Claude Code"))
			if !ok {
				t.Fatalf("%s: no Planner row", id)
			}
			got := spread(tt.Image(), ui.Rect{X: chip.X - 62, Y: chip.Y, W: 56, H: chip.H})
			if got < 0.45 || testing.Verbose() {
				t.Logf("%s system dark %v: name spread %.2f", id, dark, got)
			}
			if got < 0.45 {
				t.Errorf("%s system dark %v: the name barely differs from the paper (%.2f)", id, dark, got)
			}
		}
	}
}

// A toast (and a tooltip) is the skin turned over, legible under either
// appearance: not the skin's ink lettered in the system's dark background.
func TestSkinThemeToastReadsEitherAppearance(t *testing.T) {
	for _, id := range []string{"ink", "obsidian"} {
		for _, dark := range []bool{false, true} {
			k := InkOf(id, false)
			shown := false
			tt := ui.NewTester(func(c *ui.Context) {
				wearInk(c, k)
				ui.Box(c).Fill().Background(k.Paper)
				if !shown {
					shown = true
					c.Toast("Copied to the clipboard")
				}
			}, 600, 300)
			tt.SetDark(dark)
			tt.Frame()
			tt.Advance(600 * time.Millisecond) // the toast fades in
			tt.Frame()
			if dir := os.Getenv("COOKREW_CONTRAST_DIR"); dir != "" {
				writePNG(t, fmt.Sprintf("%s/toast-%s-%v.png", dir, id, dark), tt.Image())
			}
			r, ok := tt.Find("Copied to the clipboard")
			if !ok {
				t.Fatalf("%s/%v: no toast: %q", id, dark, tt.Texts())
			}
			if got := spread(tt.Image(), r); got < 0.5 {
				t.Errorf("%s system dark %v: the toast's words barely differ from its fill (%.2f)", id, dark, got)
			}
		}
	}
}

// The theme follows the skin's scheme, and keeps the base's fonts and background.
func TestSkinThemeSchemeAndKeeps(t *testing.T) {
	base := ui.DarkTheme()
	k := InkOf("ink", false)
	th := skinTheme(base, k)
	if th.Dark || th.Text != k.Ink || th.TextMuted != k.Muted {
		t.Fatalf("dark %v text %v muted %v", th.Dark, th.Text, th.TextMuted)
	}
	if th.Background != base.Background || th.FontSize != base.FontSize || th.Accent != base.Accent {
		t.Fatal("background, font or accent replaced")
	}
	if th.Surface != ui.LightTheme().Surface || th.Scrollbar != ui.LightTheme().Scrollbar {
		t.Fatal("controls keep the dark scheme's colors on a light skin")
	}
	if skinTheme(base, k) != th {
		t.Fatal("the same base and skin make a new theme each frame")
	}
}

// spread is the difference between the lightest and the darkest pixel in r, 0 to 1.
func spread(img *image.RGBA, r ui.Rect) float64 {
	lo, hi := 1.0, 0.0
	for y := int(r.Y); y < int(r.Y+r.H); y++ {
		for x := int(r.X); x < int(r.X+r.W); x++ {
			c := img.RGBAAt(x, y)
			l := (0.2126*float64(c.R) + 0.7152*float64(c.G) + 0.0722*float64(c.B)) / 255
			lo, hi = min(lo, l), max(hi, l)
		}
	}
	return hi - lo
}
