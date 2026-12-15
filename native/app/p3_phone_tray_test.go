package app

import (
	"image"
	"path/filepath"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// p3PhonePrompt is the crew on a phone with the box open and its words focused.
func p3PhonePrompt(t *testing.T, stop Stop) (*Store, *ui.Tester) {
	t.Helper()
	s, tt := phoneCrew(t, stop)
	s.pr.open = true
	s.pr.ear.avail = true // the reference's page has an ear: 🎤 stands beside Send
	tt.Frame()
	tt.Frame()
	if err := tt.Click("Prompt for a new agent"); err != nil {
		t.Fatal(err)
	}
	tt.Frame()
	tt.Frame()
	// The box takes the bar's slot over 180 ms (dock.go · dockMotion): the picture is the box at rest.
	tt.Advance(200 * time.Millisecond)
	return s, tt
}

// On a phone (global-prompt.css · max-width 700) the pill is one row, chip · words · 🎤 · Send,
// all inside the screen; model · effort and the tools float as a row of chips 8 over it while the
// words have the focus. A tap on ^ keeps the focus (ExtrasToggle · keepFocus), so the tray stays
// and opens the tools in it. Before, the tune chip and the tools stood in the pill and pushed ^
// (x 381–390) and Send (x 415) off a 390 screen.
func TestP3PhoneTrayFits(t *testing.T) {
	// The Agents page's foot is the chat's own (agents_chat.go); the phone's prompt pill is
	// the workspaces page's, where it still stands.
	_, tt := p3PhonePrompt(t, StopWorkspaces)
	in := func(label string) ui.Rect {
		t.Helper()
		r, ok := tt.Find(label)
		if !ok {
			t.Fatalf("no %q: %q", label, tt.Texts())
		}
		if r.X < 0 || r.X+r.W > 390 {
			t.Fatalf("%q off the screen: %+v", label, r)
		}
		return r
	}
	send, field := in("Send"), in("Prompt for a new agent")
	more, tune := in("More tools"), in("The new agent's model and effort: default")
	if more.Y+more.H > field.Y-8 || tune.Y+tune.H > field.Y-8 || send.Y < field.Y-4 {
		t.Fatalf("the tray is not a row over the pill: more %+v tune %+v field %+v send %+v", more, tune, field, send)
	}
	tt.FingerDown(more.X+more.W/2, more.Y+more.H/2)
	tt.FingerUp(more.X+more.W/2, more.Y+more.H/2)
	tt.Frame()
	tt.Frame()
	in("More tools")
	if a, ok := tt.Find("Attach files"); !ok || a.Y != more.Y {
		t.Fatalf("^ did not open the tools in the tray: %+v %v; %q", a, ok, tt.Texts())
	}
}

// The phone's box with its tray up, against the renderer at 390×844 (ref-p3-shots.mjs ·
// phone-prompt): the pill, then the tray's chips.
func TestP3ParityPhonePrompt(t *testing.T) {
	_, tt := p3PhonePrompt(t, StopWorkspaces)
	got := tt.Image()
	writePNG(t, filepath.Join("..", "parity", "out", "p3-phone-prompt.png"), got)
	parityOnMac(t)
	ref, err := readPNG(filepath.Join("..", "parity", "ref", "p3-phone-prompt.png"))
	if err != nil {
		t.Fatalf("no reference: %v", err)
	}
	for _, crop := range []image.Rectangle{image.Rect(4, 784, 386, 842), image.Rect(4, 744, 146, 784)} {
		sub := func(img image.Image) image.Image {
			return img.(interface {
				SubImage(image.Rectangle) image.Image
			}).SubImage(crop)
		}
		mean, off, _ := compare(sub(got), sub(ref))
		t.Logf("phone-prompt     %v mean |Δ| %.2f / 255, %.1f%% off", crop, mean, off*100)
		if mean > 4.5 || off > .06 {
			t.Errorf("phone-prompt %v drifted from the renderer: mean %.2f, off %.1f%%", crop, mean, off*100)
		}
	}
}
