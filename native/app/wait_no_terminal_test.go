package app

import (
	"encoding/json"
	"testing"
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
