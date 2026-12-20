package app

import (
	"bytes"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// A working agent's ring and a waiting one's blink move by the paint alone: the page is not
// built again for them (it was, 25 times a second), and they still move.
func TestMovingFacesArePaintedNotBuilt(t *testing.T) {
	s := chatFeedStore()
	s.shell.chatTour = "done"
	builds := 0
	tt := ui.NewTester(func(c *ui.Context) { builds++; s.View(c) }, 1180, 760)
	tt.Frame()
	tt.Frame()
	if s.m15.faceDrawn.Load() {
		t.Fatal("a round face asked the face clock for a whole frame")
	}
	before := bytes.Clone(tt.Image().Pix)
	was := builds
	for i := 0; i < 10; i++ {
		tt.Advance(m15FaceEvery)
	}
	if builds != was {
		t.Fatalf("the page was built %d times for faces that only move, want 0", builds-was)
	}
	if bytes.Equal(before, tt.Image().Pix) {
		t.Fatal("the faces stood still for 400 ms: nothing was painted again")
	}
	// Reduced motion holds them: nothing asks for a paint.
	still := chatFeedStore()
	still.shell.chatTour = "done"
	quiet := ui.NewTester(still.View, 1180, 760)
	quiet.SetPreferences(ui.Preferences{ReduceMotion: true})
	quiet.Frame()
	held := bytes.Clone(quiet.Image().Pix)
	quiet.Advance(time.Second)
	if !bytes.Equal(held, quiet.Image().Pix) {
		t.Fatal("faces moved under reduced motion")
	}
}

// The pager's pips move by the paint too: an agent in full, with working and waiting pips
// beside it, builds nothing while they turn and blink.
func TestMovingPipsArePaintedNotBuilt(t *testing.T) {
	s := chatFeedStore()
	s.shell.chatTour = "done"
	s.openFull("a0")
	s.chat = &chatModel{id: "a0", open: map[string]bool{}, est: traceEstimate, loaded: true, cancel: func() {}}
	builds := 0
	tt := ui.NewTester(func(c *ui.Context) { builds++; s.View(c) }, 1180, 760)
	tt.Frame()
	tt.Frame()
	if s.m15.faceDrawn.Load() {
		t.Fatal("a pip asked the face clock for a whole frame")
	}
	before := bytes.Clone(tt.Image().Pix)
	was := builds
	for i := 0; i < 10; i++ {
		tt.Advance(m15FaceEvery)
	}
	if builds != was {
		t.Fatalf("the page was built %d times for pips that only move, want 0", builds-was)
	}
	if bytes.Equal(before, tt.Image().Pix) {
		t.Fatal("the pips stood still for 400 ms: nothing was painted again")
	}
}
