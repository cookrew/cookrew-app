package app

import (
	"strings"
	"testing"

	"github.com/egoist/mygo/ui"
)

// THE SHELF'S BUTTON GROUP (owner 12-15: new note / new browser / new secret /
// remote desktop in the Shelf): the room's makers, wired to no agent.
func TestTheShelvesButtonGroupMakesRoomArtifacts(t *testing.T) {
	s, src, pump, cancel := deepStore(t)
	defer cancel()
	s.chatForce = true
	s.shell.chatTour = "done"
	tt := ui.NewTester(s.View, 1180, 760)
	pump("the shelf", func() bool { tt.Frame(); return tt.HasText("SHELF") })
	for _, label := range []string{"New note", "New browser", "New secret"} {
		if _, ok := tt.Find(label); !ok {
			t.Fatalf("no %q in the shelf: %q", label, tt.Texts())
		}
	}
	if s.canShareScreen() {
		if _, ok := tt.Find("Remote desktop"); !ok {
			t.Fatalf("no Remote desktop in the shelf: %q", tt.Texts())
		}
	}
	added := func() int {
		src.mu.Lock()
		defer src.mu.Unlock()
		return len(src.added)
	}
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}

	// A note for the room: stored, wired to no agent.
	must(tt.Click("New note"))
	pump("the new note", func() bool { tt.Frame(); return added() == 1 && s.deep.arts.making == "" })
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
	must(tt.Click("New secret"))
	pump("the secret box", func() bool { tt.Frame(); return tt.HasText("the value goes in next, sealed") })
	must(tt.Click("The secret's name"))
	tt.Type("Stripe key")
	tt.Frame()
	if !tt.HasText("agents read it as stripe-key") {
		t.Fatalf("hint: %q", tt.Texts())
	}
	must(tt.Click("MAKE"))
	pump("the secret note", func() bool { tt.Frame(); return added() == 2 && s.deep.arts.making == "" })
	src.mu.Lock()
	secret, wired := src.added[1], len(src.wired)
	src.mu.Unlock()
	if secret["kind"] != "note" || !strings.Contains(secret["content"].(string), "stripe-key") {
		t.Fatalf("secret %+v", secret)
	}
	if wired != 0 {
		t.Fatalf("the room's secret was wired to %d agents", wired)
	}
	if s.deep.arts.secretOpen {
		t.Fatal("the secret box stayed open after MAKE")
	}
	writePNG(t, "../parity/out/shelf-tools.png", tt.Image())
}
