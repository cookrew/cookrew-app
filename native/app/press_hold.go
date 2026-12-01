package app

import "github.com/egoist/mygo/ui"

// pressHold keeps a shape that cannot be steadied (steady.go) as it was while
// a press is down and through the pass that reads its release: the page's fade
// box (m15Page) must not come or go under a press, and it cannot always be
// there, as the page's cards stand over the dock (ZIndex orders siblings
// alone, and a box would make them its own).
type pressHold struct {
	down    bool            // a press is down (the root's ObserveInput)
	reading bool            // released: the next pass reads its click
	kept    map[string]bool // what each held shape was when the press came
}

// pressWatch is the root's observer: every press in the window comes by it.
func (s *Store) pressWatch(ev ui.InputEvent) {
	h := &s.hold
	switch ev.Kind {
	case ui.InputPointerDown:
		h.down = true
	case ui.InputPointerUp:
		h.down, h.reading = false, true
	}
}

// pressPassDone ends a pass: a release's click has been read in it.
func (s *Store) pressPassDone() {
	if !s.hold.down {
		s.hold.reading = false
	}
}

// held is now, or what key was while a press holds the shape.
func (s *Store) held(key string, now bool) bool {
	h := &s.hold
	if h.kept == nil {
		h.kept = map[string]bool{}
	}
	if was, ok := h.kept[key]; ok && (h.down || h.reading) {
		return was
	}
	h.kept[key] = now
	return now
}
