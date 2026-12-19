package app

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/console"
	"github.com/egoist/mygo/ui"
)

func TestConsolePromptWords(t *testing.T) {
	ms := searchFixture()
	ms = append(ms, Machine{ID: "m3", Name: "Sandbox", Online: true, Snapshot: &FleetSnapshot{Workspaces: []FleetWorkspace{{ID: "w9", Name: "Cookrew"}}}})
	spots := consolePromptSpots(ms)
	var keys []string
	for _, s := range spots {
		keys = append(keys, s.key)
	}
	// Old box says something instead of its screen: it gives no place.
	if strings.Join(keys, ",") != "m1|w1,m1|w2,m3|w9" {
		t.Fatalf("spots %v", keys)
	}
	if s := consoleSpotOf(spots, "", ""); s == nil || s.key != "m1|w1" {
		t.Fatalf("first drawn: %+v", s)
	}
	if s := consoleSpotOf(spots, "", "m1|w2"); s.key != "m1|w2" {
		t.Fatalf("near: %+v", s)
	}
	if s := consoleSpotOf(spots, "m3|w9", "m1|w2"); s.key != "m3|w9" {
		t.Fatalf("chosen wins: %+v", s)
	}
	if s := consoleSpotOf(spots, "gone|x", ""); s.key != "m1|w1" {
		t.Fatalf("a choice no longer drawn: %+v", s)
	}
	if consoleSpotOf(nil, "", "") != nil {
		t.Fatal("no machine, no place")
	}
	if !consoleNameTwice(spots, spots[0]) || consoleNameTwice(spots, spots[1]) {
		t.Fatal("Cookrew is on two machines, Site on one")
	}

	spot := spots[0]
	for _, c := range []struct {
		a    console.MachineAnswer
		want string
		bad  bool
	}{
		{console.MachineAnswer{Status: 200}, "New agent started in Cookrew on Studio.", false},
		{console.MachineAnswer{}, "No answer from Studio: the agent may not have started. Look on its screen before sending again.", true},
		{console.MachineAnswer{Status: 400, Body: json.RawMessage(`{"error":"No such preset"}`)}, "Studio did not start it: No such preset", true},
		{console.MachineAnswer{Status: 500, Body: json.RawMessage(`nope`)}, "Studio did not start it. Try again.", true},
	} {
		if got, bad := consoleMadeLine(c.a, spot); got != c.want || bad != c.bad {
			t.Errorf("made %d: %q %v", c.a.Status, got, bad)
		}
	}

	route, body, ok := consoleNewAgentCall("w1", "  Ship it ", "Codex", " ship it now ")
	if !ok || route != "api/terminals?seat=w1" {
		t.Fatalf("call %q %v", route, ok)
	}
	var sent map[string]any
	_ = json.Unmarshal(body, &sent)
	if sent["name"] != "Ship it" || sent["preset"] != "Codex" || sent["prompt"] != "ship it now" || sent["autoName"] != true || sent["orch"] != false {
		t.Fatalf("body %s", body)
	}
	for _, bad := range [][4]string{{"w 1", "n", "p", "x"}, {"w1", "", "p", "x"}, {"w1", "n", "", "x"}, {"w1", "n", "p", "  "}, {"w1", "n", strings.Repeat("p", 81), "x"}, {"w1", "n", "p", strings.Repeat("x", consolePromptMax+1)}} {
		if _, _, ok := consoleNewAgentCall(bad[0], bad[1], bad[2], bad[3]); ok {
			t.Errorf("made a call of %q", bad)
		}
	}
	if got := consolePresetNames([]byte(`[{"name":"Claude Code"},{"name":"Shell"},{"name":"Claude Code"},{"x":1},{"name":""}]`)); strings.Join(got, ",") != "Claude Code,Shell" {
		t.Fatalf("preset names %v", got)
	}
	if consolePresetNames([]byte(`{"name":"x"}`)) != nil {
		t.Fatal("not a list")
	}

	kept := &console.MemKV{}
	if got := lastHarness(kept, []string{"Codex", "Claude Code"}); got != "Claude Code" {
		t.Fatalf("fallback %q", got)
	}
	if got := lastHarness(kept, []string{"Codex", "Gemini"}); got != "Codex" {
		t.Fatalf("first %q", got)
	}
	rememberHarness(kept, "Gemini")
	rememberHarness(kept, shellPreset)
	if got := lastHarness(kept, []string{"Codex", "Gemini"}); got != "Gemini" {
		t.Fatalf("remembered %q", got)
	}
}

// TestConsolePromptBox drives the Devices level's box as ConsolePrompt.tsx works it: it names
// where a new agent goes, offers that machine's harnesses, and Enter makes the agent there
// through the relay, with the words as its first task.
func TestConsolePromptBox(t *testing.T) {
	presets := []any{map[string]any{"name": "Claude Code"}, map[string]any{"name": "Codex"}, map[string]any{"name": "Shell"}}
	p, reg := liveConsole(t, toolsFleet, map[string]any{"presets": presets})
	p.until(t, "the box", func() bool {
		return p.tt.HasText("New agent in Cookrew…") && p.tt.HasText("＋ Claude Code ▾")
	})
	if p.tt.HasText("Shell") {
		t.Fatalf("the bare shell is offered: %q", p.tt.Texts())
	}
	// The harness chip: that machine's presets, Codex picked.
	p.click(t, "Harness: Claude Code")
	p.click(t, "Codex")
	if !p.tt.HasText("＋ Codex ▾") {
		t.Fatalf("Codex not picked: %q", p.tt.Texts())
	}
	// The words, and Enter.
	if err := p.tt.Click("New agent in Cookrew…"); err != nil {
		t.Fatal(err)
	}
	p.tt.Type("fix the login page")
	p.settle()
	p.tt.Key(0, ui.KeyEnter)
	p.until(t, "the agent made", func() bool { return p.tt.HasText("New agent started in Cookrew on Studio.") })
	if p.app.prompt.words != "" {
		t.Fatalf("the words stayed: %q", p.app.prompt.words)
	}
	if got, _ := p.app.C.Kept.Get(harnessKey); got != "Codex" {
		t.Fatalf("the harness kept: %q", got)
	}
	reg.Mu.Lock()
	relayed := strings.Join(reg.Relayed, " ")
	reg.Mu.Unlock()
	if !strings.Contains(relayed, "api/terminals?seat=w1") || !strings.Contains(relayed, "api/presets") {
		t.Fatalf("relayed %s", relayed)
	}
	res, err := http.Get(reg.Macs[toolsMac] + "/__log")
	if err != nil {
		t.Fatal(err)
	}
	var log []struct {
		Path string         `json:"path"`
		Seat string         `json:"seat"`
		Body map[string]any `json:"body"`
	}
	_ = json.NewDecoder(res.Body).Decode(&log)
	res.Body.Close()
	made := 0
	for _, l := range log {
		if l.Path == "/api/terminals" && l.Body != nil {
			made++
			if l.Seat != "w1" || l.Body["preset"] != "Codex" || l.Body["prompt"] != "fix the login page" || l.Body["name"] == "" || l.Body["autoName"] != true {
				t.Fatalf("made %+v", l)
			}
		}
	}
	if made != 1 {
		t.Fatalf("%d agents made", made)
	}
	// Esc in an empty box folds it into its face; the face opens it again.
	if err := p.tt.Click("New agent in Cookrew…"); err != nil {
		t.Fatal(err)
	}
	p.tt.Key(0, ui.KeyEscape)
	p.settle()
	if p.app.prompt.open || p.tt.HasText("New agent in Cookrew…") {
		t.Fatalf("Esc did not fold the box: %q", p.tt.Texts())
	}
	p.click(t, "New agent")
	if !p.app.prompt.open || !p.tt.HasText("New agent in Cookrew…") {
		t.Fatalf("the face did not open the box: %q", p.tt.Texts())
	}
}

// TestConsolePromptRefused: a machine's refusal is said, in its own words, and the words stay.
func TestConsolePromptRefused(t *testing.T) {
	presets := []any{map[string]any{"name": "Claude Code"}}
	p, _ := liveConsole(t, toolsFleet, map[string]any{"presets": presets, "refuseTerminals": "No room for another agent"})
	p.until(t, "the box", func() bool { return p.tt.HasText("＋ Claude Code ▾") })
	if err := p.tt.Click("New agent in Cookrew…"); err != nil {
		t.Fatal(err)
	}
	p.tt.Type("one more")
	p.settle()
	p.click(t, "Send")
	p.until(t, "the refusal", func() bool { return p.tt.HasText("Studio did not start it: No room for another agent") })
	if p.app.prompt.words != "one more" {
		t.Fatalf("the words went: %q", p.app.prompt.words)
	}
}

// TestConsolePromptNoMachine: nothing read, nowhere to make an agent: the box says so and takes nothing.
func TestConsolePromptNoMachine(t *testing.T) {
	a := NewConsoleApp(console.New(console.Platform{Config: console.Config{APIOrigin: "http://127.0.0.1:1", AuthOrigin: "http://127.0.0.1:2"},
		Kept: &console.MemKV{}, Pending: &console.MemKV{}, Devices: &console.MemDevices{}, Router: console.NewMemRouter(console.DevicesRoute)}))
	a.update = func(fn func()) { fn() }
	tt := ui.NewTester(func(c *ui.Context) {
		RegisterFonts()
		k := a.consoleInk(false)
		ui.Box(c).Fill().Children(func() { a.promptBox(c, k, 1180, nil) })
	}, 1180, 760)
	if !tt.HasText("No machine to start an agent on yet") {
		t.Fatalf("%q", tt.Texts())
	}
}
