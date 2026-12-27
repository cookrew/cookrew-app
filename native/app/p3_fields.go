package app

import "math"

// THE PAGE'S TEXT FIELDS, ON A PHONE (MobileBrowserFrame.tsx · the field
// watch; T4 "点了输入框不落焦"). p3_keyboard.go brought ⌨ over but not this,
// so a tap on a field of the page, or of the Mac's own screen, never raised
// the keyboard: the phone app could only type after ⌨.
//
// A touch viewer asks the cast for the page's fields (t:"watch-fields"); the
// cast answers t:"fields" with where they are in frame pixels and whether the
// focus is in one (page-fields.ts for a browser card, the Mac's focused
// element for a screen card · pixel-instance.ts). Then:
//
//   - a tap on a known field opens the keyboard at once, inside the touch;
//   - a field that takes the focus within p3RaiseWindowMs of a tap opens it
//     (a page that focuses its own box, a Mac field the tap landed on that
//     was not known before the tap);
//   - a keyboard opened that way closes when the focus leaves every field,
//     after p3RaiseGraceMs, and p3CloseDelayMs later (a move between two
//     fields is a blur and a focus).
//
// ⌨ stays: a keyboard opened by hand is the person's, and only they close it.

const (
	p3TapSlop       = 12   // MobileBrowserFrame.tsx · TAP_SLOP_PX (view units)
	p3TapMs         = 650  // · TAP_MS
	p3RaiseWindowMs = 2500 // · FOCUS_RAISE_WINDOW_MS
	p3RaiseGraceMs  = 700  // · RAISE_GRACE_MS
	p3CloseDelayMs  = 250  // · the blur's setTimeout
	p3FieldSlack    = 6    // browser-stream.ts · fieldAt's slack (page px)
	p3MaxFields     = 64
)

// castField is one field: x, y, w, h in frame pixels, and its keyboard.
type castField struct {
	rect [4]float64
	mode string
}

// castFields is browser-stream.ts · StreamFields, for the frame revision it was measured on.
type castFields struct {
	revision      int
	focusEditable bool
	focusMode     string
	fields        []castField
}

var p3FieldModes = map[string]bool{"text": true, "numeric": true, "decimal": true, "tel": true, "email": true, "url": true, "search": true, "password": true}

func p3FieldMode(raw any) string {
	if s, ok := raw.(string); ok && p3FieldModes[s] {
		return s
	}
	return "text"
}

func p3FrameRect(raw any) ([4]float64, bool) {
	list, ok := raw.([]any)
	if !ok || len(list) != 4 {
		return [4]float64{}, false
	}
	var r [4]float64
	for i, n := range list {
		f, ok := n.(float64)
		if !ok || math.IsNaN(f) || math.IsInf(f, 0) {
			return [4]float64{}, false
		}
		r[i] = f
	}
	return r, r[2] > 0 && r[3] > 0
}

// parseCastFields is browser-stream.ts · parseFields with its revision; false without one.
func parseCastFields(m map[string]any) (castFields, bool) {
	rev, ok := num(m, "revision")
	if !ok {
		return castFields{}, false
	}
	out := castFields{revision: int(rev), focusMode: "text"}
	if focus, ok := m["focus"].(map[string]any); ok && focus["editable"] == true {
		out.focusEditable, out.focusMode = true, p3FieldMode(focus["mode"])
	}
	if list, ok := m["fields"].([]any); ok {
		for i, entry := range list {
			if i == p3MaxFields {
				break
			}
			field, ok := entry.(map[string]any)
			if !ok {
				continue
			}
			if r, ok := p3FrameRect(field["rect"]); ok {
				out.fields = append(out.fields, castField{rect: r, mode: p3FieldMode(field["mode"])})
			}
		}
	}
	return out, true
}

// onFrame is the fields as they are on a frame `by` times as large.
func (f castFields) onFrame(by float64) castFields {
	fields := make([]castField, len(f.fields))
	for i, field := range f.fields {
		for j := range field.rect {
			field.rect[j] *= by
		}
		fields[i] = field
	}
	f.fields = fields
	return f
}

// at is browser-stream.ts · fieldAt: the field under a frame point, a finger's slack around it (frame px).
func (f castFields) at(x, y, slack float64) (castField, bool) {
	for _, field := range f.fields {
		r := field.rect
		if x >= r[0]-slack && x <= r[0]+r[2]+slack && y >= r[1]-slack && y <= r[1]+r[3]+slack {
			return field, true
		}
	}
	return castField{}, false
}

// isTap is a finger that came up where it landed, soon enough to be a tap (view units, ms).
func isTap(startX, startY, x, y float32, downAt, now float64) bool {
	return math.Hypot(float64(x-startX), float64(y-startY)) <= p3TapSlop && now-downAt <= p3TapMs
}

// raiseKeys opens the keyboard for the page's field, as the page asked (auto).
func (v *castView) raiseKeys(now float64) {
	if v.kbd.open {
		v.kbd.closeAt = 0
		return
	}
	v.kbd.open, v.kbd.auto, v.kbd.raisedAt, v.kbd.closeAt = true, true, now, 0
	v.kbd.field = p3KbdPad
}

// tappedPage is a tap on the page at a frame point: a known field opens the keyboard now.
func (v *castView) tappedPage(x, y, now float64) {
	v.kbd.tapAt = now
	if !v.kbd.on || v.fields == nil || v.fields.revision != v.frameRev {
		return
	}
	slack := float64(p3FieldSlack)
	if v.w > 0 {
		slack *= max(1, float64(v.frameW)/float64(v.w)) // the same finger on a sharper frame
	}
	if _, ok := v.fields.at(x, y, slack); ok {
		v.raiseKeys(now)
	}
}

// tookFields is the cast's t:"fields": a focus right after a tap raises the
// keyboard; a focus gone from every field lets an auto keyboard go.
func (v *castView) tookFields(f castFields, now float64) {
	v.fields = &f
	if !v.kbd.on {
		return
	}
	if f.focusEditable {
		v.kbd.closeAt = 0
		if !v.kbd.open && now-v.kbd.tapAt < p3RaiseWindowMs {
			v.raiseKeys(now)
		}
		return
	}
	if v.kbd.open && v.kbd.auto && now-v.kbd.raisedAt >= p3RaiseGraceMs && v.kbd.closeAt == 0 {
		v.kbd.closeAt = now + p3CloseDelayMs
	}
}

// settleKeys closes an auto keyboard whose field let go p3CloseDelayMs ago;
// the time left until then, 0 when nothing waits.
func (v *castView) settleKeys(now float64) float64 {
	if v.kbd.closeAt == 0 {
		return 0
	}
	if !v.kbd.open || !v.kbd.auto {
		v.kbd.closeAt = 0
		return 0
	}
	if left := v.kbd.closeAt - now; left > 0 {
		return left
	}
	v.kbd.open, v.kbd.auto, v.kbd.closeAt = false, false, 0
	return 0
}

// watchFields asks the cast for the page's fields, once per line, while the phone's keys are on.
func (v *castView) watchFields() {
	if v.kbd.on && !v.kbd.watching && v.open {
		v.kbd.watching = true
		v.line.Send(map[string]any{"t": "watch-fields"})
	}
}
