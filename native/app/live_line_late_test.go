package app

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// Owner, 2026-12-25: words changed in the middle of the box had older words jump back in. The box
// types each edit onto the agent's line and reads the line back; a reading of an edit already
// made over reached the box after its quiet window and was taken for words typed in LIVE.

// lateWorld is lineWorld with the box focused, a reading of the line put in, and the quiet window passed.
func lateWorld(t *testing.T) (w *promptDropWorld, writes func() []string, put func(string), age func()) {
	t.Helper()
	w, writes = lineWorld(t, "rr-checker")
	put = func(pending string) {
		var a Activity
		raw, _ := json.Marshal(map[string]any{"terminalId": "rr-checker", "phase": "replied", "pendingInput": pending})
		if err := json.Unmarshal(raw, &a); err != nil {
			t.Fatal(err)
		}
		w.s.putActivity(a)
		w.tt.Frame()
	}
	age = func() {
		l := w.s.lineOf("rr-checker")
		l.editedAt = time.Now().Add(-2 * lineQuiet)
		w.s.setLine("rr-checker", l)
	}
	if err := w.tt.Click("Prompt Checker"); err != nil {
		t.Fatal(err)
	}
	w.tt.Frame()
	return w, writes, put, age
}

// midEdit types "fix the login page", then makes "login" "signup" a key at a time, the caret in the middle.
func midEdit(w *promptDropWorld) {
	key := func(k ui.Key) { w.tt.Key(0, k); w.tt.Frame() }
	w.tt.Type("fix the login page")
	w.tt.Frame()
	for range " page" {
		key(ui.KeyLeft)
	}
	for range "login" {
		key(ui.KeyBackspace)
	}
	for _, r := range "signup" {
		w.tt.Type(string(r))
		w.tt.Frame()
	}
}

func TestLateReadingsOfOlderEditsStayOutOfTheBox(t *testing.T) {
	w, _, put, age := lateWorld(t)
	midEdit(w)
	const want = "fix the signup page"
	if d := *w.s.draftOf("rr-checker"); d != want {
		t.Fatalf("the draft after the edit: %q", d)
	}
	for _, late := range []string{"fix the login page", "fix the log page", "fix the  page", "fix the sig page", want} {
		age()
		put(late)
		if d := *w.s.draftOf("rr-checker"); d != want || w.s.pr.shown != want {
			t.Fatalf("a late reading %q put %q in the draft and %q in the box", late, d, w.s.pr.shown)
		}
	}
	// The line was read as it stands: from here a change is LIVE's, even back to words once typed here.
	age()
	put("fix the sig page")
	if d := *w.s.draftOf("rr-checker"); d != "fix the sig page" {
		t.Fatalf("words changed in LIVE: draft %q", d)
	}
}

func TestLateReadingsOfOlderEditsStayOutAfterASend(t *testing.T) {
	w, writes, put, age := lateWorld(t)
	midEdit(w)
	w.tt.Key(0, ui.KeyEnter)
	w.pump("the Enter", func() bool { w.tt.Frame(); return strings.HasSuffix(strings.Join(writes(), ""), "\r") })
	for _, late := range []string{"fix the login page", "fix the sig page", "fix the signup page"} {
		age()
		put(late)
		if d := *w.s.draftOf("rr-checker"); d != "" {
			t.Fatalf("after the send a late reading %q came into the box as %q", late, d)
		}
	}
	age()
	put("")
	age()
	put("typed in LIVE")
	if d := *w.s.draftOf("rr-checker"); d != "typed in LIVE" {
		t.Fatalf("words typed in LIVE after the send: draft %q", d)
	}
}

// A reading never lands under an input method's composition: the field would drop the preedit.
func TestAReadingWaitsForTheCompositionToEnd(t *testing.T) {
	w, _, put, age := lateWorld(t)
	w.tt.Type("看下")
	w.tt.Frame()
	put("看下")
	w.tt.Compose("deng lu", 7)
	w.tt.Frame()
	age()
	put("看下 from LIVE")
	w.tt.Frame()
	if got := w.s.pr.shown; got != "看下" {
		t.Fatalf("the box changed to %q under the composition", got)
	}
	w.tt.Type("登录") // the input method commits
	w.tt.Frame()
	if got := *w.s.draftOf("rr-checker"); got != "看下登录" {
		t.Fatalf("the draft after the commit: %q", got)
	}
}

// An edit made in the same frame as a reading arrives is the newer of the two.
func TestAnEditOutranksAReadingOfTheSameFrame(t *testing.T) {
	w, _, _, age := lateWorld(t)
	w.tt.Type("one")
	w.tt.Frame()
	age()
	pending := "one from LIVE"
	a := w.s.Activity["rr-checker"]
	a.PendingInput, a.Mirrorless = &pending, false
	w.s.Activity["rr-checker"] = a
	*w.s.draftOf("rr-checker") = "one two"
	w.tt.Frame()
	if got := *w.s.draftOf("rr-checker"); got != "one two" {
		t.Fatalf("the edit was lost to the reading: %q", got)
	}
}

// Words sent whose Enter never took (main/stuck-send.ts) come back into the box they left, over the
// guard against late readings, and an edit types the line anew: a line break may stand under them.
func TestWordsTheAgentNeverTookComeBackToTheBox(t *testing.T) {
	w, writes, _, _ := lateWorld(t)
	w.tt.Type("fix the login page")
	w.tt.Frame()
	w.tt.Key(0, ui.KeyEnter)
	w.pump("the Enter", func() bool { w.tt.Frame(); return strings.HasSuffix(strings.Join(writes(), ""), "\r") })
	back := func() {
		var a Activity
		if err := json.Unmarshal([]byte(`{"terminalId":"rr-checker","phase":"replied","pendingInput":"fix the login page","unsent":true}`), &a); err != nil {
			t.Fatal(err)
		}
		w.s.putActivity(a)
		w.tt.Frame()
	}
	back()
	if d := *w.s.draftOf("rr-checker"); d != "fix the login page" || w.s.pr.shown != d {
		t.Fatalf("the draft is %q, the box shows %q", d, w.s.pr.shown)
	}
	sent := len(strings.Join(writes(), ""))
	w.tt.Key(0, ui.KeyEnd)
	w.tt.Type("!")
	w.tt.Frame()
	want := strings.Repeat(lineBackspace, len("fix the login page")+lineSpareBackspaces) + "fix the login page!"
	w.pump("the edit", func() bool { w.tt.Frame(); return strings.Join(writes(), "")[sent:] == want })
	back() // the same reading again is not a second return
	if d := *w.s.draftOf("rr-checker"); d != "fix the login page!" {
		t.Fatalf("the edit was lost: %q", d)
	}
}

// A message too long for the agent's line is written meanwhile (it is not typed as it is written): the
// words left there go ahead of it in the box, and its send clears the line first (2026-12-25).
func TestWordsTheAgentNeverTookGoAheadOfALongMessage(t *testing.T) {
	w, writes, _, _ := lateWorld(t)
	w.tt.Type("fix the login page")
	w.tt.Frame()
	w.tt.Key(0, ui.KeyEnter)
	all := func() string { return strings.Join(writes(), "") }
	w.pump("the Enter", func() bool { w.tt.Frame(); return strings.HasSuffix(all(), "\r") })
	long := strings.Repeat("and then the sign-up ", 28)
	*w.s.draftOf("rr-checker") = long
	w.tt.Frame()
	var a Activity
	if err := json.Unmarshal([]byte(`{"terminalId":"rr-checker","phase":"replied","pendingInput":"fix the login page","unsent":true}`), &a); err != nil {
		t.Fatal(err)
	}
	w.s.putActivity(a)
	w.tt.Frame()
	if d := *w.s.draftOf("rr-checker"); d != "fix the login page\n"+long {
		t.Fatalf("the draft is %.60q…", d)
	}
	sent := len(all())
	w.tt.Key(0, ui.KeyEnter)
	w.pump("the send", func() bool { w.tt.Frame(); return strings.HasSuffix(all()[sent:], "\r") })
	got := all()[sent:]
	if clear := strings.Repeat(lineBackspace, len("fix the login page")+lineSpareBackspaces); !strings.HasPrefix(got, clear+"fix the login page\nand then") {
		t.Fatalf("the send began %.80q", got)
	}
}

// A message for another agent keeps its name first; the words come back once it has gone.
func TestWordsTheAgentNeverTookWaitForAMessageToAnother(t *testing.T) {
	w, _, _, _ := lateWorld(t)
	d := "@Reviewer look at this"
	w.s.setLine("rr-checker", liveLine{sent: "fix the login page"})
	pending := "fix the login page"
	a := w.s.Activity["rr-checker"]
	a.PendingInput, a.Unsent, a.Mirrorless = &pending, true, false
	w.s.Activity["rr-checker"] = a
	w.s.observeLine("rr-checker", &d)
	if d != "@Reviewer look at this" || w.s.lineOf("rr-checker").typed != pending {
		t.Fatalf("draft %q, line %+v", d, w.s.lineOf("rr-checker"))
	}
	d = ""
	w.s.observeLine("rr-checker", &d)
	if d != pending {
		t.Fatalf("the words did not come back: %q", d)
	}
}
