package app

import (
	"context"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/transfer"
)

// DROPS OF OTHER APPS ON A PHONE (owner 12-09, S24: words and pictures dragged in from
// another app reached nothing). The phone's drag and drop (MyGo's Android OnDragListener,
// iOS UIDropInteraction) hands the app words and copies of the files it carries, as the
// desktops hand them; the phone layout's targets take them as the console's do on a phone
// (drop-zone.ts on the box, quick-reply.tsx on a card) and as the desktop app does (words
// into a draft, any agent's face). A phone's files are only bytes to its Mac: they are saved there.

// savingSource is the prompt fixture recording what is saved on the agents' machine.
type savingSource struct {
	*promptSource
	mu    sync.Mutex
	saved map[string][]byte
}

func (s *savingSource) SaveAttachment(ctx context.Context, name string, b []byte) (string, error) {
	s.mu.Lock()
	s.saved[name] = append([]byte(nil), b...)
	s.mu.Unlock()
	return s.promptSource.SaveAttachment(ctx, name, b)
}

func (s *savingSource) savedBytes(name string) []byte {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.saved[name]
}

// phoneDropFile is a copy the phone's host made of a dropped file, as transfer data.
func phoneDropFile(t *testing.T, name string, b []byte) transfer.Data {
	t.Helper()
	p := filepath.Join(t.TempDir(), "mygo-drops", "1", name)
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(p, b, 0o644); err != nil {
		t.Fatal(err)
	}
	u := (&url.URL{Scheme: "file", Path: filepath.ToSlash(p)}).String()
	return transfer.New(transfer.NewItem(transfer.Bytes(transfer.FileList, []byte(u)), transfer.Bytes(transfer.URIList, []byte(u))))
}

func TestPhoneDropsFromOtherApps(t *testing.T) {
	was := dropsAreBytes
	dropsAreBytes = true
	t.Cleanup(func() { dropsAreBytes = was })
	var src *savingSource
	w := newPromptDropWorldSized(t, func(p *promptSource) source.Source {
		src = &savingSource{promptSource: p, saved: map[string][]byte{}}
		return src
	}, 390, 844)
	s, tt := w.s, w.tt

	// Words on an agent's face: the box opens on that agent with them in its draft, unsent.
	x, y := w.centre(t, "Checker, done")
	if !tt.DropData(x, y, transfer.TextData("look at\nthis")) {
		t.Fatal("Checker's face took no words")
	}
	tt.Frame()
	if to, _ := s.promptTo(); to != "rr-checker" || !s.pr.open {
		t.Fatalf("the box speaks to %q (open %v), want Checker", to, s.pr.open)
	}
	if d := *s.draftOf("rr-checker"); d != "look at this" {
		t.Fatalf("Checker's draft %q", d)
	}

	// A picture on the open box: its bytes saved on the Mac, its path riding in the draft.
	png := []byte("\x89PNG\r\n\x1a\nphone")
	x, y = w.centre(t, "Prompt Checker")
	if !tt.DropData(x, y, phoneDropFile(t, "IMG_0042.png", png)) {
		t.Fatal("the box took no picture")
	}
	w.pump("the picture saved and in Checker's draft", func() bool {
		tt.Frame()
		return strings.Contains(*s.draftOf("rr-checker"), "/tmp/att/IMG_0042.png")
	})
	if got := src.savedBytes("IMG_0042.png"); string(got) != string(png) {
		t.Errorf("saved on the Mac: %q, want the picture's bytes", got)
	}

	// More words on the open box go after the words already there.
	if !tt.DropData(x, y, transfer.TextData("and that")) {
		t.Fatal("the box took no words")
	}
	w.pump("the words in the box", func() bool {
		tt.Frame()
		return shownWords(*s.draftOf("rr-checker")) == "look at this and that"
	})

	// A file on an agent's card's quick reply (quick-reply.tsx): into that agent's draft.
	if err := tt.Click("Reviewer, working"); err != nil {
		t.Fatal(err)
	}
	tt.Frame()
	x, y = w.centre(t, "Quick reply to Reviewer")
	if !tt.DropData(x, y, phoneDropFile(t, "notes.txt", []byte("notes"))) {
		t.Fatal("the quick reply took no file")
	}
	w.pump("the file in Reviewer's draft", func() bool {
		tt.Frame()
		return strings.Contains(*s.draftOf("rr-reviewer"), "/tmp/att/notes.txt")
	})
	if string(src.savedBytes("notes.txt")) != "notes" {
		t.Errorf("notes.txt was not saved on the Mac: %q", src.savedBytes("notes.txt"))
	}

	// Nothing of it was sent: drops wait in drafts.
	if typed := w.src.typedNow(); strings.ContainsAny(typed, "\r\n") {
		t.Errorf("a drop was sent to an agent: %q", typed)
	}
}

func TestDropsAreBytesOnPhonesAndPages(t *testing.T) {
	for goos, want := range map[string]bool{"android": true, "ios": true, "js": true, "darwin": false, "windows": false, "linux": false} {
		if got := goosDropsAreBytes(goos); got != want {
			t.Errorf("%s: %v, want %v", goos, got, want)
		}
	}
}
