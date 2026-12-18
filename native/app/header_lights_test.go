package app

import (
	"testing"

	"github.com/egoist/mygo/ui"
)

// A MAC'S BAR IS ITS TITLE BAR (win_window_other.go · windowShape): no title
// line above it, the traffic lights over its left end. What the bar draws
// starts after their room, as the Electron build's 88px did; with no lights
// (full screen, Windows, Linux) it starts where it always did.

func TestHeaderKeepsClearOfTrafficLights(t *testing.T) {
	s := winCaptionStore(t, nil)
	tt := ui.NewTester(s.View, 1180, 760)
	tt.Frame()
	bare, ok := tt.Find("Release Room")
	if !ok {
		t.Fatalf("no workspace step on the bar: %v", tt.Texts())
	}

	const lights = 72
	tt.SetTitleBar(ui.TitleBar{Height: HeaderH - 1, Left: lights, Bottom: 31})
	tt.Frame()
	inset, ok := tt.Find("Release Room")
	if !ok {
		t.Fatalf("no workspace step under the lights: %v", tt.Texts())
	}
	// The brand mark leaves the route on a fractional x: compare to a hundredth of a point.
	if d := inset.X - (bare.X + lights); d > .01 || d < -.01 || inset.Y != bare.Y {
		t.Fatalf("the route sits at %+v with the lights, %+v without: it moves right by their room", inset, bare)
	}
	if inset.Y > HeaderH {
		t.Fatalf("the route left the bar: %+v", inset)
	}

	// Full screen hides the lights: the bar is as it was.
	tt.SetTitleBar(ui.TitleBar{})
	tt.Frame()
	if back, _ := tt.Find("Release Room"); back.X != bare.X {
		t.Fatalf("the route sits at %+v once the lights hide, want %+v", back, bare)
	}
}
