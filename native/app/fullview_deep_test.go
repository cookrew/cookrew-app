package app

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"image"
	"image/png"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// The full view's deep end against a fixture source: a Reviewer with 120
// turns whose index pages backwards, a translator, a screenshot, a subagent
// and a monitor; a Checker with artifacts to make more of.

const deepTurns = 120

type deepSource struct {
	*accountSource
	mu      sync.Mutex
	added   []map[string]any
	wired   [][2]string
	asked   []source.Cursor
	paged   []source.Cursor
	imgRead []source.ImageRef
}

// deepMediaPrompt, when set before deepStore, is the turn before the last's prompt (a test's videos and PDFs).
var deepMediaPrompt string

func deepBlock(o int) map[string]any {
	prompt := fmt.Sprintf("Prompt %d", o)
	if o == deepTurns {
		prompt = "Look at /tmp/shot.png and say what broke"
	}
	if o == deepTurns-1 && deepMediaPrompt != "" {
		prompt = deepMediaPrompt
	}
	return map[string]any{"id": fmt.Sprintf("t%d", o), "ordinal": o, "prompt": prompt, "reply": fmt.Sprintf("Answer %d.", o),
		"activity": []any{}, "startedAt": o * 1000, "endedAt": o*1000 + 500, "file": "s.jsonl"}
}

func deepRow(o int) map[string]any {
	head := fmt.Sprintf("Prompt %d", o)
	if o == deepTurns {
		head = "Look at /tmp/shot.png and say what broke"
	}
	if o == deepTurns-1 && deepMediaPrompt != "" {
		head = deepMediaPrompt
	}
	return map[string]any{"identity": fmt.Sprintf("t%d", o), "ordinal": o, "startedAt": o * 1000, "endedAt": o*1000 + 500, "promptHead": head, "compacted": false, "file": "s.jsonl"}
}

func ordinalOf(identity string) int {
	var o int
	fmt.Sscanf(identity, "t%d", &o)
	return o
}

func (d *deepSource) StreamOpen(ctx context.Context, id string) (json.RawMessage, error) {
	switch id {
	case "rr-reviewer":
		var index []any
		for o := deepTurns - 99; o <= deepTurns; o++ {
			index = append(index, deepRow(o))
		}
		return json.Marshal(map[string]any{"index": index, "tail": map[string]any{"block": deepBlock(deepTurns), "final": true, "total": deepTurns},
			"backwardsCursor": fmt.Sprintf("t%d", deepTurns-99), "rolledBack": []any{}})
	case "rr-reviewer/sub/sa1":
		return json.Marshal(map[string]any{"index": []any{}, "tail": map[string]any{"final": false, "total": 1,
			"block": map[string]any{"id": "s1", "ordinal": 1, "prompt": "Look around the API", "reply": "Found three callers.", "activity": []any{}}}})
	}
	return d.accountSource.StreamOpen(ctx, id)
}

func (d *deepSource) StreamBlocks(ctx context.Context, id string, c source.Cursor) (json.RawMessage, error) {
	if id != "rr-reviewer" {
		return d.accountSource.StreamBlocks(ctx, id, c)
	}
	d.mu.Lock()
	d.asked = append(d.asked, c)
	d.mu.Unlock()
	from := 1
	if c.After != "" {
		from = ordinalOf(c.After) + 1
	}
	var blocks []any
	for o := from; o <= deepTurns && len(blocks) < c.Limit; o++ {
		blocks = append(blocks, deepBlock(o))
	}
	return json.Marshal(map[string]any{"blocks": blocks, "total": deepTurns})
}

func (d *deepSource) StreamIndex(_ context.Context, id string, c source.Cursor) (json.RawMessage, error) {
	d.mu.Lock()
	d.paged = append(d.paged, c)
	d.mu.Unlock()
	before := ordinalOf(c.Before)
	first := max(1, before-c.Limit)
	var rows []any
	for o := first; o < before; o++ {
		rows = append(rows, deepRow(o))
	}
	var back any
	if first > 1 {
		back = fmt.Sprintf("t%d", first)
	}
	return json.Marshal(map[string]any{"checkpoints": rows, "backwardsCursor": back, "total": deepTurns})
}

func (d *deepSource) FollowTail(ctx context.Context, id string, fn func(json.RawMessage)) {
	<-ctx.Done()
}

func (d *deepSource) TranslateHost(context.Context) (json.RawMessage, error) {
	return json.RawMessage("null"), nil
}

func (d *deepSource) Translate(_ context.Context, text, language string) (json.RawMessage, error) {
	return json.Marshal(map[string]any{"ok": true, "text": "訳:" + text, "language": language})
}

func (d *deepSource) ReadImage(_ context.Context, ref source.ImageRef) (string, []byte, error) {
	d.mu.Lock()
	d.imgRead = append(d.imgRead, ref)
	d.mu.Unlock()
	var b bytes.Buffer
	png.Encode(&b, image.NewRGBA(image.Rect(0, 0, 8, 6)))
	return "image/png", b.Bytes(), nil
}

func (d *deepSource) AddNode(_ context.Context, node map[string]any) (json.RawMessage, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.added = append(d.added, node)
	return json.Marshal(map[string]any{"id": node["id"]})
}

func (d *deepSource) CreateTerminal(context.Context, map[string]any) (json.RawMessage, error) {
	return nil, nil
}

func (d *deepSource) ConnectNodes(_ context.Context, a, b string) error {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.wired = append(d.wired, [2]string{a, b})
	return nil
}

func (d *deepSource) Subagents(context.Context) (json.RawMessage, error) {
	now := time.Now().UnixMilli()
	return json.Marshal(map[string]any{"rr-reviewer": []any{map[string]any{"id": "sa1", "type": "Explore", "description": "Look around the API",
		"background": false, "state": "running", "startedAt": now - 42_000, "lastAt": now, "tokens": 260_600, "latest": "Read src/api.ts"}}})
}

func (d *deepSource) Monitors(context.Context) (json.RawMessage, error) {
	now := time.Now().UnixMilli()
	return json.Marshal(map[string]any{"rr-reviewer": []any{map[string]any{"id": "m1", "description": "Watch CI for the release branch",
		"startedAt": now - 398_000, "timeoutMs": 3_600_000, "events": 2, "lastEvent": "build 412 green", "lastAt": now, "ended": nil}}})
}

func deepStore(t *testing.T) (*Store, *deepSource, func(string, func() bool), context.CancelFunc) {
	src := &deepSource{accountSource: &accountSource{fx: loadFixture(t)}}
	// Under -race a frame is several times slower (testSlow): the float test's dock walk ran past a flat 20 s.
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second*testSlow)
	updates := make(chan func(), 256)
	s := &Store{stop: StopAgents, Skin: "ink"}
	s.Run(ctx, src, func(fn func()) {
		select {
		case updates <- fn:
		case <-ctx.Done():
		}
	})
	pump := func(what string, ready func() bool) {
		t.Helper()
		for !ready() {
			select {
			case fn := <-updates:
				fn()
			case <-time.After(10 * time.Millisecond):
			case <-ctx.Done():
				t.Fatalf("waiting for %s", what)
			}
		}
	}
	pump("the crew", func() bool {
		return s.localMachine() != nil && s.localMachine().Snapshot != nil && s.Workspace != nil && len(s.deep.watch.subs) > 0
	})
	return s, src, pump, cancel
}

func TestTranscriptPagesBack(t *testing.T) {
	s, src, pump, cancel := deepStore(t)
	defer cancel()
	tt := ui.NewTester(s.View, 1180, 760)
	s.openFull("rr-reviewer")
	pump("the transcript", func() bool { tt.Frame(); return s.chat != nil && s.chat.loaded })
	tt.Frame()
	m := s.chat
	if len(m.index) != 100 || m.index[0].Ordinal != deepTurns-99 {
		t.Fatalf("index %d rows from T%d", len(m.index), m.index[0].Ordinal)
	}
	if n := len(m.blocks); n == 0 || n > traceWindow || m.blocks[n-1].Ordinal != deepTurns {
		t.Fatalf("first window: %d blocks, newest T%d", n, m.blocks[n-1].Ordinal)
	}
	// The newest window is the one containing the newest row: after T(newest - 11).
	if src.asked[0].After != fmt.Sprintf("t%d", deepTurns-11) {
		t.Errorf("first window asked after %q", src.asked[0].After)
	}
	if !tt.HasText("Answer 120.") || tt.HasText("Answer 21.") {
		t.Errorf("the foot shows %q", tt.Texts())
	}
	// Up to the top: placeholders fill as they come into view, the index pages
	// back to the chain's first turn, and no more than 60 turns are held.
	for i := 0; i < 400 && (m.loadedAt(1) == nil || !m.atOldest || !tt.HasText("Answer 1.")); i++ {
		m.scroll.Y = 0
		tt.Frame()
		pump("a frame", func() bool { return true })
		time.Sleep(2 * time.Millisecond)
		for len(src.asked) > 0 && (m.filling || m.paging) {
			pump("a fill", func() bool { return !m.filling && !m.paging })
		}
	}
	if m.loadedAt(1) == nil || !m.atOldest || m.index[0].Ordinal != 1 || len(m.index) != deepTurns {
		t.Fatalf("at the top: T1 loaded %v, oldest %v, index %d from T%d", m.loadedAt(1) != nil, m.atOldest, len(m.index), m.index[0].Ordinal)
	}
	if len(m.blocks) > traceMax {
		t.Errorf("%d full turns held, more than %d", len(m.blocks), traceMax)
	}
	tt.Frame()
	if !m.hasActive || m.active != 1 {
		t.Errorf("active T%d (%v)", m.active, m.hasActive)
	}
	for _, want := range []string{"Answer 1.", "T1", "Prompt 1"} {
		if !tt.HasText(want) {
			t.Errorf("top: missing %q in %q", want, tt.Texts())
		}
	}
	if len(src.paged) == 0 || src.paged[0].Before != "t21" {
		t.Errorf("index paged %+v", src.paged)
	}
	writePNG(t, "../parity/out/chat-top.png", tt.Image())
	// Back to the foot: it follows the live end again, and the tag goes.
	m.scroll.Y = 1e9
	for i := 0; i < 10; i++ {
		tt.Frame()
	}
	if m.hasActive || tt.HasText("T1") {
		t.Errorf("at the foot the tag still names T%d", m.active)
	}
}

func TestTranslateCheckpoint(t *testing.T) {
	s, _, pump, cancel := deepStore(t)
	defer cancel()
	tt := ui.NewTester(s.View, 1180, 760)
	s.openFull("rr-reviewer")
	pump("the transcript", func() bool { tt.Frame(); return s.chat != nil && s.chat.loaded })
	tt.Frame()
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	must(tt.Click("More"))
	must(tt.Click("Translate this checkpoint"))
	must(tt.Click("日本語"))
	deadline := time.Now().Add(5 * time.Second)
	pump("the translation", func() bool {
		tt.Frame()
		if time.Now().After(deadline) {
			tr := s.deep.tr
			t.Fatalf("translation: %+v showing %+v", tr, tr.showing)
		}
		return s.deep.tr != nil && !s.deep.tr.working && s.deep.tr.showing != nil
	})
	tt.Frame()
	for _, want := range []string{"Showing 日本語 — a translation of this checkpoint, not the words on disk.", "訳:Look at /tmp/shot.png and say what broke", "訳:Answer 120.", "SHOW ORIGINAL"} {
		if !tt.HasText(want) {
			t.Errorf("translated: missing %q in %q", want, tt.Texts())
		}
	}
	writePNG(t, "../parity/out/chat-translated.png", tt.Image())
	must(tt.Click("SHOW ORIGINAL"))
	tt.Frame()
	if tt.HasText("訳:Answer 120.") || !tt.HasText("Answer 120.") {
		t.Errorf("the original did not come back: %q", tt.Texts())
	}
	// Nothing loaded is a sentence, not a dead button.
	tr := s.trOf("rr-reviewer")
	s.chat.hasActive, s.chat.active = true, 3
	s.pickTranslation("rr-reviewer", "fr")
	if tr.err != "Checkpoint T3 is not loaded yet — scroll to it and try again." {
		t.Errorf("unloaded: %q", tr.err)
	}
}

func TestPromptPictures(t *testing.T) {
	s, src, pump, cancel := deepStore(t)
	defer cancel()
	tt := ui.NewTester(s.View, 1180, 760)
	s.openFull("rr-reviewer")
	pump("the transcript", func() bool { tt.Frame(); return s.chat != nil && s.chat.loaded })
	tt.Frame()
	p := s.deep.pictures.get("path:/tmp/shot.png")
	pump("the picture", func() bool { tt.Frame(); return p.state == picShown })
	if len(src.imgRead) != 1 || src.imgRead[0].Path != "/tmp/shot.png" {
		t.Fatalf("read %+v", src.imgRead)
	}
	if err := tt.Click("shot.png"); err != nil {
		t.Fatal(err)
	}
	if !p.open {
		t.Error("a tap did not open the picture")
	}
	if got := picturesOfTurn(TraceBlock{Prompt: "x", File: "f.jsonl", Images: []TraceImage{{UUID: "u", I: 0, N: intPtr(2)}}}, "tid"); len(got) != 1 || got[0].Label != "Image #2" || got[0].Key != "block:tid:f.jsonl:u:0" {
		t.Errorf("pasted %+v", got)
	}
}

func intPtr(v int) *int { return &v }

func TestAgentArtifactsAndSecret(t *testing.T) {
	s, src, pump, cancel := deepStore(t)
	defer cancel()
	tt := ui.NewTester(s.View, 1180, 760)
	s.openFull("rr-checker")
	tt.Frame()
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	for _, want := range []string{"ARTIFACTS", "3", "Release notes"} {
		if !tt.HasText(want) {
			t.Errorf("column: missing %q in %q", want, tt.Texts())
		}
	}
	writePNG(t, "../parity/out/full-artifacts.png", tt.Image())
	must(tt.Click("Hide the artifacts"))
	tt.Frame()
	if tt.HasText("Release notes") {
		t.Error("hidden artifacts still show")
	}
	must(tt.Click("Show the artifacts"))
	must(tt.Click("New note for Checker"))
	pump("the note", func() bool {
		tt.Frame()
		src.mu.Lock()
		defer src.mu.Unlock()
		return len(src.wired) == 1 && s.deep.arts.making == ""
	})
	src.mu.Lock()
	added, wired := append([]map[string]any(nil), src.added...), append([][2]string(nil), src.wired...)
	src.mu.Unlock()
	if n := added[0]; n["kind"] != "note" || n["name"] != "Checker note" || wired[0][0] != "rr-checker" || wired[0][1] != n["id"] {
		t.Errorf("made %+v wired %+v", n, wired)
	}
	must(tt.Click("New secret for Checker"))
	must(tt.Click("The secret's name"))
	tt.Type("DeepSeek key")
	tt.Frame()
	if !tt.HasText("agents read it as deepseek-key") {
		t.Errorf("hint: %q", tt.Texts())
	}
	must(tt.Click("MAKE"))
	pump("the secret", func() bool {
		tt.Frame()
		src.mu.Lock()
		defer src.mu.Unlock()
		return len(src.wired) == 2 && s.deep.arts.making == ""
	})
	src.mu.Lock()
	added = append([]map[string]any(nil), src.added...)
	src.mu.Unlock()
	if n := added[1]; n["content"] != "🔒 deepseek-key\n" || n["name"] != "deepseek-key" || n["customName"] != "deepseek-key" {
		t.Errorf("secret %+v", n)
	}
	if s.deep.arts.secretOpen {
		t.Error("the box stayed open after MAKE")
	}
}

func TestShellRunningPanel(t *testing.T) {
	s, _, pump, cancel := deepStore(t)
	defer cancel()
	tt := ui.NewTester(s.View, 430, 860)
	s.openFull("rr-checker")
	pump("the transcript", func() bool { tt.Frame(); return s.chat != nil && s.chat.loaded })
	s.deep.watch.mons["rr-checker"] = []MonitorInfo{{ID: "b7shell", Kind: "shell", Description: "Build the console", StartedAt: float64(time.Now().UnixMilli() - 22_000)}}
	tt.Frame()
	if err := tt.Click("Background activity"); err != nil {
		t.Fatal(err)
	}
	tt.Frame()
	for _, text := range []string{"SHELL RUNNING · 1", "Build the console", "22s"} {
		if !tt.HasText(text) {
			t.Errorf("missing %q in %q", text, tt.Texts())
		}
	}
	// A phone's header holds the way back: the floating "‹ agents" pill would cover CHAT (Test Line, 0.7.16).
	if slices.Contains(tt.Texts(), "agents") {
		t.Errorf("the floating back pill is drawn at phone width: %q", tt.Texts())
	}
	tap := func(x, y float32) {
		tt.FingerDown(x, y)
		tt.FingerUp(x, y)
		tt.Frame()
	}
	// A tap on the word that opened it closes it, and does not open it again.
	word, ok := tt.Find("Background activity")
	if !ok {
		t.Fatal("no state word")
	}
	tap(word.X+word.W/2, word.Y+word.H/2)
	if s.deep.watchOn {
		t.Error("a tap on the state word left the panel open")
	}
	// A tap outside the panel closes it (Test Line, 0.7.16: only × and Esc did).
	tap(word.X+word.W/2, word.Y+word.H/2)
	if !s.deep.watchOn {
		t.Fatal("the state word did not open the panel again")
	}
	tap(120, 700)
	if s.deep.watchOn || tt.HasText("Build the console") {
		t.Error("a tap outside left the panel open")
	}
	tap(word.X+word.W/2, word.Y+word.H/2)
	delete(s.deep.watch.mons, "rr-checker")
	tt.Frame()
	if tt.HasText("Build the console") || s.deep.watchOn {
		t.Error("the panel stayed open after the shell finished")
	}
}

func TestMonitorsAndSubagentCard(t *testing.T) {
	s, _, pump, cancel := deepStore(t)
	defer cancel()
	tt := ui.NewTester(s.View, 1180, 760)
	s.openFull("rr-reviewer")
	pump("the transcript", func() bool { tt.Frame(); return s.chat != nil && s.chat.loaded })
	tt.Frame()
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	must(tt.Click("What is it watching?"))
	tt.Frame()
	for _, want := range []string{"MONITORING · 1", "Watch CI for the release branch", "build 412 green", "6m 38s · 2 events · ends in 53m 22s",
		"Also parked on 1 subagent", "Explore", "Read src/api.ts", "Watching: its events wake the agent. Nothing here acts on it."} {
		if !tt.HasText(want) && !(strings.HasPrefix(want, "6m") && tt.HasText("2 events")) {
			t.Errorf("monitors: missing %q in %q", want, tt.Texts())
		}
	}
	writePNG(t, "../parity/out/full-monitors.png", tt.Image())
	tt.Key(0, ui.KeyEscape)
	tt.Frame()
	if s.deep.watchOn {
		t.Error("Esc did not close the monitors")
	}
	// The subagent's bead, after its agent's pip: its card, read-only.
	must(tt.Click("Explore"))
	pump("its transcript", func() bool {
		tt.Frame()
		return s.deep.subPick != nil && s.deep.subPick.chat != nil && s.deep.subPick.chat.block != nil
	})
	tt.Frame()
	for _, want := range []string{"Back to Reviewer", "Explore", "RUNNING", "↓260.6K", "READ-ONLY", "Look around the API", "Found three callers.",
		"Still working. Read-only: the box below talks to Reviewer."} {
		if !tt.HasText(want) {
			t.Errorf("sub card: missing %q in %q", want, tt.Texts())
		}
	}
	writePNG(t, "../parity/out/full-subagent.png", tt.Image())
	must(tt.Click("Back to Reviewer"))
	tt.Frame()
	if s.deep.subPick != nil || !tt.HasText("What is it watching?") {
		t.Errorf("back: pick %+v", s.deep.subPick)
	}
}
