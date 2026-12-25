package app

import (
	"encoding/json"
	"image/png"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

const askedMenu = `{"kind":"menu","question":"Where should the table live?","sub":"Table","options":[
	{"key":"1","label":"On the server","detail":"The smaller change."},
	{"key":"2","label":"On the host's computer","detail":null},
	{"key":"3","label":"Type something else","detail":null,"role":"type"}],"cursor":0,"escIndex":null}`

// Owner 12-25: an agent asked a question while its terminal was open nowhere, and the chat look
// said only "needs you": the pane read brought the menu, and folding it onto the turn already
// known dropped it. It showed once the live look opened the terminal.
func TestQuestionShowsInChatWithNoTerminal(t *testing.T) {
	for name, w := range map[string]int{"desk": 1280, "phone": 390} {
		t.Run(name, func(t *testing.T) {
			onEverySource(t, w, func(t *testing.T, sw *sourceWorld) {
				a, _ := chatTwoAgents(t, sw.s)
				read := func(phase, menu string) {
					sw.s.putActivity(Activity{TerminalID: a.ID, Agent: true, Mirrorless: true, PaneRead: true, Phase: phase, WaitChoice: json.RawMessage(menu)})
					sw.settle()
				}
				sw.s.putActivity(Activity{TerminalID: a.ID, Agent: true, Phase: "thinking", Prompt: ptr("Make the table")})
				sw.s.openFull(a.ID)
				sw.settle()
				read("waiting", askedMenu)
				if look := sw.s.lookOf(&a); look != LookChat {
					t.Fatalf("the look is %q, want chat", look)
				}
				for _, words := range []string{"Where should the table live?", "On the server", "On the host's computer"} {
					if !sw.tt.HasText(words) {
						t.Fatalf("the chat does not show %q: %q", words, sw.tt.Texts())
					}
				}
				if act := sw.s.Activity[a.ID]; act.Prompt == nil || *act.Prompt != "Make the table" {
					t.Error("the pane read took the turn's prompt")
				}
				// The next wait, its menu not read yet, does not show the last one's.
				read("thinking", "null")
				read("waiting", "null")
				if waitChoiceOf(sw.s.Activity[a.ID]) != nil {
					t.Error("an answered question came back with the next wait")
				}
			})
		})
	}
}

// The chat page itself says what a waiting agent asks and takes the answer: its block said only
// "needs you" (owner 12-25, seen on 0.8.314).
func TestQuestionShowsOnTheChatPage(t *testing.T) {
	for name, w := range map[string]int{"desk": 1280, "phone": 390} {
		t.Run(name, func(t *testing.T) {
			onEverySource(t, w, func(t *testing.T, sw *sourceWorld) {
				s, tt := sw.s, sw.tt
				a, _ := chatTwoAgents(t, s)
				asks := func(menu string) {
					if row := s.aheadRow(a.ID); row != nil {
						row.Phase = "waiting"
					}
					s.putActivity(Activity{TerminalID: a.ID, Agent: true, Phase: "waiting", WaitChoice: json.RawMessage(menu)})
					s.slipJump(a.ID)
					sw.settle()
				}
				asks(askedMenu)
				saveChatShot(t, tt, "question-"+name+"-"+sw.kind+".png")
				for _, words := range []string{"Where should the table live?", "On the server", "The smaller change.", "Type something else"} {
					if !tt.HasText(words) {
						t.Fatalf("the chat page does not show %q: %q", words, tt.Texts())
					}
				}
				press := func(label string) {
					t.Helper()
					r, ok := tt.Find(label)
					if !ok {
						t.Fatalf("no %q: %q", label, tt.Texts())
					}
					tt.ClickAt(r.X+r.W/2, r.Y+r.H/2)
					sw.settle()
				}
				press("2: On the host's computer")
				if got := s.pr.answers[a.ID]; got == nil || got.index != 1 {
					t.Fatalf("the row's press answered %+v", got)
				}
				if s.full != "" {
					t.Error("an answer in place opened the agent")
				}
				s.pr.answers = nil
				// More than stands in the feed is not approved there.
				long, _ := json.Marshal(strings.Split(strings.Repeat("rm -rf shots\n", 40), "\n"))
				asks(`{"kind":"menu","question":"Do you want to proceed?","sub":"Bash","options":[{"key":"1","label":"Yes, remove the shots","detail":null},{"key":"2","label":"No","detail":null}],"cursor":0,"escIndex":1,"about":{"title":null,"notes":[],"body":` + string(long) + `,"partial":false}}`)
				if _, ok := tt.Find("1: Yes, remove the shots"); ok {
					t.Error("a Yes stands under a command cut short")
				}
				asks(askedMenu)
				press("3: Type something else (type your answer in the box)")
				if s.full != a.ID {
					t.Error("the row for words did not open the agent's box")
				}
			})
		})
	}
}

func saveChatShot(t *testing.T, tt *ui.Tester, name string) {
	t.Helper()
	dir := os.Getenv("PHONE_SHOT")
	if dir == "" {
		return
	}
	f, err := os.Create(filepath.Join(dir, strings.ReplaceAll(name, " ", "-")))
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	if err := png.Encode(f, tt.Image()); err != nil {
		t.Fatal(err)
	}
}

// A reader at the foot of the chat page has a new question whole in sight, its rows over the box:
// the feed stayed where its end had been, and the rows stood under it (owner 12-25, seen on 0.8.317).
func TestQuestionAtTheFootIsInSight(t *testing.T) {
	for name, w := range map[string]int{"desk": 1280, "phone": 390} {
		t.Run(name, func(t *testing.T) {
			onEverySource(t, w, func(t *testing.T, sw *sourceWorld) {
				s, tt := sw.s, sw.tt
				ws := s.openWorkspace()
				feed := s.chatStations(ws).feed
				last := feed[len(feed)-1]
				s.chatJumpFoot()
				for range 60 {
					tt.Advance(20 * time.Millisecond)
					tt.Frame()
				}
				if s.chatScroll.Y < s.chatScroll.MaxY-1 {
					t.Fatalf("not at the foot: %v of %v", s.chatScroll.Y, s.chatScroll.MaxY)
				}
				at := s.chatScroll.MaxY
				act := s.Activity[last.ID]
				act.TerminalID, act.Phase, act.WaitChoice = last.ID, "waiting", json.RawMessage(askedMenu)
				if row := s.aheadRow(last.ID); row != nil {
					row.Phase = "waiting"
				}
				s.putActivity(act)
				sw.settle()
				if s.chatScroll.MaxY <= at {
					t.Fatalf("the question added nothing: %v, was %v", s.chatScroll.MaxY, at)
				}
				if s.chatScroll.Y < s.chatScroll.MaxY-1 {
					t.Errorf("the feed stays at %v, its end is %v", s.chatScroll.Y, s.chatScroll.MaxY)
				}
			})
		})
	}
}
