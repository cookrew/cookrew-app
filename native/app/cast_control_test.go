package app

import (
	"testing"

	"github.com/cookrew/cookrew-app/native/core/source"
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

var _ source.CastLine = (*fakeCastLine)(nil)
