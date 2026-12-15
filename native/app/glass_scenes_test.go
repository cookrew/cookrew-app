package app

import (
	"context"
	"image"
	"image/color"
	"math"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// GLASS, SCENE BY SCENE (Theme QA round 1, 2026-12-06): the helpers were green
// while the more menu, the close confirmation, the skin picker, the sheets and
// the toasts still filled solid k.Card, the dock was a light paper capsule on
// the dark glass, and names stayed in the serif. These hold the real native
// view, on the demo fixture, to the VI in pixels: in the opaque fallback, with
// the system's material behind the window, and with Reduce Transparency on.

type glassScene struct {
	t  *testing.T
	s  *Store
	tt *ui.Tester
	up chan func()
}

func openGlassScene(t *testing.T, vibrancy, reduce bool) *glassScene {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 25*time.Second)
	t.Cleanup(cancel)
	up := make(chan func(), 64)
	// Glass follows the system now: the scheme is auto, and the tester's dark makes it night.
	s := &Store{stop: StopWorkspaces, SchemeAuto: true}
	s.Run(ctx, &skinSource{accountSource: &accountSource{fx: loadFixture(t)}, answer: "hold"}, func(fn func()) {
		select {
		case up <- fn:
		case <-ctx.Done():
		}
	})
	tt := ui.NewTester(s.View, 1180, 760)
	tt.SetDark(true)
	tt.SetVibrancy(vibrancy)
	tt.SetPreferences(ui.Preferences{ReduceTransparency: reduce})
	for s.localMachine() == nil || s.localMachine().Snapshot == nil || s.Workspace == nil {
		select {
		case fn := <-up:
			fn()
		case <-ctx.Done():
			t.Fatal("no fixture workspace")
		}
	}
	s.Skin = "glass"
	return &glassScene{t: t, s: s, tt: tt, up: up}
}

func (g *glassScene) frame(name string) *image.RGBA {
	g.t.Helper()
	drain(g.up)
	g.s.Skin = "glass"
	g.tt.Frame()
	img := g.tt.Image()
	if dir := os.Getenv("GLASS_SCENES_OUT"); dir != "" {
		writePNG(g.t, filepath.Join(dir, strings.ReplaceAll(g.t.Name(), "/", "-")+"-"+name+".png"), img)
	}
	return img
}

func glassNear(a, b uint8, d int) bool { return math.Abs(float64(a)-float64(b)) <= float64(d) }

// goldNear: a corner mark's pixel (the skin's accent) within d of (x, y).
func goldNear(img *image.RGBA, x, y, d int) bool {
	gold := InkOf("glass", true).Gold
	for yy := y - d; yy <= y+d; yy++ {
		for xx := x - d; xx <= x+d; xx++ {
			c := img.RGBAAt(xx, yy)
			if glassNear(c.R, gold.R, 24) && glassNear(c.G, gold.G, 24) && glassNear(c.B, gold.B, 40) {
				return true
			}
		}
	}
	return false
}

// isCardExact: the card's colour to the unit, as a solid panel fills it (a glass pane's tint over
// a dark page can come within a few units of it, so that check is the exact one).
func isCardExact(c color.RGBA) bool {
	card := InkOf("glass", true).Card
	return c.A == 255 && c.R == card.R && c.G == card.G && c.B == card.B
}

// isCard: the opaque card colour itself, as a solid panel fills.
func isCard(c color.RGBA) bool {
	card := InkOf("glass", true).Card
	return c.A == 255 && glassNear(c.R, card.R, 4) && glassNear(c.G, card.G, 4) && glassNear(c.B, card.B, 4)
}

func lum(c color.RGBA) float64 {
	return (0.2126*float64(c.R) + 0.7152*float64(c.G) + 0.0722*float64(c.B)) / 255
}

func TestGlassScenes(t *testing.T) {
	for _, mode := range []struct {
		name             string
		vibrancy, reduce bool
	}{{"opaque", false, false}, {"material", true, false}, {"reduced", true, true}} {
		t.Run(mode.name, func(t *testing.T) {
			g := openGlassScene(t, mode.vibrancy, mode.reduce)
			solid := mode.reduce

			// The dock is one of the theme's panes (the opaque card with Reduce Transparency),
			// never the frame's solid strip it was.
			g.s.goStop(StopAgents)
			img := g.frame("agents")
			back, ok := g.tt.Find("Zoom out")
			if !ok {
				t.Fatal("no dock")
			}
			k := InkOf("glass", true)
			bar := img.RGBAAt(int(back.X)-3, int(back.Y+back.H/2))
			strip := k.stripBG()
			if solid && !isCard(bar) {
				t.Errorf("reduced transparency: the dock is %v, want the opaque card", bar)
			}
			if !solid && glassNear(bar.R, strip.R, 4) && glassNear(bar.G, strip.G, 4) && glassNear(bar.B, strip.B, 4) {
				t.Errorf("the dock is the solid strip (%v), not a pane", bar)
			}

			// The close confirmation: a sheet on the glass, with the accent's corner marks.
			g.s.closing, g.s.closeErr = "rr-reviewer", "The agent could not be closed."
			img = g.frame("confirm")
			x0, y0, w, h := (1180-680)/2, (760-178)/2, 680, 178
			for _, c := range [][2]int{{x0, y0}, {x0 + w - 1, y0}, {x0, y0 + h - 1}, {x0 + w - 1, y0 + h - 1}} {
				if !goldNear(img, c[0], c[1], 3) {
					t.Errorf("confirmation: no corner mark at %v", c)
				}
			}
			fill := img.RGBAAt(x0+w/2, y0+h-6)
			if solid && !isCard(fill) {
				t.Errorf("reduced transparency: the confirmation is %v, want the opaque card", fill)
			}
			if !solid && isCardExact(fill) {
				t.Errorf("the confirmation is the solid card %v, not glass", fill)
			}
			g.s.closing, g.s.closeErr = "", ""

			// The skin picker: the same sheet glass, marked at its corners.
			g.s.skinSheet = true
			img = g.frame("picker")
			sheet, ok := g.tt.Find("Skin")
			if !ok {
				t.Fatal("no skin sheet")
			}
			if !goldNear(img, int(sheet.X), int(sheet.Y), 3) {
				t.Errorf("picker: no corner mark at its top left (%v)", sheet)
			}
			g.s.skinSheet = false

			// The lit row of the more menu (SOUNDS ON): the gold under ink that reads on it.
			g.s.moreOpen = true
			img = g.frame("more")
			if row, ok := g.tt.Find("SOUNDS ON"); !ok {
				t.Error("more menu: no SOUNDS ON row")
			} else {
				darkest := 1.0
				for y := int(row.Y); y < int(row.Y+row.H); y++ {
					for x := int(row.X); x < int(row.X+row.W); x++ {
						darkest = min(darkest, lum(img.RGBAAt(x, y)))
					}
				}
				if darkest > 0.3 {
					t.Errorf("more menu: the lit row's words are light on the gold (darkest %.2f)", darkest)
				}
			}
			g.s.moreOpen = false

			// The prompt is the prompt layer's glass (surfaces.prompt), not a solid box.
			g.s.openFull("rr-reviewer")
			img = g.frame("full")
			esc, ok := g.tt.Find("Esc")
			if !ok {
				t.Fatal("no prompt keys")
			}
			// Above the Esc key, inside the 48-tall box: the prompt's own fill.
			p, ground := img.RGBAAt(int(esc.X+esc.W/2), int(esc.Y)-6), img.RGBAAt(300, 680)
			if solid && !isCard(p) {
				t.Errorf("reduced transparency: the prompt is %v, want the opaque card", p)
			}
			if !solid && (isCard(p) || (glassNear(p.R, ground.R, 3) && glassNear(p.G, ground.G, 3) && glassNear(p.B, ground.B, 3))) {
				t.Errorf("the prompt is %v (ground %v): no glass tint", p, ground)
			}
			g.s.openFull("")

			// With reduced transparency the window paints its paper: nothing shows through.
			if solid {
				if c := img.RGBAAt(4, 400); c.A != 255 {
					t.Errorf("reduced transparency: the stage is see-through (%v)", c)
				}
			}
		})
	}
}

// Names are set in the theme's face (k.face()), never in a hard-coded serif: Glass's
// is its mono, POI's its sans, and a skin without a VI still gets the serif from it.
func TestNamesWearTheThemeFace(t *testing.T) {
	hard := regexp.MustCompile(`nameLook\{Serif|faceFont, titleInk, \w+ := k, Serif|markParts\(card\.Name, terms\), Serif`)
	files, _ := filepath.Glob("*.go")
	for _, f := range files {
		if strings.HasSuffix(f, "_test.go") {
			continue
		}
		b, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		if m := hard.Find(b); m != nil {
			t.Errorf("%s sets a name in the serif: %q (use k.face())", f, m)
		}
	}
	if InkOf("glass", true).face() != faceMono {
		t.Errorf("Glass names in %q, want its mono", InkOf("glass", true).face())
	}
	if InkOf("ink", false).face() != Serif {
		t.Error("Paper lost its serif")
	}
}

// One chrome corner per VI: Glass caps chrome at its 4px and keeps faces round; POI
// squares both; Paper (no VI) is untouched.
func TestGlassRadiusRule(t *testing.T) {
	glass, poi, paper := InkOf("glass", true), InkOf("poi", false), InkOf("ink", false)
	if glass.R(999) != 4 || glass.R(17) != 4 || glass.R(2) != 2 {
		t.Errorf("Glass chrome radii: %v %v %v, want 4 4 2", glass.R(999), glass.R(17), glass.R(2))
	}
	if glass.FaceR(17) != 17 || poi.FaceR(17) != 0 || poi.R(999) != 0 {
		t.Error("faces: Glass keeps the circle, POI squares it")
	}
	if paper.R(999) != 999 || paper.FaceR(17) != 17 {
		t.Error("Paper's radii changed")
	}
}
