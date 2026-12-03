package shell

import (
	"errors"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/desk"
)

// handNative is a Native with a hand of its own (Windows' core/desk).
type handNative struct {
	fakeNative
	state   desk.State
	refuse  error
	display string
	frame   desk.Points
	gesture desk.Gesture
}

func (h *handNative) InputState() (desk.State, error) { return h.state, nil }

func (h *handNative) InputGesture(display string, frame desk.Points, g desk.Gesture) error {
	h.display, h.frame, h.gesture = display, frame, g
	return h.refuse
}

func TestAskInput(t *testing.T) {
	h := &handNative{state: desk.State{Desktop: "Default"}}
	b := &Bridge{Native: h}
	out, err := b.Ask("$shell:input", []any{map[string]any{"op": "state"}})
	if m, _ := out.(map[string]any); err != nil || m["locked"] != false || m["desktop"] != "Default" {
		t.Fatalf("state: %v %v", out, err)
	}
	h.state = desk.State{Locked: true, Desktop: "Winlogon"}
	if out, _ := b.Ask("$shell:input", []any{map[string]any{"op": "state"}}); out.(map[string]any)["locked"] != true {
		t.Errorf("a lock was not said: %v", out)
	}

	// A gesture as windows-input.ts sends it: the display, the frame it is in, the gesture as the vocabulary has it.
	ask := map[string]any{
		"op": "gesture", "display": "65537",
		"frame":   map[string]any{"width": 1280.0, "height": 720.0},
		"gesture": map[string]any{"method": "input.tap", "params": map[string]any{"x": 10.0, "y": 20.0}},
	}
	out, err = b.Ask("$shell:input", []any{ask})
	if m, _ := out.(map[string]any); err != nil || m["ok"] != true {
		t.Fatalf("gesture: %v %v", out, err)
	}
	if h.display != "65537" || h.frame != (desk.Points{W: 1280, H: 720}) || h.gesture.Method != "input.tap" || h.gesture.Params["x"] != 10.0 {
		t.Errorf("reached the hand as %q %+v %+v", h.display, h.frame, h.gesture)
	}
	// The hand's sentence is the viewer's.
	h.refuse = errors.New("That window runs as administrator")
	if _, err := b.Ask("$shell:input", []any{ask}); err == nil || err.Error() != "That window runs as administrator" {
		t.Errorf("a refusal came back as %v", err)
	}
	if _, err := b.Ask("$shell:input", []any{map[string]any{"op": "dance"}}); err == nil {
		t.Error("an op that is not one was answered")
	}

	// An app with no hand of its own (a Mac: the daemon's osascript drives it) says so.
	plain := &Bridge{Native: &fakeNative{}}
	if _, err := plain.Ask("$shell:input", []any{map[string]any{"op": "state"}}); err == nil {
		t.Error("an app with no hand answered for one")
	}
}
