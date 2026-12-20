package app

import (
	"encoding/json"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// THE DRAFT IS THE AGENT'S OWN INPUT LINE (live_line.go, checked against
// tests/live-line.test.ts): the box types its words into the agent's line as
// they are written, and a send is what is left plus an Enter of its own.

func TestKeysForTypesOnlyTheDifference(t *testing.T) {
	cases := []struct{ from, to, want string }{
		{"", "fix", "fix"},
		{"fix", "fix it", " it"},
		{"fix it", "fix", "\x7f\x7f\x7f"},
		{"hello world", "hellX world", strings.Repeat("\x7f", 7) + "X world"},
		{"same", "same", ""},
		// A Chinese word or an emoji is the characters the terminal deletes.
		{"修好登录", "修好", "\x7f\x7f"},
		{"ok 👍", "ok", "\x7f\x7f"},
	}
	for _, c := range cases {
		if got := keysFor(c.from, c.to); got != c.want {
			t.Errorf("keysFor(%q, %q) = %q, want %q", c.from, c.to, got, c.want)
		}
	}
}

func TestLineKeysClearsALineThatMayBeFolded(t *testing.T) {
	long := strings.Repeat("w", lineMax+1)
	if got, want := lineKeys(long, long+" more"), " more"; got != want {
		t.Errorf("words after a long line: %q, want %q", got, want)
	}
	edited := long[:10]
	if got, want := lineKeys(long, edited), strings.Repeat("\x7f", len(long)+lineSpareBackspaces)+edited; got != want {
		t.Errorf("an edit of a long line: %d keys, want %d", len(got), len(want))
	}
}

func TestLineTextFor(t *testing.T) {
	rows := []whoRow{{ID: "f1", Name: "Forge"}, {ID: "f2", Name: "Fresco"}, {ID: "a1", Name: "Probe6"}}
	cases := []struct {
		text    string
		mention *promptMention
		want    string
	}{
		{"fix the bug", nil, "fix the bug"},
		// "@Other …" puts nothing in this agent's line; "@Self …" only the words.
		{"@Forge hi", &promptMention{ID: "f1", Text: "hi"}, ""},
		{"@Probe6 hi", &promptMention{ID: "a1", Text: "hi"}, "hi"},
		// An "@" still naming an agent waits; a file mention does not.
		{"@F", nil, ""},
		{"@fre", nil, ""},
		{"@src/main.ts", nil, "@src/main.ts"},
		// A teammate named among the words goes in as the command that asks them.
		{"check with @Forge first", nil, `check with cookrew ask "Forge" first`},
		{"check with @For", nil, "check with "},
		{"you are @Probe6", nil, "you are @Probe6"},
	}
	for _, c := range cases {
		if got := lineTextFor(c.text, "a1", c.mention, rows, nil); got != c.want {
			t.Errorf("lineTextFor(%q) = %q, want %q", c.text, got, c.want)
		}
	}
}

func TestRebuildKeysPutsCodexsBoxInWhole(t *testing.T) {
	if got, want := rebuildKeys("  fix it  "), codexClear+"\x1b[200~fix it\x1b[201~"; got != want {
		t.Errorf("rebuildKeys = %q, want %q", got, want)
	}
}

// lineWorld is the fixture's crew with an agent's full view open live and the box carrying it.
func lineWorld(t *testing.T, id string) (*promptDropWorld, func() []string) {
	t.Helper()
	w := newPromptDropWorld(t)
	w.s.openFull(id)
	w.s.look = LookLive
	w.tt.Frame()
	writes := func() []string {
		var out []string
		for _, typed := range strings.Split(w.src.typedNow(), "|") {
			if data, ok := strings.CutPrefix(typed, id+":"); ok {
				out = append(out, data)
			}
		}
		return out
	}
	return w, writes
}

// Owner, 2026-12-04: a message sent from the box stayed in the agent's line in LIVE, unsent, and
// never reached CHAT or LOG. The box sent the whole draft in one burst with its Enter behind it,
// and a TUI that reads the two together takes the Enter for part of a paste. The words go onto the
// line as they are typed; the send is an Enter of its own, the words never typed a second time.
func TestTheBoxTypesItsWordsOnTheLineAndSendsOnlyEnter(t *testing.T) {
	w, writes := lineWorld(t, "rr-checker")
	s, tt := w.s, w.tt
	if err := tt.Click("Prompt Checker"); err != nil {
		t.Fatal(err)
	}
	words := "看下最近新回复的 agents"
	tt.Type(words)
	w.pump("the words on the line", func() bool { tt.Frame(); return strings.Join(writes(), "") == words })
	tt.Key(0, ui.KeyEnter)
	w.pump("the Enter", func() bool { tt.Frame(); got := writes(); return len(got) > 0 && got[len(got)-1] == "\r" })
	if got := strings.Join(writes(), ""); got != words+"\r" {
		t.Fatalf("the terminal was sent %q, want the words once and an Enter", got)
	}
	if last := writes()[len(writes())-1]; last != "\r" {
		t.Errorf("the Enter went in a write with other keys: %q", last)
	}
	if d := *s.draftOf("rr-checker"); d != "" {
		t.Errorf("the draft after a send: %q", d)
	}
	if l := s.lines["rr-checker"]; l.typed != "" {
		t.Errorf("the line after a send still holds %q", l.typed)
	}
	// Words typed next start an empty line: nothing is backed over.
	tt.Type("next")
	w.pump("the next words", func() bool { tt.Frame(); return strings.HasSuffix(strings.Join(writes(), ""), "\rnext") })
}

// Codex keeps its own box (a path folds into [Image #1], a burst is held as a paste): a send
// clears it and puts the draft in whole, then Enter on its own.
func TestASendToCodexRebuildsItsBox(t *testing.T) {
	w, writes := lineWorld(t, "rr-reviewer")
	tt := w.tt
	if err := tt.Click("Prompt Reviewer"); err != nil {
		t.Fatal(err)
	}
	tt.Type("fix it")
	w.pump("the words on the line", func() bool { tt.Frame(); return strings.Join(writes(), "") == "fix it" })
	tt.Key(0, ui.KeyEnter)
	w.pump("the Enter", func() bool { tt.Frame(); got := writes(); return len(got) > 0 && got[len(got)-1] == "\r" })
	if got, want := strings.Join(writes(), ""), "fix it"+rebuildKeys("fix it")+"\r"; got != want {
		t.Fatalf("the terminal was sent %q, want %q", got, want)
	}
}

// Words typed in LIVE (or on another device) come into the box's draft, once this box has been
// quiet; they are not typed back onto the line.
func TestWordsTypedInLiveComeIntoTheBox(t *testing.T) {
	w, writes := lineWorld(t, "rr-checker")
	s, tt := w.s, w.tt
	put := func(pending string) {
		var a Activity
		raw, _ := json.Marshal(map[string]any{"terminalId": "rr-checker", "phase": "replied", "pendingInput": pending})
		if err := json.Unmarshal(raw, &a); err != nil {
			t.Fatal(err)
		}
		s.putActivity(a)
		tt.Frame()
	}
	put("")
	l := s.lineOf("rr-checker")
	l.editedAt = time.Now().Add(-2 * lineQuiet)
	s.setLine("rr-checker", l)
	put("typed in LIVE")
	if d := *s.draftOf("rr-checker"); d != "typed in LIVE" {
		t.Fatalf("the draft is %q, want LIVE's words", d)
	}
	tt.Frame()
	if got := writes(); len(got) != 0 {
		t.Errorf("LIVE's words were typed back: %q", got)
	}
	if s.pr.shown != "typed in LIVE" {
		t.Errorf("the box shows %q", s.pr.shown)
	}
}

// Owner 12-19 L360 (phone): the box kept its words after a send. The tracker's reading of the
// line from before the Enter (the words, then the words and a picture's path) reached the phone
// after the quiet window, read as words typed in LIVE and went back into the draft. A reading
// that is only what was just sent is this box's own keys, late; one typed after it still counts.
func TestALateReadingOfTheSentWordsStaysOutOfTheBox(t *testing.T) {
	w, writes := lineWorld(t, "rr-checker")
	s, tt := w.s, w.tt
	put := func(pending string) {
		var a Activity
		raw, _ := json.Marshal(map[string]any{"terminalId": "rr-checker", "phase": "replied", "pendingInput": pending})
		if err := json.Unmarshal(raw, &a); err != nil {
			t.Fatal(err)
		}
		s.putActivity(a)
		tt.Frame()
	}
	age := func() {
		l := s.lineOf("rr-checker")
		l.editedAt = time.Now().Add(-2 * lineQuiet)
		s.setLine("rr-checker", l)
	}
	if err := tt.Click("Prompt Checker"); err != nil {
		t.Fatal(err)
	}
	words := "还是不行 手机端访问不到tg"
	tt.Type(words)
	w.pump("the words on the line", func() bool { tt.Frame(); return strings.Join(writes(), "") == words })
	tt.Key(0, ui.KeyEnter)
	w.pump("the Enter", func() bool { tt.Frame(); got := writes(); return len(got) > 0 && got[len(got)-1] == "\r" })
	for _, late := range []string{"还是不行", words, words + " /tmp/a.jpg"} {
		age()
		put(late)
		if d := *s.draftOf("rr-checker"); d != "" {
			t.Fatalf("a late reading %q came back into the draft as %q", late, d)
		}
		if s.pr.shown != "" {
			t.Fatalf("the box shows %q after a late reading %q", s.pr.shown, late)
		}
	}
	// The Enter is read; words typed in LIVE after it come into the box again.
	age()
	put("")
	age()
	put("还是")
	if d := *s.draftOf("rr-checker"); d != "还是" {
		t.Fatalf("words typed in LIVE after the send: draft %q", d)
	}
}

// While the agent asks a question a letter on its line is an answer: the words wait in the
// draft and go on once it is done asking.
func TestTheLineWaitsWhileTheAgentAsks(t *testing.T) {
	w, writes := lineWorld(t, "rr-checker")
	s, tt := w.s, w.tt
	phase := func(p string) {
		var a Activity
		json.Unmarshal([]byte(`{"terminalId":"rr-checker","phase":"`+p+`"}`), &a)
		s.putActivity(a)
		tt.Frame()
	}
	phase("waiting")
	*s.draftOf("rr-checker") = "later words"
	tt.Frame()
	tt.Frame()
	if got := writes(); len(got) != 0 {
		t.Fatalf("typed while it asked: %q", got)
	}
	phase("thinking")
	w.pump("the held words", func() bool { tt.Frame(); return strings.Join(writes(), "") == "later words" })
}

func TestRemoteMentionSubmitsWithOneWrite(t *testing.T) {
	for _, tc := range []struct {
		text string
		want []string
	}{
		{"check the build", []string{"check the build\r"}},
		{"/clear", []string{"/clear", "\r"}},
		{strings.Repeat("🙂", 128), []string{strings.Repeat("🙂", 128), "\r"}},
		{"two\nlines", []string{"two\nlines", "\r"}},
	} {
		s, _ := aheadWorld("idle")
		s.src = &source.Remote{}
		s.keys = make(chan termKeys, 3)
		s.sendWords("a1", tc.text, func() {})
		var got []string
		for len(s.keys) > 0 {
			got = append(got, (<-s.keys).data)
		}
		if !slices.Equal(got, tc.want) {
			t.Fatalf("remote send %q wrote %q, want %q", tc.text, got, tc.want)
		}
	}
}
