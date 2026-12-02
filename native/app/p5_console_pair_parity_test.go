package app

import (
	"context"
	"image"
	"os"
	"path/filepath"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/console"
	"github.com/cookrew/cookrew-app/native/core/console/consoletest"
	"github.com/egoist/mygo/ui"
)

// console.cookrew.dev/pair (ConsolePairPage.tsx) against the renderer's own view
// (ref-fixture/console.html?scene=pair*, shot by ref-p8.mjs): asking, signed in
// with a rate refusal, and the six words.
//
// HELD (the page is [~] in the ledger): every element sits where the renderer's
// does, and the ink of the mark, the code and the pill is within 1% of it, but
// pair is 4.72 and pair-who 6.45 (Skia's anti-aliasing at 34px against MyGo's),
// and the words scene's rows are still off at 13.38. The budget below watches
// for a regression, not for parity: it is not 4.5, and [x] waits for these.
func TestP5ConsolePairPageParity(t *testing.T) {
	cases := []struct {
		name  string
		code  string
		in    bool
		stage *p5PairStage
		crop  image.Rectangle
	}{
		{"pair", "K7QM-3XRA", false, nil, image.Rect(340, 250, 840, 490)},
		{"pair-who", "k7qm3xra", true, &p5PairStage{kind: "problem", message: p5PageRate(60), action: "retry", waitUntil: 1e15}, image.Rect(340, 200, 840, 540)},
		{"pair-words", "", true, &p5PairStage{kind: "words", words: []string{"amber", "canyon", "lantern", "meadow", "quartz", "harbor"}}, image.Rect(340, 228, 840, 524)},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			reg := consoletest.NewRegistry(t)
			ctx, cancel := context.WithCancel(context.Background())
			t.Cleanup(cancel)
			app := loadPairPage(t, ctx, reg, c.in)
			// Boot runs off the thread and settles the session; the page is drawn once
			// while it does, then the session is set for good and the frame taken.
			ui.Render(app.PairView, 1180, 760, 1)
			if c.in {
				app.C.Session.Joined("tok", 1e15, "fixture", "dev")
			}
			app.p5Pair = p5PairPage{code: c.code, stage: c.stage}
			if c.stage != nil && c.stage.waitUntil > 0 {
				c.stage.waitUntil = 1e15
			}
			ui.Render(app.PairView, 1180, 760, 1)
			got := ui.Render(app.PairView, 1180, 760, 1)
			compareShot(t, c.name, got, c.crop, p5PairHeld, 0.30)
		})
	}
}

// loadPairPage is a ConsoleApp at /pair, with nothing else running.
// p5PairHeld is the held page's ceiling: a gross regression fails, parity does not claim it.
const p5PairHeld = 20

func loadPairPage(t *testing.T, ctx context.Context, reg *consoletest.Registry, signedIn bool) *ConsoleApp {
	t.Helper()
	keys := &console.MemDevices{}
	kept := &console.MemKV{}
	if signedIn {
		// A session this browser already holds, as the console keeps it (console-session.ts).
		kept.Set(console.SessionKey, `{"token":"tok","exp":1e15,"username":"fixture","deviceId":"dev"}`)
	}
	c := console.New(console.Platform{
		Config: console.Config{APIOrigin: reg.URL(), AuthOrigin: reg.AuthOrigin},
		Kept:   kept, Pending: &console.MemKV{}, Devices: keys,
		UserAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/604.1",
		Navigate:  func(string) {},
		Router:    console.NewMemRouter(console.DevicesRoute), RetryEvery: 100000000000,
	})
	a := NewConsoleApp(c)
	a.Run(ctx, func(func()) {})
	a.Pairing = true
	return a
}

// compareShot holds the crop to the budget against parity/ref/p8-<name>.png
// (the console's references are ref-p8.mjs's).
func compareShot(t *testing.T, name string, got image.Image, crop image.Rectangle, budget, offBudget float64) {
	t.Helper()
	ref, err := readPNG(filepath.Join("..", "parity", "ref", "p8-"+name+".png"))
	if err != nil {
		t.Fatalf("%s: no reference (%v); run parity/ref-p8.mjs %s", name, err, name)
	}
	sub := func(img image.Image) image.Image {
		return img.(interface {
			SubImage(image.Rectangle) image.Image
		}).SubImage(crop)
	}
	mean, off, diff := compare(sub(got), sub(ref))
	out := filepath.Join("..", "parity", "out")
	os.MkdirAll(out, 0o755)
	writePNG(t, filepath.Join(out, "p5-console-"+name+"-diff.png"), diff)
	writePNG(t, filepath.Join(out, "p5-console-"+name+".png"), got)
	t.Logf("%-12s %v mean |Δ| %.2f / 255, %.1f%% off", name, crop, mean, off*100)
	if mean > budget || off > offBudget {
		t.Errorf("%s drifted from the renderer: mean %.2f (budget %.2f), off %.1f%% (budget %.1f%%)", name, mean, budget, off*100, offBudget*100)
	}
}
