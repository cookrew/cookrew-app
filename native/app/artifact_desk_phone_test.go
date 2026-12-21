package app

import (
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

type phoneDeskTestSource struct {
	source.Source
	source.ArtifactDesk
}

func TestPhoneArtifactFeedbackKeepsComposerFocusedWhenPageResizes(t *testing.T) {
	card := Card{ID: "copy", Artifact: &CardArtifact{ID: "a_copy", Version: 2}}
	s := &Store{src: phoneDeskTestSource{}, update: func(f func()) { f() }}
	s.artDesk.init()
	s.artDesk.loadedAt[card.ID] = time.Now()
	s.artDesk.detail[card.ID] = &deskDetail{ArtifactID: "a_copy", Head: 2, Agent: "Writer", Threads: []deskThread{{
		Version: 2, Status: "open", Anchor: deskAnchor{Kind: "artifact"}, Posts: []deskPost{{Body: "Please shorten this."}},
	}}}

	tt := ui.NewTester(func(c *ui.Context) {
		w, h := c.Size()
		k := InkOf("", false)
		ui.Box(c).Size(w, h).Children(func() {
			top := s.artifactBar(c, k, card, w, 0)
			s.artifactFeedbackRoom(c, k, card, w, h, top)
		})
	}, 390, 700)
	if err := tt.Click("Feedback · 1"); err != nil {
		t.Fatal(err)
	}
	if _, ok := tt.Access("Please shorten this."); !ok {
		t.Fatalf("missing thread: %v", tt.Texts())
	}
	if err := tt.Click("Write a comment"); err != nil {
		t.Fatal(err)
	}
	tt.Type("First sentence.")
	tt.SetSize(390, 310) // a keyboard came up and the page lost room
	if !tt.Focused("Write a comment") {
		t.Fatal("the composer lost focus when the page shrank")
	}
	if button, ok := tt.Access("Send"); !ok || button.Bounds.Y+button.Bounds.H > 310 {
		t.Fatalf("Send is outside the resized viewport: %+v", button.Bounds)
	}
	tt.Type(" Second sentence.")
	tt.SetSize(390, 700)
	if !tt.Focused("Write a comment") || *s.artDesk.draft[card.ID] != "First sentence. Second sentence." {
		t.Fatalf("resizing lost focus or text: %q", *s.artDesk.draft[card.ID])
	}
	if err := tt.Click("Close feedback"); err != nil {
		t.Fatal(err)
	}
	if _, ok := tt.Access("Write a comment"); ok {
		t.Fatal("the composer stayed mounted after the sheet closed")
	}
}
