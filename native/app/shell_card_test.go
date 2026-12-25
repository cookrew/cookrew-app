package app

import (
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// addShell puts a plain shell on the crew and the canvas, as the machine's push does.
func addShell(s *Store, id, name string) *FleetAgent {
	s.Workspace.Nodes = append(s.Workspace.Nodes, Card{ID: id, Kind: "terminal", Name: name, Preset: "Shell", Cwd: "/Users/someone/work/site"})
	ws := s.openWorkspace()
	ws.Agents = append(ws.Agents, FleetAgent{ID: id, Name: name, Harness: "shell", Phase: "idle"})
	return &ws.Agents[len(ws.Agents)-1]
}

// SHELF's + makes a shell in the folder of the agent in full, and opens it once the crew has it.
func TestShelfMakesAShellAndOpensIt(t *testing.T) {
	s, src, pump, cancel := deepStore(t)
	defer cancel()
	s.shell.chatTour = "done"
	tt := ui.NewTester(s.View, 1180, 760)
	pump("the heads", func() bool { tt.Frame(); return tt.HasText("SHELF") })
	if err := tt.Click("New artifact"); err != nil {
		t.Fatal(err)
	}
	pump("the kind rows", func() bool { tt.Frame(); _, ok := tt.Find("New shell"); return ok })
	if err := tt.Click("New shell"); err != nil {
		t.Fatal(err)
	}
	pump("the shell made", func() bool {
		tt.Frame()
		src.mu.Lock()
		defer src.mu.Unlock()
		return len(src.made) == 1 && s.deep.arts.openingAgent != ""
	})
	src.mu.Lock()
	made := src.made[0]
	src.mu.Unlock()
	if made["preset"] != "Shell" || made["name"] != "Shell" || made["prompt"] != nil {
		t.Fatalf("made %+v", made)
	}
	addShell(s, s.deep.arts.openingAgent, "Shell")
	id := s.deep.arts.openingAgent
	pump("the shell in full", func() bool { tt.Frame(); return s.full == id })

	// A second one takes the next name, in the folder of the one in full.
	s.NewShell()
	pump("the second", func() bool { src.mu.Lock(); defer src.mu.Unlock(); return len(src.made) == 2 })
	src.mu.Lock()
	made = src.made[1]
	src.mu.Unlock()
	if made["name"] != "Shell 2" || made["cwd"] != "/Users/someone/work/site" {
		t.Fatalf("made %+v", made)
	}
}

// A shell stands on the Shelf, not on the Bench; its view on a desk is the terminal alone.
func TestShellOnTheShelfAndAloneInFull(t *testing.T) {
	s, tt, settle := chatFullWorld(t, 1280)
	before := len(s.benchOf(s.chatStations(s.openWorkspace())))
	a := addShell(s, "sh-1", "Build box")
	settle()
	if got := len(s.benchOf(s.chatStations(s.openWorkspace()))); got != before {
		t.Fatalf("the bench went from %d to %d with a shell", before, got)
	}
	if !tt.HasText("· 1 SHELL") {
		t.Fatalf("the Shelf's caption does not count it: %q", tt.Texts())
	}
	if err := tt.Click("Open shell: Build box"); err != nil {
		t.Fatal(err)
	}
	settle()
	if s.full != "sh-1" {
		t.Fatalf("in full: %q", s.full)
	}
	if !tt.HasText("~/work/site") {
		t.Fatalf("its folder is not said: %q", tt.Texts())
	}
	if _, ok := tt.Find("Send"); ok {
		t.Fatal("a prompt box stands under a shell on a desk")
	}
	s.fullMax = true
	settle()
	if _, ok := tt.Find("Send"); ok {
		t.Fatal("a prompt box stands under a shell over the whole stage")
	}
	s.fullMax = false

	// It took the keyboard as it opened, and ⌘K is the shell's own ⌃L.
	if s.term != nil && s.term.Err == nil {
		src := s.src.(*accountSource)
		typed := func() string {
			settle()
			src.mu.Lock()
			defer src.mu.Unlock()
			return strings.Join(src.typed, "|")
		}
		tt.Type("ls")
		if got := typed(); !strings.Contains(got, "sh-1:") || !strings.HasSuffix(strings.ReplaceAll(got, "|sh-1:", ""), "ls") {
			t.Fatalf("typed into the shell: %q", got)
		}
		if runtime.GOOS == "darwin" {
			tt.Key(ui.Cmd, ui.KeyK)
			if got := typed(); !strings.HasSuffix(got, "\x0c") {
				t.Fatalf("⌘K sent %q", got)
			}
		}
	}

	// Left with exit, it says so; a shell not started yet has not ended.
	if (&liveTerm{}).shellEnded("offline") {
		t.Fatal("a shell not started yet reads as ended")
	}
	settle()
	a = agentIn(s.openWorkspace(), "sh-1")
	if s.term != nil && s.term.Err == nil {
		a.Phase = "offline"
		settle()
		if _, ok := tt.Find("This shell ended"); !ok {
			t.Fatalf("nothing says the shell ended: %q", tt.Texts())
		}
		a.Phase = "idle"
		settle()
		if _, ok := tt.Find("This shell ended"); ok {
			t.Fatal("started again, it still reads as ended")
		}
	}

	// An agent opened next has its box.
	ag, _ := chatTwoAgents(t, s)
	s.openFull(ag.ID)
	settle()
	if _, ok := tt.Find("Send"); !ok {
		t.Fatal("no prompt box for an agent opened after a shell")
	}
}

// On a phone a shell keeps the box, with the keys a phone's keyboard lacks, and takes the phone's width.
func TestShellOnAPhone(t *testing.T) {
	s, tt, settle := chatFullWorld(t, 390)
	addShell(s, "sh-1", "Build box")
	s.openFull("sh-1")
	s.pr.toolsSaved, s.pr.toolsSet = true, true // the ^ was opened
	settle()
	if got := promptPlaceholder(&placeholderAgent{Name: "Build box", Status: "offline", Shell: true}, "", "", "", false, false); got != "Command for Build box…" {
		t.Fatalf("the box's hint: %q", got)
	}
	src := s.src.(*accountSource)
	for label, seq := range map[string]string{"Tab, complete": "\t", "Control C, interrupt": "\x03"} {
		if r, ok := tt.Find(label); !ok || r.X < 0 || r.X+r.W > 390 {
			t.Fatalf("%s is not on the screen: %+v", label, r)
		}
		if err := tt.Click(label); err != nil {
			t.Fatal(err)
		}
		settle()
		src.mu.Lock()
		got := src.typed[len(src.typed)-1]
		src.mu.Unlock()
		if got != "sh-1:"+seq {
			t.Fatalf("%s sent %q", label, got)
		}
	}
	if s.term == nil || s.term.Err != nil {
		t.Skip("no terminal here")
	}
	time.Sleep(500 * time.Millisecond) // the claim waits for the pane to settle
	settle()
	src.mu.Lock()
	defer src.mu.Unlock()
	if len(src.resized) == 0 || src.resized[len(src.resized)-1][0] >= 100 {
		t.Fatalf("the pane was not sized to the phone: %v", src.resized)
	}
	writePNG(t, "../parity/out/shell-phone.png", tt.Image())
}

// A room's member makes agents only.
func TestNoShellForAMember(t *testing.T) {
	s, _, _, cancel := deepStore(t)
	defer cancel()
	if !s.canMakeShell() {
		t.Fatal("the owner cannot make a shell")
	}
	s.member = &roomMember{}
	if s.canMakeShell() {
		t.Fatal("a member is offered a shell")
	}
}
