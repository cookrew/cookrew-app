package app

import (
	"slices"
	"strings"
	"testing"

	"github.com/egoist/mygo/transfer"
)

// A drop is read as the prompt takes it: a Finder drag's files (it offers their names as text
// too), else pictures handed over as bytes, else its words on one line, else its links.
func TestDroppedOfReadsFilesPicturesWordsLinks(t *testing.T) {
	finder := transfer.New(transfer.NewItem(
		transfer.Bytes(transfer.FileList, []byte("file:///Users/me/clip.mov")),
		transfer.Bytes(transfer.Text, []byte("clip.mov")),
	))
	if d := droppedOf(finder); !slices.Equal(d.files, []string{"/Users/me/clip.mov"}) || d.words != "" {
		t.Errorf("a Finder drag: %+v", d)
	}
	png := transfer.New(transfer.NewItem(transfer.Bytes(transfer.PNG, []byte("\x89PNG")), transfer.Bytes(transfer.Text, []byte("shot"))))
	if d := droppedOf(png); len(d.pictures) != 1 || d.words != "" {
		t.Errorf("a picture's bytes: %+v", d)
	}
	if d := droppedOf(transfer.TextData("  fix the\r\n\n  login page  \n")); d.words != "fix the login page" {
		t.Errorf("words on one line: %q", d.words)
	}
	link := transfer.New(transfer.NewItem(transfer.Bytes(transfer.URIList, []byte("https://cookrew.dev/a\r\nhttps://cookrew.dev/b"))))
	if d := droppedOf(link); d.words != "https://cookrew.dev/a https://cookrew.dev/b" || len(d.files) != 0 {
		t.Errorf("links: %+v", d)
	}
	if d := droppedOf(transfer.TextData(" \n ")); !d.empty() {
		t.Errorf("blank words take nothing: %+v", d)
	}
}

// Dropped words go at the end of the draft's words, a space apart; the pictures still ride after.
func TestWithDroppedWords(t *testing.T) {
	for _, tc := range []struct{ draft, words, want string }{
		{"", "hello", "hello"},
		{"ask", "about this", "ask about this"},
		{"ask ", "this", "ask this"},
		{"look", "", "look"},
	} {
		if got := withDroppedWords(tc.draft, tc.words); got != tc.want {
			t.Errorf("withDroppedWords(%q, %q) = %q, want %q", tc.draft, tc.words, got, tc.want)
		}
	}
	withPic := withAttached("see", []string{"/tmp/a.png"})
	got := withDroppedWords(withPic, "here")
	if shownWords(got) != "see here" || !strings.HasSuffix(got, "/tmp/a.png") {
		t.Errorf("the picture rides after the words: %q", got)
	}
}

// Words dropped on an agent's face open the box on that agent with them in its draft: written,
// never sent. A second drop goes after the first.
func TestWordsDroppedOnAnAgentsFaceWaitInItsDraft(t *testing.T) {
	w := newPromptDropWorld(t)
	s, tt := w.s, w.tt
	if s.pr.open {
		t.Fatal("the box was open before anything was dropped")
	}
	s.giveToAgent("rr-checker", "Checker", droppedOf(transfer.TextData("check the\nrelease notes")))
	tt.Frame()
	if to, _ := s.promptTo(); to != "rr-checker" || !s.pr.open {
		t.Fatalf("the box speaks to %q (open %v), want Checker", to, s.pr.open)
	}
	if d := *s.draftOf("rr-checker"); d != "check the release notes" {
		t.Fatalf("Checker's draft %q", d)
	}
	if s.pr.shown != "check the release notes" {
		t.Errorf("the box shows %q", s.pr.shown)
	}
	// The box shows Checker's draft now: its input takes the next words as an edit, the caret after them.
	s.giveToAgent("rr-checker", "Checker", dropped{words: "first"})
	tt.Frame()
	tt.Frame()
	if d := *s.draftOf("rr-checker"); d != "check the release notes first" {
		t.Errorf("a second drop: %q", d)
	}
	// The draft rides on the agent's own line as it is typed (live_line.go); no Enter goes with it.
	if typed := w.src.typedNow(); strings.ContainsAny(typed, "\r\n") {
		t.Errorf("a drop was sent to the agent: %q", typed)
	}
}

// A face of another workspace's agent brings its crew up first, so the box can speak to it.
func TestDropOnAnotherWorkspacesAgentOpensItsCrew(t *testing.T) {
	w := newPromptDropWorld(t)
	s, tt := w.s, w.tt
	s.giveToAgent("ds-editor", "Editor", dropped{words: "tighten the intro"})
	tt.Frame()
	if s.open != "demo-ws-1796031256500-1" {
		t.Fatalf("the crew in front is %q, want Docs Site", s.open)
	}
	if d := *s.draftOf("ds-editor"); d != "tighten the intro" {
		t.Errorf("Editor's draft %q", d)
	}
	w.pump("Docs Site in front, the box on Editor", func() bool {
		tt.Frame()
		to, _ := s.promptTo()
		return to == "ds-editor"
	})
}

// A picture handed over as bytes is saved and rides in the draft, as a pasted one does.
func TestPictureDroppedOnAnAgentsFaceIsSaved(t *testing.T) {
	w := newPromptDropWorld(t)
	s, tt := w.s, w.tt
	s.giveToAgent("rr-reviewer", "Reviewer", dropped{pictures: [][]byte{[]byte("\x89PNG")}})
	draft := s.draftOf("rr-reviewer")
	w.pump("the saved picture in the draft", func() bool {
		tt.Frame()
		return strings.Contains(*draft, "/tmp/att/pasted-image-")
	})
	if shownWords(*draft) != "" {
		t.Errorf("the picture is in the words: %q", *draft)
	}
}
