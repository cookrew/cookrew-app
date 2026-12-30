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

// The shell's flows (M16) on a fake desktop: the ⋯ menu's switches, the
// toasts, the moved door, the old login, the crash panel, and the wall's keys,
// swipe and landing.

type shellFake struct {
	source.Source
	mu        sync.Mutex
	calls     []string
	telemetry source.TelemetryStatus
	takeBack  bool
}

// BrowserStill: a card in the feed asks for its picture; there is none, and no source under this double.
func (f *shellFake) BrowserStill(context.Context, string) ([]byte, error) { return nil, nil }

func (f *shellFake) note(s string) {
	f.mu.Lock()
	f.calls = append(f.calls, s)
	f.mu.Unlock()
}

func (f *shellFake) seen() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string(nil), f.calls...)
}

func (f *shellFake) LaunchStatus(context.Context) (*source.LaunchStatus, error) { return nil, nil }
func (f *shellFake) SaveLaunch(context.Context, source.LaunchChoices) (*source.LaunchStatus, error) {
	return nil, nil
}
func (f *shellFake) UpdateStatus(context.Context) (json.RawMessage, error) {
	return json.RawMessage(`{"on":true,"auto":false,"install":"page","available":{"version":"1.2.3","url":"https://github.com/cookrew/cookrew-app/releases/tag/v1.2.3"}}`), nil
}
func (f *shellFake) SetUpdateCheck(_ context.Context, on bool) error {
	f.note("update:set " + map[bool]string{true: "on", false: "off"}[on])
	return nil
}
func (f *shellFake) OpenExternal(_ context.Context, url string) error {
	f.note("open " + url)
	return nil
}
func (f *shellFake) TelemetryStatus(context.Context) (*source.TelemetryStatus, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	st := f.telemetry
	return &st, nil
}
func (f *shellFake) SetTelemetry(_ context.Context, on bool) (*source.TelemetryStatus, error) {
	f.mu.Lock()
	f.telemetry.On = on
	st := f.telemetry
	f.calls = append(f.calls, "telemetry:set")
	f.mu.Unlock()
	return &st, nil
}
func (f *shellFake) NotificationsOn(context.Context) (*bool, error) { on := true; return &on, nil }
func (f *shellFake) SetNotifications(context.Context, bool) error   { f.note("notify:set"); return nil }
func (f *shellFake) DoorsMoved(context.Context) ([]source.MovedDoor, error) {
	return []source.MovedDoor{{Slug: "alpha", Team: "alpha", By: "Mac Studio"}}, nil
}
func (f *shellFake) TakeBackDoor(context.Context, string) (bool, error) {
	f.note("take-back")
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.takeBack, nil
}
func (f *shellFake) ClearMovedDoor(_ context.Context, slug string) error {
	f.note("clear " + slug)
	return nil
}
func (f *shellFake) SwitchWorkspace(_ context.Context, id string) (json.RawMessage, error) {
	f.note("switch " + id)
	return json.RawMessage(`{"name":"Docs Site","dir":"~/docs-site","nodes":[],"connections":[]}`), nil
}
func (f *shellFake) Workspace(context.Context) (json.RawMessage, error) {
	return json.RawMessage(`{"name":"Docs Site","dir":"~/docs-site","nodes":[],"connections":[]}`), nil
}
func (f *shellFake) Workspaces(context.Context) (json.RawMessage, error) {
	return json.RawMessage(`{"workspaces":[],"activeId":"docs"}`), nil
}
func (f *shellFake) TerminalSession(context.Context) (*source.TerminalSession, error) {
	pid, started, login, busy := 4242.0, 1764500000000.0, 1764553074000.0, 2.0
	return &source.TerminalSession{Stale: true, ServerPid: &pid, ServerStartedAt: &started, LoginAt: &login, Recovery: "waiting", Busy: &busy}, nil
}
func (f *shellFake) TerminalRestart(ctx context.Context) (*source.TerminalSession, error) {
	f.note("terminals:restart")
	st, _ := f.TerminalSession(ctx)
	st.Recovery, st.Busy = "restarting", nil
	return st, nil
}

// shellTester runs the store's shell on the fake and pumps its updates.
func shellTester(t *testing.T) (*Store, *shellFake, *ui.Tester, func(func() bool)) {
	fx := loadFixture(t)
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	updates := make(chan func(), 64)
	src := &shellFake{}
	s := &Store{Machines: fx.Machines, Skin: "ink", Link: "live", stop: StopAgents, src: src, ctx: ctx, update: func(fn func()) { updates <- fn }}
	var canvas Workspace
	json.Unmarshal(fx.Canvas, &canvas)
	s.Workspace = &canvas
	s.List = WorkspaceList{ActiveID: "demo-ws", Workspaces: []WorkspaceMeta{
		{ID: "demo-ws", Name: "Release Room", Icon: "🗂", Dir: "~"},
		{ID: "docs", Name: "Docs Site", Icon: "🗂", Dir: "~/docs-site"},
		{ID: "side", Name: "Side 发布", Icon: "🚀", Dir: "~/side"},
	}}
	go s.runShell(ctx, true)
	tt := ui.NewTester(s.View, 1180, 760)
	wait := func(cond func() bool) {
		t.Helper()
		deadline := time.After(5 * time.Second)
		for {
			tt.Frame()
			if cond() {
				return
			}
			select {
			case fn := <-updates:
				fn()
			case <-time.After(20 * time.Millisecond):
			case <-deadline:
				t.Fatalf("never: %q", tt.Texts())
			}
		}
	}
	return s, src, tt, wait
}

func TestShellMoreMenu(t *testing.T) {
	s, src, tt, wait := shellTester(t)
	wait(func() bool {
		return s.shell.update != nil && s.shell.telemetry != nil && s.shell.notifyKnown && s.shell.session != nil && len(s.shell.doors) > 0
	})
	// The notices stand over the menu's corner, as door-moved.css stacks them: not this test's.
	s.shell.doors, s.shell.session = nil, nil
	if got := s.moreButtonLabel(); got != "More, Cookrew 1.2.3 is available" {
		t.Fatalf("⋯ label: %q", got)
	}
	if err := tt.Click("More, Cookrew 1.2.3 is available"); err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"DOWNLOAD COOKREW 1.2.3", "Opens the release page in your browser.", "CHECK FOR UPDATES ON", "USAGE DATA OFF",
		"NOTIFICATIONS ON", "SOUNDS ON", "SKIN: PAPER…", "LAUNCH SETTINGS", "REFRESH", "0/0 WORKING"} {
		if want == "0/0 WORKING" {
			busy, total := s.moreCounts()
			want = strings.ToUpper(strings.Join([]string{itoa(busy), "/", itoa(total), " working"}, ""))
		}
		if !tt.HasText(want) {
			t.Fatalf("menu lacks %q: %q", want, tt.Texts())
		}
	}
	// The relay is sealed only, always (owner 2026-12-08): no switch to turn it off.
	if tt.HasText("RELAY: SEALED ONLY OFF") || tt.HasText("RELAY: SEALED ONLY") {
		t.Fatalf("the menu still has the sealed-only switch: %q", tt.Texts())
	}
	// No Workspaces… and no Agent light (owner 12-18).
	if tt.HasText("WORKSPACES…") || tt.HasText("AGENT LIGHT: HOVER ONLY") {
		t.Fatalf("the menu still has Workspaces… or Agent light: %q", tt.Texts())
	}
	must(t, tt.Click("Usage data off"))
	wait(func() bool { return s.shell.telemetry != nil && s.shell.telemetry.On })
	must(t, tt.Click("More, Cookrew 1.2.3 is available"))
	must(t, tt.Click("Download Cookrew 1.2.3"))
	wait(func() bool {
		return strings.Contains(strings.Join(src.seen(), "|"), "open https://github.com/cookrew/cookrew-app/releases/tag/v1.2.3")
	})
	must(t, tt.Click("More, Cookrew 1.2.3 is available"))
	must(t, tt.Click("Sounds on"))
	tt.Frame()
	if !s.shell.soundsOff || s.moreOpen {
		t.Fatalf("sounds: off %v, open %v", s.shell.soundsOff, s.moreOpen)
	}
}

func TestShellToastsAndNotices(t *testing.T) {
	s, src, tt, wait := shellTester(t)
	wait(func() bool { return len(s.shell.doors) == 1 && s.shell.session != nil })
	// The moved door: take it back fails and says so; leave it lets it go.
	if !tt.HasText("alpha moved to Mac Studio. This Mac stopped serving it.") {
		t.Fatalf("door: %q", tt.Texts())
	}
	must(t, tt.Click("TAKE IT BACK"))
	wait(func() bool {
		return tt.HasText("It did not come back — Mac Studio may be offline, or cookrew.dev unreachable.")
	})
	must(t, tt.Click("LEAVE IT"))
	wait(func() bool { return strings.Contains(strings.Join(src.seen(), "|"), "clear alpha") })
	if tt.HasText("TAKE IT BACK") {
		t.Fatal("the door card stayed")
	}
	// The old login, and LATER for this server.
	if !tt.HasText(oldLoginSentence(true, s.shell.session.ServerPid, s.shell.session.ServerStartedAt, s.shell.session.LoginAt)) {
		t.Fatalf("old login: %q", tt.Texts())
	}
	// 12-18 recovery: it waits on the agents mid-turn, and RESTART NOW does not.
	if !tt.HasText("Cookrew restarts it here once no agent is mid-turn (2 working now).") {
		t.Fatalf("recovery words: %q", tt.Texts())
	}
	must(t, tt.Click("RESTART NOW"))
	wait(func() bool { return s.shell.session.Recovery == "restarting" })
	tt.Frame()
	if !strings.Contains(strings.Join(src.seen(), "|"), "terminals:restart") || tt.HasText("RESTART NOW") ||
		!tt.HasText("Restarting it in this login now; each agent resumes its session when it is next reached.") {
		t.Fatalf("restart: %q %q", src.seen(), tt.Texts())
	}
	s.shell.session.Recovery = "waiting"
	tt.Frame()
	must(t, tt.Click("LATER"))
	tt.Frame()
	if tt.HasText("LATER") || s.shell.later != "1764500000000" {
		t.Fatalf("later: %q %q", s.shell.later, tt.Texts())
	}
	// Three recruits in one workspace within the window are one grouped toast; one elsewhere says where.
	push := func(e map[string]any) {
		b, _ := json.Marshal(e)
		if !s.shellChange(source.Change{Kind: source.EventLogged, Payload: b}) {
			t.Fatal("an event:new was not the shell's")
		}
	}
	for i := 0; i < 3; i++ {
		push(map[string]any{"type": "terminal.recruited", "entityName": "Scout", "workspaceId": "demo-ws", "workspaceName": canvasName(s)})
	}
	push(map[string]any{"type": "note.created", "entityName": "Plan 计划", "workspaceId": "side", "workspaceName": "Side 发布"})
	push(map[string]any{"type": "turn.completed", "entityName": "Quiet", "workspaceId": "demo-ws"}) // timed: never a toast
	tt.Frame()
	for _, want := range []string{"3 agents recruited", "RECRUITED", "Plan 计划 created", "in Side 发布"} {
		if !tt.HasText(want) {
			t.Fatalf("toasts lack %q: %q", want, tt.Texts())
		}
	}
	if tt.HasText("Quiet finished a turn") {
		t.Fatal("a timed event made a toast")
	}
	// Toasts age out.
	for _, x := range s.shell.toasts {
		x.lastAt -= toastDismissMS
	}
	tt.Frame()
	tt.Frame()
	if tt.HasText("3 agents recruited") {
		t.Fatal("a toast outlived its five seconds")
	}
}

func TestShellCrashPanel(t *testing.T) {
	s, _, tt, _ := shellTester(t)
	ui.Render(func(c *ui.Context) {
		ui.Box(c).Fill().Children(func() {
			s.guard(c, func() {
				ui.Column(c).Children(func() { panic("the wall fell 🧱") })
			})
		})
	}, 400, 300, 1)
	tt.Frame()
	for _, want := range []string{"Cookrew hit an error", "the wall fell 🧱", "It has been recorded on the Mac. Reloading usually brings Cookrew back."} {
		if !tt.HasText(want) {
			t.Fatalf("crash panel lacks %q: %q", want, tt.Texts())
		}
	}
	must(t, tt.Click("Try again"))
	tt.Frame()
	if tt.HasText("Cookrew hit an error") {
		t.Fatal("Try again kept the panel")
	}
	s.shell.crash = &crashState{message: "again"}
	s.moreOpen = true
	tt.Frame()
	must(t, tt.Click("Reload"))
	tt.Frame()
	if s.shell.crash != nil || s.moreOpen || s.stop != StopAgents {
		t.Fatalf("reload: crash %v, more %v, stop %v", s.shell.crash, s.moreOpen, s.stop)
	}
}

func TestWallKeysSwipeAndLanding(t *testing.T) {
	s, src, tt, _ := shellTester(t)
	s.openWorkspaceWall()
	tt.Frame()
	// Recency: the live one first, then the list's order; it opens on the previous one.
	picked := func() string { return s.wall.screens[stepPick(s.wall.pick, len(s.wall.screens), 0)].ID }
	if picked() != "docs" || !tt.HasText("🗂 DOCS SITE") || !tt.HasText("PICK ·") {
		t.Fatalf("opened on %q: %q", picked(), tt.Texts())
	}
	tt.Key(0, ui.KeyRight)
	tt.Frame()
	if picked() != "side" || !tt.HasText("🚀 SIDE 发布") {
		t.Fatalf("→: %q", picked())
	}
	tt.Key(0, ui.KeyRight)
	tt.Key(0, ui.KeyRight)
	tt.Frame()
	if picked() != "demo-ws" { // past NEW it wraps
		t.Fatalf("wrap: %q", picked())
	}
	// A swipe left across the screens pans the row; its release is no tap.
	tt.Press(700, 300)
	for x := float32(700); x >= 380; x -= 40 {
		tt.Move(x, 300)
		tt.Frame()
	}
	tt.Release(380, 300)
	tt.Frame()
	if picked() == "demo-ws" {
		t.Fatalf("the swipe did not pan: still %q", picked())
	}
	if s.wall.leaving != "" {
		t.Fatal("a swipe's release opened a workspace")
	}
	// Enter: the screen squares up and lands; the wall goes.
	for picked() != "docs" {
		tt.Key(0, ui.KeyLeft)
		tt.Frame()
	}
	tt.Key(0, ui.KeyEnter)
	tt.Frame()
	// Under -race a frame can outlast the whole handoff (140 + 300 + 130 ms), so the wall may
	// already be gone by this frame: either way it must be landing or landed, never left open.
	if s.wall != nil && s.wall.leaving != "docs" {
		t.Fatalf("Enter did not start the landing: %+v", s.wall)
	}
	deadline := time.Now().Add(5 * time.Second)
	for s.wall != nil && time.Now().Before(deadline) {
		time.Sleep(30 * time.Millisecond)
		tt.Frame()
	}
	if s.wall != nil {
		t.Fatal("the wall never closed after landing")
	}
	waitFor(t, func() bool { return strings.Contains(strings.Join(src.seen(), "|"), "switch docs") })
}

func must(t *testing.T, err error) { //nolint
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

func waitFor(t *testing.T, cond func() bool) {
	t.Helper()
	for end := time.Now().Add(3 * time.Second); !cond(); time.Sleep(20 * time.Millisecond) {
		if time.Now().After(end) {
			t.Fatal("never")
		}
	}
}

func canvasName(s *Store) string {
	if s.Workspace == nil {
		return ""
	}
	return s.Workspace.Name
}
