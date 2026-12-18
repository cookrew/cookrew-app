package app

import (
	"context"
	"strings"
	"testing"
	"time"
)

// TestPastedPicturesGoIntoTheDraft: on a browser's page a pasted screenshot is a File the page
// holds (PastedPictures), not a clipboard format; its bytes are saved on the agents' machine and
// the saved path goes into the draft, named by the picture's own type. The paste is taken once.
func TestPastedPicturesGoIntoTheDraft(t *testing.T) {
	s, settle := p2Store(t)
	saver := &fitSaver{limit: 1 << 20}
	s.src = p2SavingDesk{p2DeskSource: s.src.(p2DeskSource), Prompting: deskSaver{saver}}
	shot := []byte("a screenshot's bytes")
	held := true
	was := PastedPictures
	t.Cleanup(func() { PastedPictures = was })
	PastedPictures = func() func(context.Context) ([]PastedPicture, error) {
		if !held {
			return nil
		}
		held = false
		return func(context.Context) ([]PastedPicture, error) {
			return []PastedPicture{{Type: "image/jpeg", Data: shot}}, nil
		}
	}
	if !s.takePastedPictures("rr-reviewer") {
		t.Fatal("the paste's picture was not taken")
	}
	if s.takePastedPictures("rr-reviewer") {
		t.Fatal("the same paste was taken twice")
	}
	deadline := time.Now().Add(2 * time.Second * testSlow)
	for !strings.Contains(*s.promptDraft("rr-reviewer"), "/attachments/") {
		if time.Now().After(deadline) {
			t.Fatalf("not in the draft: %q", *s.promptDraft("rr-reviewer"))
		}
		time.Sleep(20 * time.Millisecond)
		settle()
	}
	if string(saver.data) != string(shot) || !strings.HasSuffix(saver.name, ".jpg") {
		t.Fatalf("saved %q (%q), want the pasted bytes as a .jpg", saver.name, saver.data)
	}
}

// TestNoPastedPicturesLeavesTheClipboard: off a browser (or a paste of words) nothing is taken here.
func TestNoPastedPicturesLeavesTheClipboard(t *testing.T) {
	s, _ := p2Store(t)
	was := PastedPictures
	t.Cleanup(func() { PastedPictures = was })
	PastedPictures = nil
	if s.takePastedPictures("rr-reviewer") {
		t.Fatal("took a paste with no hook")
	}
	PastedPictures = func() func(context.Context) ([]PastedPicture, error) { return nil }
	if s.takePastedPictures("rr-reviewer") {
		t.Fatal("took a paste with no pictures")
	}
}
