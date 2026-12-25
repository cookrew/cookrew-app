package app

import (
	"context"
	"encoding/json"
	"sync"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

type firstSource struct {
	*accountSource
	mu       sync.Mutex
	stage    string
	advanced []string
	created  []map[string]any
	lines    []string
}

func (f *firstSource) FirstRunRead(context.Context) (string, error) { return f.stage, nil }
func (f *firstSource) FirstRunAdvance(_ context.Context, to string) (string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.advanced = append(f.advanced, to)
	return to, nil
}
func (f *firstSource) FirstRunPreflight(context.Context) (json.RawMessage, error) {
	return json.RawMessage(`[
	 {"id":"claude","name":"Claude Code","does":"Runs your agent. You need one of these.","state":"found","optional":false,"note":null,"fix":null},
	 {"id":"codex","name":"Codex","does":"Runs your agent. You need one of these.","state":"missing","optional":false,"note":null,"fix":{"label":"Install","line":"npm i -g @openai/codex"}},
	 {"id":"chrome","name":"Chrome","does":"Lets agents open and use web pages.","state":"found","optional":true,"note":null,"fix":null}]`), nil
}
func (f *firstSource) FirstRunTask(context.Context) (json.RawMessage, error) {
	return json.RawMessage(`null`), nil
}
func (f *firstSource) FirstRunDiscard(context.Context) error { return nil }
func (f *firstSource) FirstRunCanStart(context.Context, string) (string, error) {
	return "", nil
}
func (f *firstSource) SetupLineStart(_ context.Context, id, line string, enter, fresh bool) (source.SetupStart, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.lines = append(f.lines, id+" "+line)
	run := "r1"
	return source.SetupStart{OK: true, RunID: &run}, nil
}
func (f *firstSource) SetupLineNow(context.Context, string, string) (*source.SetupNow, error) {
	code := 0
	return &source.SetupNow{State: "ended", Code: &code}, nil
}
func (f *firstSource) CreateTerminal(_ context.Context, opts map[string]any) (json.RawMessage, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.created = append(f.created, opts)
	return json.RawMessage(`{"id":"new-agent"}`), nil
}
func (f *firstSource) AddNode(context.Context, map[string]any) (json.RawMessage, error) {
	return json.RawMessage(`{}`), nil
}

func TestFirstRunFlow(t *testing.T) {
	src := &firstSource{accountSource: &accountSource{fx: loadFixture(t)}, stage: "preflight"}
	ctx, cancel := context.WithTimeout(context.Background(), testSlow*8*time.Second)
	defer cancel()
	updates := make(chan func(), 64)
	s := &Store{stop: StopWorkspaces}
	s.Run(ctx, src, func(fn func()) { updates <- fn })
	tt := ui.NewTester(s.View, 1180, 760)
	poll := func(what string, ready func() bool) {
		t.Helper()
		for {
			tt.Frame()
			if ready() {
				return
			}
			select {
			case fn := <-updates:
				fn()
			case <-time.After(20 * time.Millisecond):
			case <-ctx.Done():
				t.Fatalf("%s: %q", what, tt.Texts())
			}
		}
	}
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	poll("the check", func() bool { return tt.HasText("Let’s check this computer") && tt.HasText("Not found") })
	must(tt.Click("Install: Codex"))
	poll("the line", func() bool { src.mu.Lock(); defer src.mu.Unlock(); return len(src.lines) == 1 })
	src.mu.Lock()
	if len(src.created) != 1 || src.created[0]["name"] != "Setup" || src.created[0]["preset"] != "Shell" {
		t.Fatalf("setup card %v", src.created)
	}
	src.created = nil
	src.mu.Unlock()
	poll("the line ends", func() bool { return s.setupRun != nil && !s.setupRun.running })
	tt.Scroll(590, 680, 0, 600)
	tt.Frame()
	must(tt.Click("Continue"))
	poll("the task", func() bool { return tt.HasText("What should your agent do?") })
	must(tt.Click(exampleTasks[0]))
	tt.Frame()
	must(tt.Click("Start"))
	poll("the agent", func() bool { src.mu.Lock(); defer src.mu.Unlock(); return len(src.created) == 1 })
	src.mu.Lock()
	got := src.created[0]
	adv := append([]string(nil), src.advanced...)
	src.mu.Unlock()
	if got["name"] != "Folder Tour" || got["preset"] != "Claude Code" || got["prompt"] != exampleTasks[0] || got["patient"] != true || got["orch"] != true {
		t.Fatalf("agent %v", got)
	}
	if len(adv) != 1 || adv[0] != "task" {
		t.Fatalf("advanced %v", adv)
	}
	// main says the task is held: the wait.
	s.applyFirstRun(json.RawMessage(`{"stage":"task","task":{"state":"holding","id":"new-agent","words":"x","harness":"Claude Code","wait":"starting"}}`))
	tt.Frame()
	if !tt.HasText("Claude Code is starting") {
		t.Fatalf("wait: %q", tt.Texts())
	}
	s.applyFirstRun(json.RawMessage(`{"stage":"phone","task":null}`))
	tt.Frame()
	if tt.HasText("What should your agent do?") || !tt.HasText("RELEASE ROOM") && !tt.HasText("Release Room") {
		t.Fatalf("after: %q", tt.Texts())
	}
}

func (f *firstSource) PairingURL(context.Context) (*source.PairingHandout, error) {
	return &source.PairingHandout{URL: "https://console.cookrew.dev/d/0f3c9a1e", Via: "console", DesktopName: "Studio Mac", DeviceID: "0f3c9a1e77b2"}, nil
}

// The first task's turn ends well: after it settles, the card, then the QR.
func TestFirstRunHints(t *testing.T) {
	src := &firstSource{accountSource: &accountSource{fx: loadFixture(t)}, stage: "task"}
	ctx, cancel := context.WithTimeout(context.Background(), testSlow*10*time.Second)
	defer cancel()
	updates := make(chan func(), 64)
	s := &Store{stop: StopWorkspaces}
	s.Run(ctx, src, func(fn func()) { updates <- fn })
	tt := ui.NewTester(s.View, 1180, 760)
	poll := func(what string, ready func() bool) {
		t.Helper()
		for {
			tt.Frame()
			if ready() {
				return
			}
			select {
			case fn := <-updates:
				fn()
			case <-time.After(20 * time.Millisecond):
			case <-ctx.Done():
				t.Fatalf("%s: %q", what, tt.Texts())
			}
		}
	}
	poll("the task", func() bool { return tt.HasText("What should your agent do?") })
	s.applyFirstRun(json.RawMessage(`{"stage":"task","task":{"state":"sent","id":"new-agent","words":"x","harness":"Claude Code"}}`))
	reply := "Done: the folder holds a Go app."
	s.putActivity(Activity{TerminalID: "new-agent", Agent: true, Phase: "thinking", TurnCount: 0})
	s.putActivity(Activity{TerminalID: "new-agent", Agent: true, Phase: "replied", TurnCount: 1, Reply: &reply})
	poll("the card", func() bool { return tt.HasText("Your agent finished its first task") })
	src.mu.Lock()
	adv := append([]string(nil), src.advanced...)
	src.mu.Unlock()
	if len(adv) == 0 || adv[len(adv)-1] != "second" {
		t.Fatalf("advanced %v", adv)
	}
	if err := tt.Click("Show the QR code"); err != nil {
		t.Fatal(err)
	}
	poll("the QR", func() bool { _, ok := tt.Find("Pairing URL"); return ok })
	if !tt.HasText("Studio Mac · id 0f3c9a1e…") {
		t.Fatalf("sheet %q", tt.Texts())
	}
	tt.Key(0, ui.KeyEscape)
	tt.Frame()
	if s.hints.pairing {
		t.Fatal("Esc left the sheet")
	}
	// A refused turn is not a done one.
	bad := "API Error: 529 overloaded"
	if !turnFailed(Activity{Reply: &bad}) || turnFailed(Activity{Reply: &reply}) {
		t.Fatal("turnFailed")
	}
}

type remoteFirst struct {
	*firstSource
	switched []bool
	opened   []string
	restarts int
}

func (r *remoteFirst) RemoteAccess(context.Context) (*source.RemoteAccess, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	a := &source.RemoteAccess{State: source.RemoteState{ID: "needs-restart", Platform: "darwin", Build: source.RemoteBuild{SettingsName: "Cookrew", Restart: "self", Agents: "keep"}}}
	a.Control.Available = true
	a.Control.SwitchOn = len(r.switched) > 0 && r.switched[len(r.switched)-1]
	return a, nil
}
func (r *remoteFirst) SetRemoteSwitch(_ context.Context, on bool) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.switched = append(r.switched, on)
	return nil
}
func (r *remoteFirst) OpenScreenSettings(_ context.Context, pane string) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.opened = append(r.opened, pane)
	return nil
}
func (r *remoteFirst) RemoteRestart(context.Context) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.restarts++
	return nil
}

func TestFirstRunRemoteRows(t *testing.T) {
	src := &remoteFirst{firstSource: &firstSource{accountSource: &accountSource{fx: loadFixture(t)}, stage: "preflight"}}
	ctx, cancel := context.WithTimeout(context.Background(), testSlow*8*time.Second)
	defer cancel()
	updates := make(chan func(), 64)
	s := &Store{stop: StopWorkspaces}
	s.Run(ctx, src, func(fn func()) { updates <- fn })
	tt := ui.NewTester(s.View, 1180, 1600)
	poll := func(what string, ready func() bool) {
		t.Helper()
		for {
			tt.Frame()
			if ready() {
				return
			}
			select {
			case fn := <-updates:
				fn()
			case <-time.After(20 * time.Millisecond):
			case <-ctx.Done():
				t.Fatalf("%s: %q", what, tt.Texts())
			}
		}
	}
	poll("the rows", func() bool { return tt.HasText("Use this computer from your phone?") && tt.HasText("Restart needed") })
	if err := tt.Click("Allow: Accessibility"); err != nil {
		t.Fatal(err)
	}
	poll("settings", func() bool {
		src.mu.Lock()
		defer src.mu.Unlock()
		return len(src.opened) == 1 && src.opened[0] == "accessibility"
	})
	poll("idle", func() bool { return !s.remote.busy })
	if err := tt.Click("Turn on: Allow remote desktop"); err != nil {
		t.Fatal(err)
	}
	poll("the switch", func() bool { return tt.HasText("Turn off") })
	if err := tt.Click("Restart Cookrew: Screen & System Audio Recording"); err != nil {
		t.Fatal(err)
	}
	poll("the question", func() bool { return tt.HasText("Restart Cookrew?") })
	if !tt.HasText(agentsStay) {
		t.Fatalf("restart words %q", tt.Texts())
	}
	tt.Key(0, ui.KeyEscape)
	tt.Frame()
	src.mu.Lock()
	defer src.mu.Unlock()
	if src.restarts != 0 || s.remote.confirm {
		t.Fatal("Esc restarted")
	}
}
