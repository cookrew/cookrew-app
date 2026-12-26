package app

import (
	"bytes"
	"image"
	"image/png"
	"testing"

	"github.com/egoist/mygo/ui"
)

func p3TinyFrame(t *testing.T) ui.ImageSource {
	t.Helper()
	var b bytes.Buffer
	if err := png.Encode(&b, image.NewRGBA(image.Rect(0, 0, 4, 4))); err != nil {
		t.Fatal(err)
	}
	f, err := ui.DecodeImage(b.Bytes())
	if err != nil {
		t.Fatal(err)
	}
	return f
}

// The cast's t:"fields" as cast-viewer.ts sends it, after JSON.
func p3FieldsMsg(rev int, focus bool, rects ...[4]float64) map[string]any {
	fields := []any{}
	for _, r := range rects {
		fields = append(fields, map[string]any{"rect": []any{r[0], r[1], r[2], r[3]}, "mode": "text"})
	}
	return map[string]any{"t": "fields", "revision": float64(rev), "focus": map[string]any{"editable": focus, "mode": "email"}, "fields": fields}
}

// A phone's keys on a cast with a live frame at revision 3.
func p3WatchedCast(t *testing.T, device *useStatus) (*castView, *p3RecLine) {
	line := &p3RecLine{}
	v := &castView{open: true, line: line, frame: p3TinyFrame(t), frameW: 800, frameH: 600, w: 800, h: 600, revision: 3, hasRev: true, frameRev: 3, device: device}
	v.kbd.on = p3KeysFor(v)
	return v, line
}

func TestP3FieldsParseLikeTheRenderer(t *testing.T) {
	f, ok := parseCastFields(map[string]any{
		"t": "fields", "revision": 7.0,
		"focus": map[string]any{"editable": true, "mode": "tel"},
		"fields": []any{
			map[string]any{"rect": []any{10.0, 20.0, 100.0, 30.0}, "mode": "search"},
			map[string]any{"rect": []any{1.0, 2.0, 0.0, 3.0}},                     // no width: dropped
			map[string]any{"rect": []any{1.0, 2.0, 3.0}},                          // not four: dropped
			map[string]any{"rect": []any{5.0, 5.0, 5.0, 5.0}, "mode": "nonsense"}, // mode falls back
		},
	})
	if !ok || f.revision != 7 || !f.focusEditable || f.focusMode != "tel" || len(f.fields) != 2 {
		t.Fatalf("parsed %+v ok=%v", f, ok)
	}
	if f.fields[0].mode != "search" || f.fields[1].mode != "text" {
		t.Fatalf("modes %+v", f.fields)
	}
	if _, ok := parseCastFields(map[string]any{"t": "fields"}); ok {
		t.Fatal("fields with no revision were taken")
	}
	// fieldAt's 6 px of slack, and nothing outside it.
	if _, ok := f.at(10-6, 20-6, p3FieldSlack); !ok {
		t.Fatal("the slack corner missed")
	}
	if _, ok := f.at(10-7, 20, p3FieldSlack); ok {
		t.Fatal("7 px out hit")
	}
}

func TestP3TapOnAFieldRaisesTheKeyboard(t *testing.T) {
	v, line := p3WatchedCast(t, nil)
	v.watchFields()
	v.watchFields()
	line.mu.Lock()
	got := line.got
	line.mu.Unlock()
	if len(got) != 1 || got[0]["t"] != "watch-fields" {
		t.Fatalf("watch asked as %v", got)
	}
	v.take(p3FieldsMsg(3, false, [4]float64{100, 100, 200, 40}), nil, 0, 0)
	v.tappedPage(50, 50, 1000) // beside it
	if v.kbd.open {
		t.Fatal("a tap beside the field opened the keyboard")
	}
	v.tappedPage(150, 120, 1100)
	if !v.kbd.open || !v.kbd.auto || v.kbd.field != p3KbdPad {
		t.Fatalf("a tap on the field left the keyboard %+v", v.kbd)
	}
	// Fields measured on another revision are not trusted.
	v2, _ := p3WatchedCast(t, nil)
	v2.take(p3FieldsMsg(2, false, [4]float64{100, 100, 200, 40}), nil, 0, 0)
	v2.tappedPage(150, 120, 1000)
	if v2.kbd.open {
		t.Fatal("stale fields opened the keyboard")
	}
	// A new line forgets the watch, and asks again.
	v.take(map[string]any{"t": "ready", "w": 800.0, "h": 600.0}, nil, 0, 0)
	if v.fields != nil || v.kbd.watching {
		t.Fatal("a new line kept the old watch")
	}
}

func TestP3FocusAfterATapRaisesAndItsBlurCloses(t *testing.T) {
	v, _ := p3WatchedCast(t, nil)
	v.tappedPage(10, 10, 1000) // no field known there yet
	if v.kbd.open {
		t.Fatal("opened with no field")
	}
	v.tookFields(castFields{revision: 3, focusEditable: true}, 1000+p3RaiseWindowMs-1)
	if !v.kbd.open || !v.kbd.auto {
		t.Fatal("a focus right after the tap did not raise the keyboard")
	}
	raised := v.kbd.raisedAt
	// A blur inside the grace keeps it (the page re-focusing as it opens).
	v.tookFields(castFields{revision: 3}, raised+p3RaiseGraceMs-1)
	if v.kbd.closeAt != 0 {
		t.Fatal("a blur inside the grace was to close it")
	}
	v.tookFields(castFields{revision: 3}, raised+p3RaiseGraceMs)
	if v.kbd.closeAt == 0 {
		t.Fatal("a blur after the grace did not schedule the close")
	}
	// Focus moving to the next field cancels it.
	v.tookFields(castFields{revision: 3, focusEditable: true}, raised+p3RaiseGraceMs+10)
	if v.settleKeys(raised+p3RaiseGraceMs+p3CloseDelayMs+20) != 0 || !v.kbd.open {
		t.Fatal("moving between fields closed the keyboard")
	}
	v.tookFields(castFields{revision: 3}, raised+2000)
	if left := v.settleKeys(raised + 2000 + 1); left <= 0 || !v.kbd.open {
		t.Fatalf("closed before the delay (left %v)", left)
	}
	v.settleKeys(raised + 2000 + p3CloseDelayMs)
	if v.kbd.open {
		t.Fatal("the auto keyboard outlived its field")
	}
	// A focus long after the last tap is the page's own doing: no keyboard.
	v.tookFields(castFields{revision: 3, focusEditable: true}, raised+2000+p3RaiseWindowMs+10)
	if v.kbd.open {
		t.Fatal("a focus with no tap raised the keyboard")
	}
}

func TestP3KeyboardOpenedByHandStaysOpen(t *testing.T) {
	v, _ := p3WatchedCast(t, nil)
	v.kbd.open, v.kbd.field = true, p3KbdPad // ⌨
	v.tookFields(castFields{revision: 3}, 50_000)
	v.settleKeys(60_000)
	if !v.kbd.open {
		t.Fatal("a blur closed the keyboard the person opened")
	}
}

// T4: the phone app had no keys at all for a Mac's screen.
func TestP3AComputerScreenTakesThePhonesKeys(t *testing.T) {
	computer := &useStatus{State: "live", Use: "computer", Input: false}
	v, _ := p3WatchedCast(t, computer)
	if !p3KeysFor(v) {
		t.Fatal("a computer screen has no ⌨")
	}
	if p3CanType(v) {
		t.Fatal("keys go to a screen that takes no input (control not taken)")
	}
	computer.Input = true
	if !p3CanType(v) {
		t.Fatal("a screen under control cannot be typed into")
	}
	camera, _ := p3WatchedCast(t, &useStatus{State: "live", Use: "hardware"})
	if p3KeysFor(camera) {
		t.Fatal("a camera offers a keyboard")
	}
	phone, _ := p3WatchedCast(t, &useStatus{State: "live", Use: "phone", Input: true})
	if !p3KeysFor(phone) {
		t.Fatal("a phone card that takes input has no ⌨")
	}
}
