package app

import (
	"context"
	"encoding/json"
	"image"
	"testing"

	"github.com/egoist/mygo/ui"
)

// App.tsx's composition, as the shell lays the desk out at the workspaces
// stop (parity/ref/d-workspaces.png, scripts/site-demo walk): the bar over
// the stage over the dock. The stops themselves are TestParityStops'; these
// are the frame's own bands, so a drift in what App composes is not averaged
// into a stop's picture.

// p7Desk is the workspaces stop of the demo cast, rendered at the reference size.
func p7Desk(t *testing.T) *Store {
	fx := loadFixture(t)
	s := &Store{Machines: fx.Machines, Skin: "ink", stop: StopWorkspaces, src: parityDeskSource{}}
	for _, a := range fx.Activity {
		s.putActivity(a)
	}
	var canvas Workspace
	json.Unmarshal(fx.Canvas, &canvas)
	s.Workspace = &canvas
	s.List = WorkspaceList{ActiveID: "demo-ws", Workspaces: []WorkspaceMeta{
		{ID: "demo-ws", Name: "Release Room", Icon: "🗂", Dir: "~"},
		{ID: "demo-ws-1796031256500-1", Name: "Docs Site", Icon: "🗂", Dir: "~/docs-site"},
	}}
	return s
}

// HeaderRoute with an agent in full: device / workspace (not current, its edge
// unseen) / the agent (parity/ref/d-full.png, the full view on Reviewer).
func TestP7ParityRouteAgent(t *testing.T) {
	fx := loadFixture(t)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	s := &Store{Machines: fx.Machines, Skin: "ink", stop: StopAgents, src: &accountSource{fx: fx}, ctx: ctx, update: func(func()) {}}
	for _, a := range fx.Activity {
		s.putActivity(a)
	}
	s.openFull("rr-reviewer")
	s.look = LookLive
	ui.Render(s.View, 1180, 760, 1)
	got := ui.Render(s.View, 1180, 760, 1)
	parityOnMac(t)
	ref, err := readPNG("../parity/ref/d-full.png")
	if err != nil {
		t.Fatal(err)
	}
	crop := image.Rect(0, 0, 460, 48)
	sub := func(img image.Image) image.Image {
		return img.(interface {
			SubImage(image.Rectangle) image.Image
		}).SubImage(crop)
	}
	mean, off, _ := compare(sub(got), sub(ref))
	t.Logf("route-agent %v mean |Δ| %.2f / 255, %.1f%% off", crop, mean, off*100)
	if mean > 4.5 || off > .06 {
		t.Errorf("route with an agent drifted: mean %.2f, off %.1f%%", mean, off*100)
	}
}

func TestP7ParityAppFrame(t *testing.T) {
	s := p7Desk(t)
	ui.Render(s.View, 1180, 760, 1)
	got := ui.Render(s.View, 1180, 760, 1)
	parityOnMac(t)
	ref, err := readPNG("../parity/ref/d-workspaces.png")
	if err != nil {
		t.Fatal(err)
	}
	// The bar (its route is HeaderRoute's own), the dock, and the desk whole.
	for _, c := range []struct {
		name string
		crop image.Rectangle
		mean float64
		off  float64
	}{
		{"bar", image.Rect(300, 0, 1180, 48), 2.5, .02},
		{"route", image.Rect(0, 0, 320, 48), 4.5, .06},   // the mark and HeaderRoute's pills
		{"header", image.Rect(0, 0, 1180, 49), 4.5, .06}, // Header.tsx whole, its rule included
		{"dock", image.Rect(0, 660, 1180, 760), 4.0, .05},
		{"desk", image.Rect(0, 0, 1180, 760), 2.5, .03},
	} {
		sub := func(img image.Image) image.Image {
			return img.(interface {
				SubImage(image.Rectangle) image.Image
			}).SubImage(c.crop)
		}
		mean, off, diff := compare(sub(got), sub(ref))
		writePNG(t, "../parity/out/app-"+c.name+"-diff.png", diff)
		t.Logf("%-8s %v mean |Δ| %.2f / 255, %.1f%% off", c.name, c.crop, mean, off*100)
		if mean > c.mean || off > c.off {
			t.Errorf("%s drifted: mean %.2f (budget %.2f), off %.1f%% (budget %.1f%%)", c.name, mean, c.mean, off*100, c.off*100)
		}
	}
}

// Before the fleet has said anything the route still names the loaded
// workspace, under the 🗂 (useActiveWorkspace's fallback).
func TestP7RouteFallsBackToTheLoadedWorkspace(t *testing.T) {
	s := &Store{Skin: "ink", stop: StopWorkspaces, Workspace: &Workspace{Name: "Release Room"}}
	tt := ui.NewTester(s.View, 1180, 760)
	if !tt.HasText("Release Room") || !tt.HasText("🗂") {
		t.Fatalf("route without a fleet: %q", tt.Texts())
	}
}

// HeaderRoute inside another machine (ref-p7-shots.mjs · route-remote*): at its
// workspaces, in a workspace, on an agent; and its steps command the guest.
func TestP7ParityRouteRemote(t *testing.T) {
	for _, tc := range []struct {
		name string
		in   p7RemoteRoute
	}{
		{"route-remote", p7RemoteRoute{device: "Studio Mini"}},
		{"route-remote-ws", p7RemoteRoute{device: "Studio Mini", workspace: "Ops"}},
		{"route-remote-agent", p7RemoteRoute{device: "Studio Mini", workspace: "Ops", agent: "Scout"}},
	} {
		s := p7Desk(t)
		in := tc.in
		s.p7Inside = &in
		p7Shot(t, tc.name, s, image.Rect(0, 0, 340, 48), 4.5, .06)
	}
	s := p7Desk(t)
	s.p7Inside = &p7RemoteRoute{device: "Studio Mini", workspace: "Ops", agent: "Scout"}
	var asked []string
	s.p7GuestCommand = func(kind string) { asked = append(asked, kind) }
	tt := ui.NewTester(s.View, 1180, 760)
	if !tt.HasText("Ops") || !tt.HasText("Scout") {
		t.Fatalf("remote route: %q", tt.Texts())
	}
	must(t, tt.Click("Studio Mini: its workspaces, and again every device"))
	must(t, tt.Click("back to the workspace"))
	if len(asked) != 2 || asked[0] != "device" || asked[1] != "workspace" {
		t.Fatalf("commands: %v", asked)
	}
}
