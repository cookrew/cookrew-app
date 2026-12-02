//go:build !js

package main

import "testing"

type p1FakeNote struct{ closed int }

func (f *p1FakeNote) Close() { f.closed++ }

// Main's notifier closes what it showed as the window comes back (notify-close):
// each shown notification is closed once; a clicked or refused one is not.
func TestP1ShownNotesClose(t *testing.T) {
	var m p1ShownNotes
	a, b, c := &p1FakeNote{}, &p1FakeNote{}, &p1FakeNote{}
	m.keep("a", a)
	m.keep("b", b)
	m.keep("c", c)
	m.forget("b") // clicked
	m.close("a")
	m.close("a")
	m.close("b")
	m.close("nobody")
	if a.closed != 1 || b.closed != 0 || c.closed != 0 {
		t.Fatalf("closed a %d b %d c %d", a.closed, b.closed, c.closed)
	}
	m.close("c")
	if c.closed != 1 || len(m) != 0 {
		t.Fatalf("c %d, left %d", c.closed, len(m))
	}
}
