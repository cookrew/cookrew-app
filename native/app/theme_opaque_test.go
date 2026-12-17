package app

import (
	"context"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// POI is an opaque theme (owner 12-07): the window must never show a wall or a blur through any
// of its chrome, at any screen. Glass is the only skin that draws through the window's material,
// and these hold the shared helpers to that: a square theme's fills keep full alpha, no surface
// asks for the material, and the only transparent backgrounds are the outline-only marks listed
// below (a dot's ring, a cleared tab, dashed borders), each over opaque content of its own.

var outlineOnly = map[string]string{
	"firstrun_view.go": "a dot's ring: the ring is the outline, the dot inside is filled",
	"p3_source.go":     "a tab's background is cleared so the row's own paper shows",
	"prompt_menus.go":  "a menu row's dashed border: the fill is the saloon's card",
	"p3_gate.go":       "a tick's dashed border: the tick sits on the sheet's card",
}

func TestPOIFillsAreFullyOpaque(t *testing.T) {
	for _, night := range []bool{false, true} {
		k := InkOf("poi", night)
		if k.glassVI() || k.glassWear() {
			t.Fatalf("POI night=%v asks for glass", night)
		}
		for name, c := range map[string]ui.Color{
			"root": k.GlassPaper(), "frame": k.Frame(), "card": k.GlassCard(), "sheet": k.GlassSheet(), "inner": k.Inner(),
		} {
			if c.A != 255 {
				t.Errorf("POI night=%v: %s is translucent (alpha %d)", night, name, c.A)
			}
		}
	}
}

func TestNoScreenOfPOIAsksForTheWindowMaterial(t *testing.T) {
	for _, skin := range []string{"poi", "glass"} {
		for _, night := range []bool{false, true} {
			records := renderScreensAudited(t, skin, night)
			if skin == "poi" && len(records) > 0 {
				t.Errorf("POI night=%v drew through the window: %v", night, records)
			}
			if skin == "glass" && len(records) == 0 {
				t.Errorf("the audit saw no glass surface on Glass night=%v: it cannot judge POI", night)
			}
		}
	}
}

func TestPOIMergedDockFaceStaysOpaque(t *testing.T) {
	s, tt, settle := mergedDockWorld(t, 1180)
	s.Skin = "poi"
	rows := s.promptRows()
	if len(rows) == 0 {
		t.Fatal("the fixture has no agent to show in the dock")
	}
	s.pickAgent(rows[0].ID)
	for _, night := range []bool{false, true} {
		tt.SetDark(night)
		for _, pending := range []string{"", "agents"} {
			s.p6.pending = pending
			settle()
			if s.barAgent() == nil {
				t.Fatal("the dock is not showing the agent in full")
			}
			var icon ui.Rect
			found := false
			for _, n := range tt.AccessAll() {
				if strings.HasPrefix(n.Name, "Agents, ") && strings.HasSuffix(n.Name, " in view") {
					icon, found = n.Bounds, true
					break
				}
			}
			if !found {
				t.Fatal("the live face icon is missing")
			}
			img := tt.Image()
			for y := int(icon.Y); y < int(icon.Y+icon.H); y++ {
				for x := int(icon.X); x < int(icon.X+icon.W); x++ {
					if img.RGBAAt(x, y).A != 255 {
						t.Fatalf("POI night=%v pending=%q: transparent dock pixel at %d,%d", night, pending, x, y)
					}
				}
			}
		}
	}
}

func renderScreensAudited(t *testing.T, skin string, night bool) []string {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 25*time.Second*testSlow)
	defer cancel()
	updates := make(chan func(), 64)
	s := &Store{stop: StopWorkspaces, SchemeAuto: night}
	s.Run(ctx, &skinSource{accountSource: &accountSource{fx: loadFixture(t)}, answer: "hold"}, func(fn func()) {
		select {
		case updates <- fn:
		case <-ctx.Done():
		}
	})
	tt := ui.NewTester(s.View, 1180, 760)
	tt.SetDark(night)
	tt.SetVibrancy(true)
	for s.localMachine() == nil || s.localMachine().Snapshot == nil || s.Workspace == nil {
		select {
		case fn := <-updates:
			fn()
		case <-ctx.Done():
			t.Fatal("no fixture workspace")
		}
	}
	var records []string
	themeAudit = func(kind string) { records = append(records, kind) }
	defer func() { themeAudit = nil }()
	draw := func(open func()) {
		drain(updates)
		records = records[:0]
		s.Skin = skin
		open()
		tt.Frame()
		tt.Frame()
	}
	for _, open := range []func(){
		func() { s.goStop(StopWorkspaces) },
		func() { s.goStop(StopAgents) },
		func() { s.goStop(StopArtifacts) },
		func() { s.moreOpen = true },
		func() { s.moreOpen = false; s.skinSheet = true },
		func() { s.skinSheet = false; s.closing = "rr-reviewer"; s.closeErr = "The agent could not be closed." },
		func() { s.closing, s.closeErr = "", ""; s.openFull("rr-reviewer") },
	} {
		draw(open)
		if len(records) > 0 {
			return append([]string(nil), records...)
		}
	}
	return nil
}

// A surface that asks the Material API, and a transparent background anywhere else, are caught
// at the source too: the scene audit can only see what a scene happens to draw.
func TestOnlyManagedGlassTouchesTheWindow(t *testing.T) {
	files, err := filepath.Glob("*.go")
	if err != nil {
		t.Fatal(err)
	}
	material := regexp.MustCompile(`\.Material\(glass\.`)
	transparent := regexp.MustCompile(`Background\(ui\.Transparent\)`)
	for _, f := range files {
		if strings.HasSuffix(f, "_test.go") {
			continue
		}
		src, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		for i, line := range strings.Split(string(src), "\n") {
			if strings.HasPrefix(strings.TrimSpace(line), "//") {
				continue
			}
			if material.MatchString(line) && f != "skin_glass.go" {
				t.Errorf("%s:%d draws a material outside Panel: %s", f, i+1, strings.TrimSpace(line))
			}
			if transparent.MatchString(line) {
				_, ok := outlineOnly[f]
				// The live face sits over the dock or prompt card; only its lit ring is drawn.
				if f == "dock_merged.go" && strings.TrimSpace(line) == "el.Background(ui.Transparent)" {
					ok = true
				}
				if !ok {
					t.Errorf("%s:%d clears its background with no outline-only reason: %s", f, i+1, strings.TrimSpace(line))
				}
			}
		}
	}
}

// POI shares the SkinVI contract but none of Glass's material or hand: Plex Sans names, no
// surfaces, the frame terminal, and the yellow it has always had (not Glass's #F2D338).
func TestPOIWearsNoneOfGlass(t *testing.T) {
	for _, night := range []bool{false, true} {
		k := InkOf("poi", night)
		if strings.Contains(strings.ToLower(k.Face), "mono") {
			t.Errorf("POI night=%v names in Glass's mono face: %s", night, k.Face)
		}
		if k.VI == nil || k.VI.Chrome.Terminal != "frame" || k.VI.Surfaces != nil {
			t.Errorf("POI night=%v carries Glass's surfaces: %+v", night, k.VI)
		}
		if accent := skinOf("poi").Accent; strings.EqualFold(accent, "#F2D338") {
			t.Errorf("POI wears Glass's accent %s", accent)
		}
	}
}

// The window's material follows the skin by name: only Glass draws through it.
func TestSkinIsGlass(t *testing.T) {
	for _, id := range []string{"poi", "paper", "ink", "root", "riso", "nope", ""} {
		if SkinIsGlass(id) {
			t.Errorf("%q turns the window material on", id)
		}
	}
	if !SkinIsGlass("glass") {
		t.Error("Glass does not turn the window material on")
	}
}

// setSkin is the one way the worn skin changes, and it tells the window only when the skin
// really changed: the same id twice is one notice, and every other pick is one notice each.
func TestSetSkinTellsTheWindowOnce(t *testing.T) {
	s := &Store{}
	var told []string
	s.OnSkin = func(id string) { told = append(told, id) }
	for _, id := range []string{"poi", "poi", "glass", "glass", "poi", ""} {
		s.setSkin(id)
	}
	want := []string{"poi", "glass", "poi", ""}
	if strings.Join(told, ",") != strings.Join(want, ",") {
		t.Fatalf("the window was told %v, want %v", told, want)
	}
	// A store with nobody listening still wears what is set.
	s2 := &Store{}
	s2.setSkin("glass")
	if s2.Skin != "glass" {
		t.Fatalf("setSkin without OnSkin wore %q", s2.Skin)
	}
}

// The window's own fallback colour is opaque for every skin but Glass: a frame, a rounded
// corner or a resize can never show the wall, day or night.
func TestWindowLookIsOpaqueEverywhereButGlass(t *testing.T) {
	for _, id := range []string{"poi", "paper", "ink", "root", "riso", "dusk", "nope"} {
		look := WindowLookFor(id)
		if look.Material {
			t.Errorf("%q: the window takes the system material", id)
		}
		if look.Day.A != 255 || look.Night.A != 255 {
			t.Errorf("%q: fallback alpha day %d night %d", id, look.Day.A, look.Night.A)
		}
		if !strings.HasPrefix(look.Background, "light-dark(") || strings.Contains(look.Background, "transparent") {
			t.Errorf("%q: fallback %q", id, look.Background)
		}
	}
	poi := WindowLookFor("poi")
	if poi.Background != "light-dark(#d8cfb9, #171611)" {
		t.Errorf("POI's fallback is %q, not its paper by day and the monitor by night", poi.Background)
	}
	glass := WindowLookFor("glass")
	if !glass.Material || glass.Background != "transparent" || glass.Day.A != 0 || glass.Night.A != 0 {
		t.Errorf("Glass is not clear: %+v", glass)
	}
}
