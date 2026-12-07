package app

import (
	"context"
	"fmt"
	"slices"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// Owner, 2026-12-07: "设备引导现在不能往下拉" — the guide could not be
// scrolled down. The first run's tool check carries the guide (Your computers)
// and the ways in, Cookrew Cloud among them; a wheel over the page must bring
// its foot, the Continue button, into the window.
func TestDevicesGuidePageScrollsToItsFoot(t *testing.T) {
	s, settle := p5Store(t)
	s.stop = StopWorkspaces
	s.first = &firstRun{stage: "preflight", rows: p5PreflightRows(t)}
	s.routing = &routing{read: true, available: true, state: p5Route()}
	s.src = p1GuideSource{p2DeskSource: s.src.(p2DeskSource), MagpieGuide: newSettingsSource(t)}
	s.modelGuide.live = &source.MagpieLive{Values: &source.MagpieValues{Magpie: true}}
	settle()

	const w, h = 1180, 760
	tt := ui.NewTester(s.View, w, h)
	tt.Frame()
	settle()
	tt.Frame()
	if !tt.HasText("Let’s check this computer") {
		t.Fatalf("no tool check: %q", tt.Texts())
	}
	if !tt.HasText("Your computers") && !tt.HasText(Caps("Your computers")) {
		t.Fatalf("the guide is not drawn: %q", tt.Texts())
	}
	foot, ok := tt.Find("Continue")
	if ok && foot.Y+foot.H <= h {
		t.Fatalf("the page fits the window, nothing to scroll: Continue at %+v", foot)
	}
	// The wheel goes where a reader's pointer is: over the guide's own parts.
	for i := 0; i < 12; i++ {
		x, y := float32(w/2), float32(h/2)
		for _, over := range []string{"1 · Add your computers", Caps("Your computers"), "Your computers", "Cookrew Cloud"} {
			if r, ok := tt.Find(over); ok && r.Y > 0 && r.Y+r.H < h {
				x, y = r.X+r.W/2, r.Y+r.H/2
				break
			}
		}
		tt.Scroll(x, y, 0, 300)
		tt.Frame()
	}
	foot, ok = tt.Find("Continue")
	if !ok || foot.Y < 0 || foot.Y+foot.H > h {
		t.Fatalf("after the wheel Continue is at %+v (found %v), the window is %dx%d", foot, ok, w, h)
	}
}

// The routing panel carries the same ways (Cookrew Cloud among them) and the
// devices; on a laptop-high window its foot is past the window, and a wheel
// over the panel must bring it in.
func TestRoutingPanelScrollsToItsFoot(t *testing.T) {
	src := newSettingsSource(t)
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	updates := make(chan func(), 64)
	s := &Store{stop: StopWorkspaces}
	s.Run(ctx, src, func(fn func()) { updates <- fn })
	const w, h = 1180, 760
	tt := ui.NewTester(s.View, w, h)
	poll := func(what string, ready func() bool) {
		t.Helper()
		for {
			tt.Frame()
			if ready() {
				return
			}
			select {
			case fn := <-updates:
				fn()
			case <-time.After(20 * time.Millisecond):
			case <-ctx.Done():
				t.Fatalf("%s: %q", what, tt.Texts())
			}
		}
	}
	poll("the canvas", func() bool { return s.Workspace != nil })
	if err := tt.Click("More"); err != nil {
		t.Fatal(err)
	}
	tt.Frame()
	if err := tt.Click("Routing"); err != nil {
		t.Fatal(err)
	}
	const last = "a served session never gets this machine's route; lending a budget is the next round"
	poll("the panel", func() bool { return tt.HasText(last) && s.modelGuide.peers != nil })
	for i := 0; i < 20 && len(updates) > 0; i++ {
		(<-updates)()
		tt.Frame()
	}
	foot, _ := tt.Find(last)
	if foot.Y+foot.H <= h {
		t.Fatalf("the panel fits the window, nothing to scroll: its foot at %+v", foot)
	}
	head, _ := tt.Find("⇄ ROUTING")
	for i := 0; i < 12; i++ {
		tt.Scroll(head.X+200, h/2, 0, 300)
		tt.Frame()
	}
	foot, ok := tt.Find(last)
	if !ok || foot.Y < 0 || foot.Y+foot.H > h {
		t.Fatalf("after the wheel the panel's foot is at %+v (found %v), the window %dx%d", foot, ok, w, h)
	}
}

// Owner, 2026-12-07: the Launch settings sheet's devices could not be scrolled
// down. An account with many devices makes the sheet longer than the window; a
// wheel over its rows must bring the last device and the sheet's foot in.
func TestLaunchSettingsDevicesScrollToTheLast(t *testing.T) {
	src := newSettingsSource(t)
	const w, h = 1180, 760
	s, tt, poll, click := settingsHarness(t, src, h)
	poll("the canvas", func() bool { return s.Workspace != nil })
	click("More")
	click("Launch settings")
	// The sheet itself drawn (its status read) with its devices: "Studio Mac" alone is the bar's too.
	poll("the sheet", func() bool {
		return s.launch != nil && s.launch.status != nil && s.launch.devices.read && tt.HasText("Terminal host") && tt.HasText("· This computer")
	})
	many := slices.Clone(s.launch.devices.machines)
	for i := 1; i <= 30; i++ {
		many = append(many, AccountMachine{ID: fmt.Sprintf("box-%02d", i), Name: fmt.Sprintf("Sandbox %02d", i)})
	}
	s.launch.devices.machines = many
	tt.Frame()
	if _, ok := tt.Find("Sandbox 01"); !ok {
		t.Fatalf("no added devices: %q", tt.Texts())
	}
	last, ok := tt.Find("Device Sandbox 30")
	if ok && last.Y+last.H <= h {
		t.Fatalf("the sheet fits the window, nothing to scroll: last device at %+v", last)
	}
	for i := 0; i < 30; i++ {
		// Over the sheet, low in the window, where its device rows come up.
		sheet, _ := tt.Find("Launch settings")
		tt.Scroll(sheet.X+sheet.W/2, min(sheet.Y+sheet.H-40, float32(h-60)), 0, 300)
		tt.Frame()
	}
	last, ok = tt.Find("Device Sandbox 30")
	if !ok || last.Y < 0 || last.Y+last.H > h {
		t.Fatalf("after the wheel the last device is at %+v (found %v), the window %dx%d", last, ok, w, h)
	}
}
