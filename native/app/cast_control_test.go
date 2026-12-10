package app

import (
	"bytes"
	"image"
	"image/color"
	"image/png"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// fakeCastLine captures what the phone sends to the Mac.
type fakeCastLine struct{ sent []map[string]any }

func (f *fakeCastLine) Send(m map[string]any) { f.sent = append(f.sent, m) }
func (f *fakeCastLine) Close()                {}

func lastKinds(f *fakeCastLine) []any {
	out := make([]any, 0, len(f.sent))
	for _, m := range f.sent {
		out = append(out, m["t"])
	}
	return out
}

func sentKind(f *fakeCastLine, kind string) bool {
	for _, m := range f.sent {
		if m["t"] == kind {
			return true
		}
	}
	return false
}

// A desktop-session-only card is view-only here until this device holds control;
// the Mac enforces it too, so this only keeps the phone from sending input the
// Mac would drop. Ordinary cards (no t:"control") are untouched.
func TestADesktopSessionCardIsViewOnlyUntilThisDeviceHoldsControl(t *testing.T) {
	line := &fakeCastLine{}
	v := &castView{id: "b1", open: true, line: line, hasRev: true, revision: 1, frameRev: 1}

	// Ordinary card: never view-only from control, and take/stop are available.
	if v.viewOnly() {
		t.Fatal("an ordinary card read as view-only")
	}

	// The Mac marks it protected, nobody holding: view-only, cannot drive.
	v.take(map[string]any{"t": "control", "youHold": false, "holder": nil}, nil, 0, 0)
	if !v.viewOnly() || v.canDrive() {
		t.Fatalf("a protected card with no control is drivable: viewOnly=%v canDrive=%v", v.viewOnly(), v.canDrive())
	}
	// A press is dropped before it leaves the phone.
	line.sent = nil
	v.send(map[string]any{"t": "down", "x": 0.5, "y": 0.5}, true)
	if len(line.sent) != 0 {
		t.Fatalf("a press was sent for a view-only card: %v", lastKinds(line))
	}

	// This device takes control: the Mac grants it and says youHold.
	v.takeControl()
	if lastKinds(line)[len(line.sent)-1] != "take-control" {
		t.Fatalf("take control did not ask the Mac: %v", lastKinds(line))
	}
	v.take(map[string]any{"t": "control", "youHold": true, "holder": "Owner iPhone"}, nil, 0, 0)
	if v.viewOnly() {
		t.Fatal("still view-only after taking control")
	}
	if v.controlHolder != "Owner iPhone" {
		t.Fatalf("holder not shown: %q", v.controlHolder)
	}

	// Stop (or hand-back): the Mac is told, and the card falls back to view-only
	// as soon as the Mac says youHold is false again.
	line.sent = nil
	v.stopControl()
	if lastKinds(line)[0] != "stop-control" {
		t.Fatalf("stop did not tell the Mac: %v", lastKinds(line))
	}
	v.take(map[string]any{"t": "control", "youHold": false}, nil, 0, 0)
	if !v.viewOnly() || v.canDrive() {
		t.Fatal("not view-only again after Stop")
	}
}

// The visible controls: Take control appears while view-only (and Stop does
// not), clicking it asks the Mac, and once this device holds control Stop
// appears and clicking it asks the Mac and returns the card to view-only.
func TestNativeTakeControlAndStopAreClickable(t *testing.T) {
	line := &fakeCastLine{}
	v := &castView{id: "b1", open: true, line: line, hasRev: true, revision: 1, frameRev: 1}
	v.take(map[string]any{"t": "control", "youHold": false, "holder": "Owner iPad"}, nil, 0, 0)
	tt := ui.NewTester(func(c *ui.Context) { v.pageView(c, InkOf("ink", false), "page", 600, 400) }, 600, 400)

	// View-only: Take control is offered, Stop is not.
	if err := tt.Click("Stop"); err == nil {
		t.Fatal("Stop was offered while the card is view-only")
	}
	line.sent = nil
	if err := tt.Click("Take control"); err != nil {
		t.Fatalf("Take control is not shown/clickable while view-only: %v", err)
	}
	if !sentKind(line, "take-control") {
		t.Fatalf("clicking Take control did not ask the Mac: %v", lastKinds(line))
	}

	// The Mac grants it to this device: now Stop is offered, Take control is gone.
	v.take(map[string]any{"t": "control", "youHold": true, "holder": "This phone", "until": nowMs() + 60_000}, nil, 0, 0)
	tt.Frame() // re-render with the new control state
	line.sent = nil
	if err := tt.Click("Take control"); err == nil {
		t.Fatal("Take control still offered while this device holds control")
	}
	if err := tt.Click("Stop"); err != nil {
		t.Fatalf("Stop is not shown/clickable while controlling: %v", err)
	}
	if !sentKind(line, "stop-control") {
		t.Fatalf("clicking Stop did not ask the Mac: %v", lastKinds(line))
	}
	// Stop returned the card to view-only at once.
	if !v.viewOnly() {
		t.Fatal("the card did not fall back to view-only after Stop")
	}
}

// Control lapses promptly on expiry, with no Mac push: the card is view-only and
// no input leaves the phone once the lease is past.
func TestNativeControlLapsesOnExpiry(t *testing.T) {
	line := &fakeCastLine{}
	v := &castView{id: "b1", open: true, line: line, hasRev: true, revision: 1, frameRev: 1}
	v.take(map[string]any{"t": "control", "youHold": true, "holder": "This phone", "until": nowMs() - 1}, nil, 0, 0)
	if v.holdsControl() || !v.viewOnly() {
		t.Fatalf("an expired grant still drives: holds=%v viewOnly=%v", v.holdsControl(), v.viewOnly())
	}
	line.sent = nil
	v.send(map[string]any{"t": "down", "x": 0.5, "y": 0.5}, true)
	if len(line.sent) != 0 {
		t.Fatalf("input left the phone after control expired: %v", lastKinds(line))
	}
	// A fresh grant with a future lease drives again.
	v.take(map[string]any{"t": "control", "youHold": true, "until": nowMs() + 60_000}, nil, 0, 0)
	if !v.holdsControl() {
		t.Fatal("a fresh grant with a future lease is not held")
	}
}

// Stopping drops control and any in-progress gesture at once: no queued input
// keeps applying after the grant ends.
func TestNativeStopLeavesNoQueuedInput(t *testing.T) {
	line := &fakeCastLine{}
	v := &castView{id: "b1", open: true, line: line, hasRev: true, revision: 1, frameRev: 1, buttons: 1, fingerDown: true}
	v.take(map[string]any{"t": "control", "youHold": true, "until": nowMs() + 60_000}, nil, 0, 0)
	v.stopControl()
	if v.holdsControl() || v.buttons != 0 || v.fingerDown {
		t.Fatalf("stop left state behind: holds=%v buttons=%d finger=%v", v.holdsControl(), v.buttons, v.fingerDown)
	}
	line.sent = nil
	v.send(map[string]any{"t": "move", "x": 0.6, "y": 0.6, "buttons": 1}, true)
	if len(line.sent) != 0 {
		t.Fatalf("a queued gesture kept sending after Stop: %v", lastKinds(line))
	}
}

// The Take control entry must exist even when the Mac never pushes t:"control"
// (a cast that attached before the card was marked). It asks on attach, shows
// "Checking control…" disabled, then turns on ~2 s later; once youHold arrives a
// press sends input. Without this, a real phone had no way to take control, so the
// card stayed view-only and nothing was ever sent (owner 12-10: cast-input.log empty).
func TestACastThatNeverGetsControlStillShowsTakeControl(t *testing.T) {
	var buf bytes.Buffer
	one := image.NewRGBA(image.Rect(0, 0, 1, 1))
	one.Set(0, 0, color.RGBA{R: 1, G: 1, B: 1, A: 255})
	_ = png.Encode(&buf, one)
	img, err := ui.DecodeImage(buf.Bytes())
	if err != nil {
		t.Fatalf("decode 1x1: %v", err)
	}
	line := &fakeCastLine{}
	v := &castView{id: "b1", open: true, line: line, hasRev: true, revision: 1, frameRev: 1, frame: img, frameW: 1, frameH: 1}
	v.controlSeen, v.controlAsked = true, true // attached and asked; no t:"control" ever came
	tt := ui.NewTester(func(c *ui.Context) { v.viewWith(c, InkOf("ink", false), "page", 390, 700, nil) }, 390, 700)

	// Just asked (within 2 s): the entry is there but nothing is sent (disabled).
	v.controlRequestAt = nowMs()
	tt.Frame()
	line.sent = nil
	_ = tt.Click("Take control")
	if sentKind(line, "take-control") {
		t.Fatal("Take control sent while still checking control")
	}

	// Past 2 s with no answer: Take control turns on anyway, and asks the Mac.
	v.controlRequestAt = nowMs() - 3000
	tt.Frame()
	line.sent = nil
	if err := tt.Click("Take control"); err != nil {
		t.Fatalf("Take control is not tappable without a t:control push: %v", err)
	}
	if !sentKind(line, "take-control") {
		t.Fatalf("clicking Take control did not ask the Mac: %v", lastKinds(line))
	}

	// The Mac answers youHold=true; a press now goes to the page.
	v.take(map[string]any{"t": "control", "protected": true, "youHold": true, "until": nowMs() + 60_000}, nil, 0, 0)
	tt.Frame()
	line.sent = nil
	v.send(map[string]any{"t": "down", "x": 0.5, "y": 0.5}, true)
	if !sentKind(line, "down") {
		t.Fatalf("a press after youHold did not send input: %v", lastKinds(line))
	}
}

var _ source.CastLine = (*fakeCastLine)(nil)
