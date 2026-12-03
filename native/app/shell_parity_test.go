package app

import (
	"context"
	"encoding/json"
	"image"
	"os"
	"path/filepath"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// The shell against the renderer (parity/ref-shell.mjs shoots both from the
// reference fixture at 1180×760, ×1): the ⋯ menu open over the devices stop,
// and the workspace wall open on Docs Site.
//
//	go test ./app -run ShellParity -v

// shellParitySource is the desktop's launch settings and nothing else the
// menu reads: a row is drawn only where the source backs it.
type shellParitySource struct{ source.Source }

func (shellParitySource) LaunchStatus(context.Context) (*source.LaunchStatus, error) { return nil, nil }
func (shellParitySource) SaveLaunch(context.Context, source.LaunchChoices) (*source.LaunchStatus, error) {
	return nil, nil
}

func shellParityStore(t *testing.T) *Store {
	fx := loadFixture(t)
	s := &Store{Machines: fx.Machines, Skin: "ink", stop: StopDevices, src: shellParitySource{}}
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
	// What the reference page's bridge answers: Magpie on, the switch off, usage data off, the demo cast.
	s.routing = &routing{state: &RouteState{Status: "online"}, read: true, available: true}
	s.remote = &remoteRows{access: &source.RemoteAccess{}}
	s.remote.access.Control.Available = true
	s.shell.telemetry = &source.TelemetryStatus{}
	s.shell.demo = true
	return s
}

func TestShellParity(t *testing.T) {
	out := filepath.Join("..", "parity", "out")
	os.MkdirAll(out, 0o755)
	cases := []struct {
		name      string
		open      func(s *Store)
		crop      image.Rectangle // the part this port drew; the rest is the devices stop's own budget
		mean, off float64
	}{
		{"more", func(s *Store) { s.moreOpen = true }, image.Rect(905, 40, 1170, 525), 4.5, 0.06},
		{"wall", func(s *Store) { s.openWorkspaceWall() }, image.Rect(0, 49, 1180, 760), 3.4, 0.012},
	}
	for _, tc := range cases {
		s := shellParityStore(t)
		s.ctx = context.Background()
		tc.open(s)
		ui.Render(s.View, 1180, 760, 1) // the first frame notes the recency the wall orders by
		got := ui.Render(s.View, 1180, 760, 1)
		writePNG(t, filepath.Join(out, tc.name+".png"), got)
		parityOnMac(t)
		ref, err := readPNG(filepath.Join("..", "parity", "ref", "d-"+tc.name+".png"))
		if err != nil {
			t.Fatalf("%s: no reference (%v); run parity/ref-shell.mjs", tc.name, err)
		}
		mean, off, diff := compare(got, ref)
		writePNG(t, filepath.Join(out, tc.name+"-diff.png"), diff)
		cm, co, _ := compare(got.SubImage(tc.crop), ref.(interface {
			SubImage(image.Rectangle) image.Image
		}).SubImage(tc.crop))
		t.Logf("%-5s whole mean |Δ| %.2f, %.1f%% off; its own part %v: mean %.2f, %.1f%% off", tc.name, mean, off*100, tc.crop, cm, co*100)
		if cm > tc.mean || co > tc.off {
			t.Errorf("%s drifted from the renderer: mean %.2f (budget %.2f), off %.1f%% (budget %.1f%%); see parity/out/%s-diff.png",
				tc.name, cm, tc.mean, co*100, tc.off*100, tc.name)
		}
	}
}
