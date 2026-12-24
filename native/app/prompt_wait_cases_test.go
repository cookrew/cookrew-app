package app

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

// waitAnswerCase is a row of tests/fixtures/wait-answer-cases.json, the names an answer to a
// menu carries: the daemon's own test reads it too (tests/wait-answer-cases.test.ts).
type waitAnswerCase struct {
	Name  string          `json:"name"`
	Menu  json.RawMessage `json:"menu"`
	ID    string          `json:"id"`
	Sig   string          `json:"sig"`
	Brief string          `json:"brief"`
	Keys  []*string       `json:"keys"`
}

func waitAnswerCases(t *testing.T) []waitAnswerCase {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join("..", "..", "tests", "fixtures", "wait-answer-cases.json"))
	if err != nil {
		t.Fatal(err)
	}
	var cases []waitAnswerCase
	if err := json.Unmarshal(raw, &cases); err != nil {
		t.Fatal(err)
	}
	if len(cases) < 30 {
		t.Fatalf("%d cases", len(cases))
	}
	return cases
}

// The daemon takes an answer only when the menu and the box it names are those on the screen
// (main/menu-answer.ts): the names this side gives are the daemon's, off the menu as it comes
// over the wire.
func TestWaitAnswerNamesAreTheDaemons(t *testing.T) {
	for _, c := range waitAnswerCases(t) {
		t.Run(c.Name, func(t *testing.T) {
			// Every field the daemon sends has a place here: one renamed there would read as absent.
			strict := json.NewDecoder(strings.NewReader(string(c.Menu)))
			strict.DisallowUnknownFields()
			if err := strict.Decode(new(WaitChoice)); err != nil {
				t.Fatal(err)
			}
			menu := waitChoiceOf(Activity{Phase: "waiting", WaitChoice: c.Menu})
			if menu == nil {
				t.Fatal("no menu read")
			}
			if got := choiceID(menu); got != c.ID {
				t.Errorf("menu %q, the daemon's %q", got, c.ID)
			}
			if got := choiceSig(menu); got != c.Sig {
				t.Errorf("question %q, the daemon's %q", got, c.Sig)
			}
			if got := briefID(menu.About); got != c.Brief {
				t.Errorf("box %q, the daemon's %q", got, c.Brief)
			}
			keys := make([]*string, len(menu.Options))
			for i := range keys {
				if k, ok := choiceKeys(menu, i); ok {
					keys[i] = &k
				}
			}
			if !reflect.DeepEqual(keys, c.Keys) {
				got, _ := json.Marshal(keys)
				want, _ := json.Marshal(c.Keys)
				t.Errorf("rows send %s, the daemon's %s", got, want)
			}
		})
	}
}

// The other sender: a card of another machine's agent hands back the id that machine named its
// menu by, and works the box's name out itself (m17MenuCall).
func TestRemoteCardAnswerNamesAreTheDaemons(t *testing.T) {
	for _, c := range waitAnswerCases(t) {
		t.Run(c.Name, func(t *testing.T) {
			var menu map[string]any
			if err := json.Unmarshal(c.Menu, &menu); err != nil {
				t.Fatal(err)
			}
			menu["id"] = c.ID
			choice := rmChoiceOf(menu)
			if choice == nil {
				t.Fatal("no menu read")
			}
			if got := choiceID(&choice.WaitChoice); got != c.ID {
				t.Errorf("menu %q, the daemon's %q", got, c.ID)
			}
			call := m17MenuCall("card", choice, map[string]any{"kind": "row", "index": 0})
			if call.Body["menu"] != c.ID || call.Body["brief"] != c.Brief {
				t.Errorf("sends %q and %q, the daemon has %q and %q", call.Body["menu"], call.Body["brief"], c.ID, c.Brief)
			}
		})
	}
}
