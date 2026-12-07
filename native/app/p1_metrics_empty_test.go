package app

import (
	"testing"

	"github.com/egoist/mygo/ui"
)

// AN EMPTY ACTIVITY SHEET KEEPS ITS LINE (Test Line, 0.7.18): with no events the
// timeline was counted 2 tall (its 1px line round nothing), and "No events in
// this range." was drawn under the sheet's bottom edge, in every skin. The
// timeline takes the empty row's height, and the line stays inside the sheet.
func TestActivityEmptyLineStaysInTheSheet(t *testing.T) {
	for _, skin := range []string{"ink", "glass", "poi"} {
		for _, h := range []float32{760, 480} {
			k := InkOf(skinFrom(skin), skin == "glass")
			s := &Store{}
			m := &p1Metrics{rng: "all", ws: "all", typ: "all", refresh: func() {}}
			tt := ui.NewTester(func(c *ui.Context) { s.p1MetricsPanel(c, k, m, 1180, h) }, 1180, int(h))
			tt.Frame()
			var sheet, line ui.Rect
			var haveSheet, haveLine bool
			for _, a := range tt.AccessAll() {
				switch a.Name {
				case "Activity":
					sheet, haveSheet = a.Bounds, true
				case "No events in this range.":
					line, haveLine = a.Bounds, true
				}
			}
			if !haveSheet || !haveLine {
				t.Fatalf("%s h=%v: sheet %v, empty line %v", skin, h, haveSheet, haveLine)
			}
			// Inside the sheet's 15px padding: the line's box ends above the sheet's own bottom edge.
			if line.Y < sheet.Y || line.Y+line.H > sheet.Y+sheet.H-15+0.5 {
				t.Errorf("%s h=%v: %q %v falls outside the sheet %v", skin, h, "No events in this range.", line, sheet)
			}
		}
	}
}
