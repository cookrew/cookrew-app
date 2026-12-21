package app

import (
	"context"
	"fmt"
	"image"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/console"
	"github.com/cookrew/cookrew-app/native/core/console/consoletest"
	"github.com/egoist/mygo/ui"
)

// console.cookrew.dev/pair (ConsolePairPage.tsx) against the renderer's own view
// (ref-fixture/console.html?scene=pair*, shot by ref-p8.mjs): asking, signed in
// with a rate refusal, and the six words.
// p5PairClock is the frozen clock: the code has 5:00, and a rate refusal 60 s.
const p5PairClock = 1.79e12

func TestP5ConsolePairPageParity(t *testing.T) {
	was := p5PairNow
	p5PairNow = func() float64 { return p5PairClock }
	t.Cleanup(func() { p5PairNow = was })
	cases := []struct {
		name  string
		code  string
		in    bool
		stage *p5PairStage
		crop  image.Rectangle
	}{
		{"pair", "K7QM-3XRA", false, nil, image.Rect(340, 250, 840, 490)},
		{"pair-who", "k7qm3xra", true, &p5PairStage{kind: "problem", message: p5PageRate(60), action: "retry", waitUntil: p5PairClock + 60000}, image.Rect(340, 200, 840, 540)},
		{"pair-words", "", true, &p5PairStage{kind: "words", words: []string{"amber", "canyon", "lantern", "meadow", "quartz", "harbor"}}, image.Rect(340, 228, 840, 524)},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			reg := consoletest.NewRegistry(t)
			ctx, cancel := context.WithCancel(context.Background())
			t.Cleanup(cancel)
			app := loadPairPage(t, ctx, reg, c.in)
			// Draw once to settle the page before taking the frame.
			ui.Render(app.PairView, 1180, 760, 1)
			app.p5Pair = p5PairPage{code: c.code, stage: c.stage}
			if c.stage != nil && c.stage.waitUntil > 0 {
				c.stage.waitUntil = 1e15
			}
			ui.Render(app.PairView, 1180, 760, 1)
			got := ui.Render(app.PairView, 1180, 760, 1)
			compareShot(t, c.name, got, c.crop, 4.5, 0.06)
		})
	}
}

// loadPairPage is a ConsoleApp at /pair, with nothing else running.
func loadPairPage(t *testing.T, ctx context.Context, reg *consoletest.Registry, signedIn bool) *ConsoleApp {
	t.Helper()
	keys := &console.MemDevices{}
	kept := &console.MemKV{}
	if signedIn {
		// A session this browser already holds, as the console keeps it (console-session.ts).
		kept.Set(console.SessionKey, fmt.Sprintf(`{"token":"tok","exp":%d,"username":"fixture","deviceId":"dev"}`, time.Now().Add(time.Hour).UnixMilli()))
	}
	c := console.New(console.Platform{
		Config: console.Config{APIOrigin: reg.URL(), AuthOrigin: reg.AuthOrigin},
		Kept:   kept, Pending: &console.MemKV{}, Devices: keys,
		UserAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/604.1",
		Navigate:  func(string) {},
		Router:    console.NewMemRouter(console.DevicesRoute), RetryEvery: 100000000000,
	})
	a := NewConsoleApp(c)
	a.Pairing = true
	booted := make(chan struct{}, 1)
	a.Run(ctx, func(func()) {
		select {
		case booted <- struct{}{}:
		default:
		}
	})
	select {
	case <-booted:
	case <-time.After(20 * time.Second * testSlow):
		t.Fatal("pair page session did not boot")
	}
	return a
}

func TestP5PairPageFixtureBootsOnlySession(t *testing.T) {
	for _, signedIn := range []bool{false, true} {
		t.Run(fmt.Sprint(signedIn), func(t *testing.T) {
			reg := consoletest.NewRegistry(t)
			ctx, cancel := context.WithCancel(context.Background())
			t.Cleanup(cancel)
			a := loadPairPage(t, ctx, reg, signedIn)
			want := console.StatusOut
			if signedIn {
				want = console.StatusIn
			}
			if who := a.C.Session.Get(); who.Status != want || (signedIn && who.Username != "fixture") {
				t.Fatalf("session = %+v, want %s", who, want)
			}
			if view, _ := a.C.Runtime.State(); view.Kind != "starting" {
				t.Fatalf("pair page booted the devices runtime: %s", view.Kind)
			}
			tt := ui.NewTester(a.PairView, 1180, 760)
			tt.Frame()
			if _, found := tt.Find(p5PageAs("fixture")); found != signedIn {
				t.Fatalf("signed-in identity visible = %v, want %v", found, signedIn)
			}
		})
	}
}

// compareShot holds the crop to the budget against parity/ref/p8-<name>.png
// (the console's references are ref-p8.mjs's).
func compareShot(t *testing.T, name string, got image.Image, crop image.Rectangle, budget, offBudget float64) {
	t.Helper()
	parityOnMac(t)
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
