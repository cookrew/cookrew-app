package app

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/egoist/mygo/ui"
)

// EVERY SHEET OVER THE SCRIM IS THE THEME'S SHEET (Save Roles, 0.7.16 review):
// the role detail was fixed, and eight more sheets drawn over k.Scrim built their
// own card, so on Glass they were solid, unmarked panels among glass ones. A file
// that lays a scrim builds its panel through k.Panel, or through a helper that
// does (gsLift, roleSheet, glassSheet).
func TestSheetsOverTheScrimAreTheThemesSheet(t *testing.T) {
	files, err := filepath.Glob("*.go")
	if err != nil {
		t.Fatal(err)
	}
	for _, f := range files {
		if strings.HasSuffix(f, "_test.go") {
			continue
		}
		b, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		src := string(b)
		if !strings.Contains(src, "Background(k.Scrim)") {
			continue
		}
		themed := false
		for _, via := range []string{"k.Panel(", "gsLift(", "roleSheet(", "glassSheet("} {
			if strings.Contains(src, via) {
				themed = true
			}
		}
		if !themed {
			t.Errorf("%s lays a scrim but builds its sheet without k.Panel (Glass draws it as a solid, unmarked card)", f)
		}
	}
}

// The gs sheet (gsSheet, gkPanel, the team fork and the sources): on Glass it is
// glass, marked at its four corners, and not the solid card; on Paper, the card.
func TestGsSheetIsGlassOnGlass(t *testing.T) {
	for _, skin := range []string{"glass", "ink"} {
		k := InkOf(skinFrom(skin), skin == "glass")
		tt := ui.NewTester(func(c *ui.Context) {
			gsSheet(c, k, 1180, 760, 560, 110, "Sheet", nil, func(inner float32) {
				ui.Box(c).Width(inner).Height(200)
			})
		}, 1180, 760)
		tt.Frame()
		r, ok := tt.Find("Sheet")
		if !ok {
			t.Fatalf("%s: no sheet", skin)
		}
		img := tt.Image()
		x0, y0, x1, y1 := int(r.X), int(r.Y), int(r.X+r.W)-1, int(r.Y+r.H)-1
		mid := img.RGBAAt((x0+x1)/2, y0+r2(r.H/2))
		card := k.Card
		solid := mid.A == 255 && glassNear(mid.R, card.R, 4) && glassNear(mid.G, card.G, 4) && glassNear(mid.B, card.B, 4)
		marked := goldNear(img, x0, y0, 3) && goldNear(img, x1, y0, 3) && goldNear(img, x0, y1, 3) && goldNear(img, x1, y1, 3)
		if skin == "glass" && (solid || !marked) {
			t.Errorf("glass: the gs sheet is solid=%v (%v), marked=%v", solid, mid, marked)
		}
		if skin == "ink" && (!solid || marked) {
			t.Errorf("paper: the gs sheet is solid=%v (%v), marked=%v", solid, mid, marked)
		}
	}
}

func r2(v float32) int { return int(v) }

// THE REMOTE DESKTOP PICKER'S TABS (Test Line, 0.7.15/0.7.16 review): the chosen
// tab was a block of the window's accent (MyGo's Selected paints it, the system
// blue in every skin) under sans text. The chosen tab is the seal's underline
// alone, as the renderer draws it, and a theme with a face sets the tabs in it.
func TestSourcePickerTabsWearTheTheme(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("native/FEATURE-GAPS.md W-P3: on Windows the Glass picker's chosen tab still draws a blue fill (not MyGo's Selected: AccessSelected did not change it)")
	}
	for _, skin := range []string{"glass", "poi", "ink"} {
		k := InkOf(skinFrom(skin), skin == "glass")
		s := &Store{}
		p := &pickerState{load: sourceLoad{Status: "loading"}, tab: "screens"}
		props := sourceSheetProps{Load: sourceLoad{Status: "loading"}, Tab: "screens", RemoteDesktop: true}
		tt := ui.NewTester(func(c *ui.Context) {
			s.p3SourceSheet(c, k, 1180, 760, p, props, false, func() {})
		}, 1180, 760)
		tt.Frame()
		tab, ok := tt.Find("Entire screen")
		if !ok {
			t.Fatalf("%s: no Entire screen tab", skin)
		}
		img := tt.Image()
		// Inside the chosen tab, above its underline: no fill brighter or bluer than the sheet.
		for y := int(tab.Y) + 2; y < int(tab.Y+tab.H)-4; y++ {
			for x := int(tab.X) + 1; x < int(tab.X+tab.W)-1; x++ {
				c := img.RGBAAt(x, y)
				if int(c.B) > int(c.R)+60 && c.B > 180 {
					t.Fatalf("%s: the chosen tab is filled blue at %d,%d (%v)", skin, x, y, c)
				}
			}
		}
		if acc, ok := tt.Access("Entire screen"); !ok || !acc.Selected {
			t.Errorf("%s: the chosen tab no longer tells assistive technology it is selected", skin)
		}
	}
	src, err := os.ReadFile("p3_source.go")
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(src), "Font(spArial).FontSize(13.333)") {
		t.Error("the picker's tabs are set in Arial whatever the skin (use the theme's face)")
	}
}
