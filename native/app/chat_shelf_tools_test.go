package app

import (
	"strings"
	"testing"

	"github.com/egoist/mygo/ui"
)

// A + AT THE RIGHT OF BOTH HEADS (owner 12-15): BENCH's makes an agent on a harness,
// SHELF's an artifact of a kind.
func TestTheHeadsAddByHarnessAndByKind(t *testing.T) {
	s, src, pump, cancel := deepStore(t)
	defer cancel()
	s.shell.chatTour = "done"
	tt := ui.NewTester(s.View, 1180, 760)
	pump("the heads", func() bool { tt.Frame(); return tt.HasText("SHELF") })
	for _, label := range []string{"New agent", "New artifact"} {
		if _, ok := tt.Find(label); !ok {
			t.Fatalf("no %q on the heads: %q", label, tt.Texts())
		}
	}
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}

	// BENCH's + lists the harnesses; a row picks one for the box, as "@" does (owner 12-18 L302:
	// one way to a new agent), and the words sent make the agent on it.
	must(tt.Click("New agent"))
	pump("the harness rows", func() bool { tt.Frame(); _, ok := tt.Find("New Claude Code agent"); return ok })
	writePNG(t, "../parity/out/bench-new.png", tt.Image())
	must(tt.Click("New Claude Code agent"))
	tt.Frame()
	src.mu.Lock()
	early := len(src.made)
	src.mu.Unlock()
	if early != 0 || !s.pr.newPick || s.promptHarness() != "Claude Code" {
		t.Fatalf("the + row made %d agents, newPick %v harness %q", early, s.pr.newPick, s.promptHarness())
	}
	*s.promptDraft("") = "look at the sign-in page"
	s.promptSubmit("", s.promptRows())
	pump("the new agent", func() bool {
		tt.Frame()
		src.mu.Lock()
		defer src.mu.Unlock()
		return len(src.made) == 1 && !s.pr.busy
	})
	src.mu.Lock()
	made := src.made[0]
	src.mu.Unlock()
	if made["preset"] != "Claude Code" || made["prompt"] != "look at the sign-in page" {
		t.Fatalf("made %+v", made)
	}

	// SHELF's + lists the kinds; a row makes the room's artifact.
	must(tt.Click("New artifact"))
	pump("the kind rows", func() bool { tt.Frame(); _, ok := tt.Find("New note"); return ok })
	writePNG(t, "../parity/out/shelf-new.png", tt.Image())
	must(tt.Click("New note"))
	pump("the new note", func() bool {
		tt.Frame()
		src.mu.Lock()
		defer src.mu.Unlock()
		return len(src.added) == 1 && s.deep.arts.making == ""
	})
	src.mu.Lock()
	note, wired := src.added[0], len(src.wired)
	src.mu.Unlock()
	if note["kind"] != "note" || note["name"] != "New note" {
		t.Fatalf("made %+v", note)
	}
	if wired != 0 {
		t.Fatalf("the room's note was wired to %d agents", wired)
	}

	// A secret: its name in the box, MAKE leaves a note holding the slot.
	must(tt.Click("New artifact"))
	pump("the kind rows again", func() bool { tt.Frame(); _, ok := tt.Find("New secret"); return ok })
	must(tt.Click("New secret"))
	pump("the secret box", func() bool { tt.Frame(); return tt.HasText("the value goes in next, sealed") })
	must(tt.Click("The secret's name"))
	tt.Type("Stripe key")
	tt.Frame()
	if !tt.HasText("agents read it as stripe-key") {
		t.Fatalf("hint: %q", tt.Texts())
	}
	must(tt.Click("MAKE"))
	pump("the secret note", func() bool { tt.Frame(); return len(src.added) == 2 && s.deep.arts.making == "" })
	src.mu.Lock()
	secret := src.added[1]
	src.mu.Unlock()
	if secret["kind"] != "note" || !strings.Contains(secret["content"].(string), "stripe-key") {
		t.Fatalf("secret %+v", secret)
	}
	writePNG(t, "../parity/out/shelf-tools.png", tt.Image())
}

// WHAT A + MAKES OPENS (owner 12-16: 「点击创建后打开对应视图」): the new artifact in its own view
// once the workspace does. (BENCH's + no longer makes an agent: it picks the box's harness, L302.)
func TestAPlusOpensWhatItMade(t *testing.T) {
	s, src, pump, cancel := deepStore(t)
	defer cancel()
	s.shell.chatTour = "done"
	tt := ui.NewTester(s.View, 1180, 760)
	pump("the heads", func() bool { tt.Frame(); return tt.HasText("SHELF") })
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}

	must(tt.Click("New artifact"))
	pump("the kind rows", func() bool { tt.Frame(); _, ok := tt.Find("New note"); return ok })
	must(tt.Click("New note"))
	pump("the note waited on", func() bool { tt.Frame(); return s.deep.arts.opening != "" })
	src.mu.Lock()
	noteID, _ := src.added[0]["id"].(string)
	src.mu.Unlock()
	if s.deep.arts.opening != noteID {
		t.Fatalf("waiting on %q, made %q", s.deep.arts.opening, noteID)
	}
	ws := s.openWorkspace()
	ws.Loose = append(ws.Loose, FleetAttachment{ID: noteID, Kind: "note", Title: "New note"})
	pump("the new note in its view", func() bool { tt.Frame(); return s.item == noteID })
	writePNG(t, "../parity/out/shelf-new-opened.png", tt.Image())
}
