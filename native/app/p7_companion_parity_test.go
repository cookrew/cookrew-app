package app

import (
	"context"
	"image"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

func p7Crop(t *testing.T, name string, got *image.RGBA, crop image.Rectangle) {
	t.Helper()
	writePNG(t, "../parity/out/p7-"+name+".png", got)
	parityOnMac(t)
	want, err := readPNG("../parity/ref/p7-" + name + ".png")
	if err != nil {
		t.Fatal(err)
	}
	type sub interface {
		SubImage(image.Rectangle) image.Image
	}
	mean, off, _ := compare(got.SubImage(crop), want.(sub).SubImage(crop))
	t.Logf("%-16s %v mean |Δ| %.2f / 255, %.1f%% off", name, crop, mean, off*100)
	if mean > 4.5 || off > .06 {
		t.Errorf("%s drifted: mean %.2f, off %.1f%%", name, mean, off*100)
	}
}

// CompanionAvatar (ref-p7-shots.mjs · companion): nobody at (100,101), "Drej Ren" at (140,101).
func TestP7ParityCompanion(t *testing.T) {
	RegisterFonts()
	k := InkOf("ink", false)
	nobody, drej := &Store{}, &Store{}
	drej.account.status.DisplayName = "Drej Ren"
	got := ui.Render(func(c *ui.Context) {
		ui.Box(c).Fill().Background(k.Paper).Children(func() {
			// The avatar sits Right(r) Top(12) in its parent: parents placed so it lands where the page put it.
			ui.Box(c).Absolute().Left(100-200+24+54).Top(101-12).Size(200, 40).Children(func() { nobody.p7CompanionAvatar(c, k, 54) })
			ui.Box(c).Absolute().Left(140-200+24+54).Top(101-12).Size(200, 40).Children(func() { drej.p7CompanionAvatar(c, k, 54) })
		})
	}, 1180, 760, 1)
	p7Crop(t, "companion", got, image.Rect(96, 97, 168, 129))
	if p7CompanionInitials("drej") != "DR" || p7CompanionInitials("Drej Ren") != "DR" || p7CompanionInitials("a.b") != "A." || p7CompanionInitials("  ") != "?" {
		t.Fatal("initialsOf")
	}
}

// The companion's sheet (companion-sheet) and PathSheet (path-sheet) over the paper.
func TestP7ParityPathSheets(t *testing.T) {
	RegisterFonts()
	k := InkOf("ink", false)
	sheet := func(draw func(c *ui.Context)) *image.RGBA {
		return ui.Render(func(c *ui.Context) {
			ui.Box(c).Fill().Background(k.Paper).Children(func() { draw(c) })
		}, 1180, 760, 1)
	}
	none := &Store{p7CompanionOpen: true}
	p7Crop(t, "companion-sheet", sheet(func(c *ui.Context) { none.p7CompanionSheet(c, k, 1180, 760) }), image.Rect(372, 328, 808, 432))
	lat := 42.0
	ps := &Store{p7PathOpen: true, Link: "live", PathOrigin: "https://192-168-2-40.0f3a9b2c7d.d.cookrew.dev", PathDesktop: "Studio Mac", PathRelayed: false}
	ps.PathLatency, ps.PathMachines = &lat, true
	p7Crop(t, "path-sheet", sheet(func(c *ui.Context) { ps.p7PathSheet(c, k, 1180, 760) }), image.Rect(372, 306, 808, 454))
}

// A page reached from elsewhere wears the companion's avatar; a press opens
// its sheet and any press closes it. The owner's page keeps the owner's.
func TestP7CompanionInTheBar(t *testing.T) {
	RegisterFonts()
	s := &Store{Skin: "ink", stop: StopWorkspaces, Workspace: &Workspace{Name: "Release Room"}, src: &p7CompanionSource{}}
	s.account.status.Username = "drej"
	tt := ui.NewTester(s.View, 1180, 760)
	if !tt.HasText("DR") {
		t.Fatalf("no companion: %q", tt.Texts())
	}
	must(t, tt.Click("Account DR"))
	tt.Frame()
	if !tt.HasText("Manage your account on the Mac.") {
		t.Fatalf("no sheet: %q", tt.Texts())
	}
	must(t, tt.Click("Account"))
	tt.Frame()
	if tt.HasText("Manage your account on the Mac.") {
		t.Fatal("a press inside kept the sheet")
	}
}

type p7CompanionSource struct{ p7LaneSource }

func (*p7CompanionSource) AccountStatus(context.Context) (source.AccountStatus, error) {
	return source.AccountStatus{AccountFace: source.AccountFace{Username: "drej"}}, nil
}
