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

	// BENCH's + lists the harnesses; a row makes an agent on it.
	must(tt.Click("New agent"))
	pump("the harness rows", func() bool { tt.Frame(); _, ok := tt.Find("New Claude Code agent"); return ok })
	writePNG(t, "../parity/out/bench-new.png", tt.Image())
	must(tt.Click("New Claude Code agent"))
	pump("the new agent", func() bool {
		tt.Frame()
		src.mu.Lock()
		defer src.mu.Unlock()
		return len(src.made) == 1 && !s.pr.busy
	})
	src.mu.Lock()
	made := src.made[0]
	src.mu.Unlock()
	if made["preset"] != "Claude Code" || made["name"] != "Agent" {
		t.Fatalf("made %+v", made)
	}
	if _, ok := made["prompt"]; ok {
		t.Fatalf("a bare agent was made with a prompt: %+v", made)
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

// WHAT A + MAKES OPENS (owner 12-16: 「点击创建后打开对应视图」): the new agent in full once
// the fleet carries it, the new artifact in its own view once the workspace does.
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

	must(tt.Click("New agent"))
	pump("the harness rows", func() bool { tt.Frame(); _, ok := tt.Find("New Claude Code agent"); return ok })
	must(tt.Click("New Claude Code agent"))
	pump("the agent waited on", func() bool { tt.Frame(); return s.deep.arts.openingAgent != "" })
	id := s.deep.arts.openingAgent
	if s.full != "" {
		t.Fatalf("opened %q before the fleet had it", s.full)
	}
	ws := s.openWorkspace()
	ws.Agents = append(ws.Agents, FleetAgent{ID: id, Name: "Agent", Harness: "Claude Code", Phase: "idle"})
	pump("the new agent in full", func() bool { tt.Frame(); return s.full == id })
	writePNG(t, "../parity/out/bench-new-opened.png", tt.Image())
	s.openFull("")
	tt.Frame()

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
	ws = s.openWorkspace()
	ws.Loose = append(ws.Loose, FleetAttachment{ID: noteID, Kind: "note", Title: "New note"})
	pump("the new note in its view", func() bool { tt.Frame(); return s.item == noteID })
	writePNG(t, "../parity/out/shelf-new-opened.png", tt.Image())
}
