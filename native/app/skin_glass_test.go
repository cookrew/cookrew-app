package app

import "testing"

// GLASS (owner 2026-12-04, a see-through terminal over a blurred desk): only a
// skin that says so makes the agent's sheet glass; every other sheet stays paper,
// and its terminal keeps the ground it paints under its cells.
func TestSkinGlassOnlyWhereTheSkinSaysSo(t *testing.T) {
	for _, s := range skinCatalog {
		tint, blur, radius, mark := glassOf(InkOf(s.ID, true))
		if s.ID == "glass" {
			if tint <= 0 || tint >= 1 || blur <= 0 || radius <= 0 || mark == nil || mark.Arm != 18 || mark.Thickness != 2 {
				t.Fatalf("glass: tint %v blur %v radius %v mark %+v", tint, blur, radius, mark)
			}
			continue
		}
		if mark != nil {
			t.Errorf("%s is glass (mark %+v); only the glass skin is", s.ID, mark)
		}
	}
	for _, id := range []string{"", "nope", "GLASS"} {
		if _, _, _, mark := glassOf(InkOf(id, true)); mark != nil {
			t.Errorf("%q is glass", id)
		}
	}
}

// CLEAR GLASS (owner 2026-12-06): the window has the system's material behind it, so the
// root is nothing, the glass surfaces are tints, and the frame stays solid paper.
func TestGlassClearSurfaces(t *testing.T) {
	clear := InkOf("glass", true)
	clear.Clear = true
	if a := clear.GlassPaper().A; a != 0 {
		t.Errorf("root alpha %d, want 0 (the material shows through)", a)
	}
	if a, want := clear.GlassCard().A, uint8(153); a != want {
		t.Errorf("card alpha %d, want %d (surfaces.card tint 0.6)", a, want)
	}
	if a, want := clear.GlassSheet().A, uint8(184); a != want {
		t.Errorf("sheet alpha %d, want %d (surfaces.sheet tint 0.72)", a, want)
	}
	if clear.Frame() != clear.Paper2 {
		t.Error("the title strip is not the solid frame's")
	}
	// Without the material (no system vibrancy), the skin is what it was: opaque paper and cards.
	opaque := InkOf("glass", true)
	if opaque.GlassPaper() != opaque.Paper || opaque.GlassCard() != opaque.Card || opaque.Frame() != opaque.Paper {
		t.Error("glass without a material changed its surfaces")
	}
	// Every other theme keeps its paper, whatever the window's material.
	for _, id := range []string{"ink", "poi", "obsidian", "root"} {
		k := InkOf(id, true)
		k.Clear = true
		if k.GlassPaper() != k.Paper || k.GlassCard() != k.Card || k.Frame() != k.Paper {
			t.Errorf("%s let a material through", id)
		}
	}
}
