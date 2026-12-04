package app

import "testing"

// Drive's stop line is the bar's pill: each stop by its word; a wrong word says the four.
func TestDriveStopWords(t *testing.T) {
	for word, want := range p8DriveStops {
		s := &Store{}
		if got := s.Drive("stop " + word); got != "" || s.stop != want {
			t.Fatalf("stop %s: %q, at %d", word, got, s.stop)
		}
	}
	if got := (&Store{}).Drive("stop nowhere"); got == "" {
		t.Fatal("a wrong stop said nothing")
	}
	if got := (&Store{}).Drive("item"); got == "" {
		t.Fatal("item without an id said nothing")
	}
}
