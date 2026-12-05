package app

import "testing"

// GLASS (owner 2026-12-04, a see-through terminal over a blurred desk): only a
// skin that says so makes the agent's sheet glass; every other sheet stays paper,
// and its terminal keeps the ground it paints under its cells.
func TestSkinGlassOnlyWhereTheSkinSaysSo(t *testing.T) {
	for _, s := range skinCatalog {
		g := skinGlassOf(s.ID)
		if s.ID == "glass" {
			if g == nil || g.Tint <= 0 || g.Tint >= 1 || g.Blur <= 0 {
				t.Fatalf("glass: %+v, want a tint between 0 and 1 over a blur", g)
			}
			continue
		}
		if g != nil {
			t.Errorf("%s is glass (%+v); only the glass skin is", s.ID, g)
		}
	}
	for _, id := range []string{"", "nope", "GLASS"} {
		if skinGlassOf(id) != nil {
			t.Errorf("%q is glass", id)
		}
	}
}
