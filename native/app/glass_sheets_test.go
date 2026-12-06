package app

import (
	"os"
	"path/filepath"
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
