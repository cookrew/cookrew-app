package app

import (
	"context"
	"encoding/json"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// promptSource is the fixture with the prompt's roads: presets, menu answers, the voice, the ear,
// attachments and the making of cards. Everything it is asked is recorded under its lock.
type promptSource struct {
	*accountSource
	pmu     sync.Mutex
	answers []source.MenuAnswer
	spoken  []string
	made    []map[string]any
	ear     []string
}

func (p *promptSource) ListPresets(context.Context) ([]source.Preset, error) {
	return []source.Preset{{Name: "Claude Code", Command: "claude"}, {Name: "Codex", Command: "codex", HasLaunch: true,
		Launch: &source.LaunchOffer{Harness: "codex", Model: []string{"gpt-5.5"}, Effort: []string{"low", "high"}}}, {Name: "Shell", Command: ""},
		{Name: "Release Team", Command: "cookrew call · Release Team"}}, nil
}
func (p *promptSource) AnswerMenu(_ context.Context, _ string, a source.MenuAnswer) (source.MenuResult, error) {
	p.pmu.Lock()
	defer p.pmu.Unlock()
	p.answers = append(p.answers, a)
	return source.MenuResult{OK: true}, nil
}
func (p *promptSource) SpeakAvailable(context.Context) (bool, error) { return true, nil }
func (p *promptSource) SpeakAudio(_ context.Context, _, text, _ string) ([]byte, string, error) {
	p.pmu.Lock()
	defer p.pmu.Unlock()
	p.spoken = append(p.spoken, text)
	return []byte("not audio"), "audio/wav", nil
}
func (p *promptSource) SpeakCancel(string) {}
func (p *promptSource) SaveAttachment(_ context.Context, name string, _ []byte) (string, error) {
	return "/tmp/att/" + name, nil
}
func (p *promptSource) ListenAvailable(context.Context) (bool, error) { return true, nil }
func (p *promptSource) ListenStart(context.Context) (bool, error) {
	p.pmu.Lock()
	defer p.pmu.Unlock()
	p.ear = append(p.ear, "start")
	return true, nil
}
func (p *promptSource) ListenStop(context.Context) error {
	p.pmu.Lock()
	defer p.pmu.Unlock()
	p.ear = append(p.ear, "stop")
	return nil
}
func (p *promptSource) CreateTerminal(_ context.Context, opts map[string]any) (json.RawMessage, error) {
	p.pmu.Lock()
	defer p.pmu.Unlock()
	p.made = append(p.made, opts)
	return json.RawMessage(`{"id":"made-1"}`), nil
}
func (p *promptSource) AddNode(context.Context, map[string]any) (json.RawMessage, error) {
	return json.RawMessage(`{}`), nil
}

// snapshot reads what was recorded, under the lock.
func (p *promptSource) snapshot() (answers []source.MenuAnswer, spoken []string, made []map[string]any, ear []string) {
	p.pmu.Lock()
	defer p.pmu.Unlock()
	return append([]source.MenuAnswer(nil), p.answers...), append([]string(nil), p.spoken...),
		append([]map[string]any(nil), p.made...), append([]string(nil), p.ear...)
}

func (a *accountSource) typedNow() string {
	a.mu.Lock()
	defer a.mu.Unlock()
	return strings.Join(a.typed, "|")
}

// The box in an agent's full view: the menu it waits on is answered by a tap and by a key, the
// who-picker moves the words, × lets go and the words make a new agent; the keys, the paste,
// the paperclip, spoken replies and dictation each do what they say.
func TestGlobalPromptWorks(t *testing.T) {
	src := &promptSource{accountSource: &accountSource{fx: loadFixture(t)}}
	// The whole walk's deadline: under -race every frame is about ten times slower (opening the
	// full view alone 2.5s against 0.2s), and the walk ran 8.5–11s against a flat 10s.
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second*testSlow)
	defer cancel()
	updates := make(chan func(), 64)
	s := &Store{stop: StopAgents}
	s.PickFiles = func() ([]string, error) { return []string{"/tmp/My File.png", "/tmp/doc.txt"}, nil }
	s.Run(ctx, src, func(fn func()) { updates <- fn })
	pump := func(what string, ready func() bool) {
		t.Helper()
		for !ready() {
			select {
			case fn := <-updates:
				fn()
			case <-time.After(20 * time.Millisecond):
			case <-ctx.Done():
				t.Fatalf("waiting for %s (the terminal was sent %q)", what, src.typedNow())
			}
		}
	}
	pump("the crew", func() bool { return s.localMachine() != nil && s.localMachine().Snapshot != nil && s.Workspace != nil })
	tt := ui.NewTester(s.View, 1180, 760)
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	must(tt.Click("Reviewer, working"))
	must(tt.Click("Open Reviewer in full"))
	pump("presets and the ear", func() bool { tt.Frame(); return len(s.pr.presets) > 0 && s.pr.ear.avail })

	// The menu the agent waits on, over the box.
	wait := func(q string, yn bool) {
		kind, opts := "menu", `[{"key":"1","label":"Yes","detail":null},{"key":"2","label":"No, and tell Claude what to do differently","detail":null}]`
		if yn {
			kind, opts = "yn", `[{"key":"y","label":"Yes","detail":null},{"key":"n","label":"No","detail":null}]`
		}
		var a Activity
		raw := `{"terminalId":"rr-reviewer","phase":"waiting","waitChoice":{"kind":"` + kind + `","question":"` + q + `","sub":null,"options":` + opts + `,"cursor":0,"escIndex":1}}`
		if err := json.Unmarshal([]byte(raw), &a); err != nil {
			t.Fatal(err)
		}
		s.putActivity(a)
		tt.Frame()
	}
	wait("Run the migration?", false)
	if !tt.HasText("NEEDS YOU") || !tt.HasText("Run the migration?") || !tt.HasText("tap · or 1–2 · esc cancels") {
		t.Fatalf("wait box: %q", tt.Texts())
	}
	must(tt.Click("1: Yes"))
	// The sent row is the tap's own acknowledgement, for waitFill (600ms) from the tap: it is read
	// at the tap's frame, not after the answer's round trip, which under -race can outlast it.
	tt.Frame()
	if !tt.HasText("sent 1 · the agent goes on") {
		t.Errorf("the sent row: %q", tt.Texts())
	}
	pump("the tapped answer", func() bool { a, _, _, _ := src.snapshot(); return len(a) == 1 })
	if a, _, _, _ := src.snapshot(); a[0].Act["kind"] != "row" || a[0].Act["index"] != 0 || !strings.Contains(a[0].Menu, "Run the migration?") {
		t.Fatalf("answer: %+v", a[0])
	}
	// Another question, once the sent row's fill is over: a key typed into the empty box answers it,
	// and never lands as words.
	time.Sleep(waitFill)
	wait("Overwrite it?", true)
	must(tt.Click("Prompt Reviewer"))
	tt.Type("n")
	tt.Frame()
	pump("the keyed answer", func() bool { tt.Frame(); a, _, _, _ := src.snapshot(); return len(a) == 2 })
	if a, _, _, _ := src.snapshot(); a[1].Act["index"] != 1 || *s.draftOf("rr-reviewer") != "" {
		t.Fatalf("keyed: %+v, draft %q", a[1], *s.draftOf("rr-reviewer"))
	}
	var idle Activity
	json.Unmarshal([]byte(`{"terminalId":"rr-reviewer","phase":"thinking"}`), &idle)
	s.putActivity(idle)
	tt.Frame()

	// The tray: Esc goes to the terminal, paste as one bracketed paste — each a write of its own,
	// however late the key lane's goroutine runs. It starts here only once both wait in it, as a
	// loaded machine scheduled it in the 0.7.4 gate (load 30+), where the two left as one write,
	// "\x1b\x1b[200~…" (p2_keys_lane.go).
	if s.keys != nil {
		t.Fatal("the key lane already runs: nothing would be queued behind its start")
	}
	s.keys = make(chan termKeys, 256)
	must(tt.Click("Escape"))
	tt.SetClipboard("line one\nline two")
	must(tt.Click("Paste from the clipboard"))
	go runKeys(s.ctx, s.src, s.keys)
	pump("the keys", func() bool {
		got := src.typedNow()
		return strings.Contains(got, "rr-reviewer:\x1b|") && strings.Contains(got, "rr-reviewer:\x1b[200~line one\nline two\x1b[201~")
	})

	// The paperclip: a file goes in as its escaped path, a picture rides at the end, out of the words.
	must(tt.Click("Attach files"))
	pump("the attached paths", func() bool { tt.Frame(); return strings.Contains(*s.draftOf("rr-reviewer"), `/tmp/My\ File.png`) })
	if d := *s.draftOf("rr-reviewer"); s.pr.shown != "/tmp/doc.txt " || !strings.HasSuffix(d, `/tmp/My\ File.png`) {
		t.Fatalf("draft %q shown %q", d, s.pr.shown)
	}
	if !tt.HasText("My File.png") {
		t.Errorf("the picture's chip: %q", tt.Texts())
	}
	must(tt.Click("Remove My File.png"))
	tt.Frame()
	*s.draftOf("rr-reviewer") = ""
	tt.Frame()

	// Spoken replies: the switch says so, and the reply that lands is read.
	must(tt.Click("Speak replies aloud"))
	pump("the voice", func() bool { _, sp, _, _ := src.snapshot(); return len(sp) >= 1 })
	if _, sp, _, _ := src.snapshot(); sp[0] != "Spoken replies on" {
		t.Fatalf("spoken %q", sp)
	}

	// Dictation: the ear's words land in the draft of the agent they were for.
	must(tt.Click("Dictate"))
	pump("the ear", func() bool { _, _, _, e := src.snapshot(); return len(e) == 1 })
	s.onListen(json.RawMessage(`{"kind":"partial","text":"ship"}`))
	tt.Frame()
	if !tt.HasText("… ship") {
		t.Errorf("heard: %q", tt.Texts())
	}
	s.onListen(json.RawMessage(`{"kind":"final","text":"ship it 🚀"}`))
	tt.Frame()
	if d := *s.draftOf("rr-reviewer"); d != "ship it 🚀" {
		t.Fatalf("dictated %q", d)
	}
	*s.draftOf("rr-reviewer") = ""
	tt.Frame()

	// Who the words go to: typed, ↓, ⏎.
	must(tt.Click("Reviewer · choose who the words go to"))
	if !tt.HasText("NEW AGENT") || !tt.HasText("Codex") || tt.HasText("Release Team") {
		t.Fatalf("picker: %q", tt.Texts())
	}
	tt.Type("plan")
	tt.Key(0, ui.KeyEnter)
	tt.Frame()
	if to, _ := s.promptTo(); to != "rr-planner" {
		t.Fatalf("picked %q", to)
	}
	// × lets go: the words make a new agent on the harness picked, with its tune.
	must(tt.Click("Stop prompting Planner"))
	if to, _ := s.promptTo(); to != "" {
		t.Fatalf("let go: %q", to)
	}
	must(tt.Click("Prompt for a new agent"))
	tt.Type("fix the login bug")
	tt.Key(0, ui.KeyEnter)
	pump("the new agent", func() bool { _, _, m, _ := src.snapshot(); return len(m) == 1 })
	_, _, made, _ := src.snapshot()
	if made[0]["preset"] != "Claude Code" || made[0]["prompt"] != "fix the login bug" || made[0]["autoName"] != true || made[0]["name"] == "" {
		t.Fatalf("made %+v", made[0])
	}
	pump("the box follows it", func() bool { tt.Frame(); return s.pr.standIn == "made-1" })
	if !tt.HasText("New Claude Code agent") {
		t.Errorf("toast: %q", tt.Texts())
	}

	// Back at the crew the box folds into its face on the bar: a tap opens it, Esc folds it, the words kept.
	must(tt.Click("Back to agents"))
	tt.Frame()
	// Its ＋ is a drawn mark (PromptFace.tsx · Plus), not a word: the face is found by its name.
	if s.pr.open || !tt.HasText("New Claude Code agent") {
		t.Fatalf("folded: open %v %q", s.pr.open, tt.Texts())
	}
	must(tt.Click("New Claude Code agent"))
	tt.Frame()
	if !s.pr.open || !tt.HasText("＋ Claude Code ▾") {
		t.Fatalf("opened: %q", tt.Texts())
	}
	tt.Type("later")
	tt.Key(0, ui.KeyEscape)
	tt.Frame()
	if s.pr.open || *s.draftOf(newDraftKey) != "later" {
		t.Fatalf("Esc: open %v draft %q", s.pr.open, *s.draftOf(newDraftKey))
	}
}
