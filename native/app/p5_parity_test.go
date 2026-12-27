package app

import (
	"context"
	"encoding/json"
	"image"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// P5's parity: the routing sheets (agents, Magpie, launch settings with the
// account's computers) and the first run's own screens (the tool check, the
// own-endpoint rows, the Setup line's live screen), against the renderer.
// The references are parity/ref/p5-<name>.png, shot by parity/ref-p5.mjs from
// parity/ref-p5-shots.mjs — the same data these tests hand the Go side.
//
//	go test ./app -run P5Parity -v

// p5Store is the reference page's stage under its header: the fixture's cast
// and the demo's workspaces. settle applies what the loaders found.
func p5Store(t *testing.T) (*Store, func()) {
	t.Helper()
	fx := loadFixture(t)
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	updates := make(chan func(), 256)
	s := &Store{Machines: fx.Machines, Skin: "ink", stop: StopAgents, src: p2DeskSource{accountSource: &accountSource{fx: fx}}, ctx: ctx,
		update: func(fn func()) { updates <- fn }}
	for _, a := range fx.Activity {
		s.putActivity(a)
	}
	var canvas Workspace
	json.Unmarshal(fx.Canvas, &canvas)
	s.Workspace = &canvas
	settle := func() {
		for len(updates) > 0 {
			(<-updates)()
		}
	}
	return s, settle
}

// p5Shot renders the store at the reference's size and holds a crop — the part
// this port drew — to the budget.
func p5Shot(t *testing.T, name string, s *Store, w, h int, crop image.Rectangle, budget, offBudget float64) {
	t.Helper()
	out := filepath.Join("..", "parity", "out")
	os.MkdirAll(out, 0o755)
	ui.Render(s.View, w, h, 1)
	got := ui.Render(s.View, w, h, 1)
	writePNG(t, filepath.Join(out, "p5-"+name+".png"), got)
	parityOnMac(t)
	ref, err := readPNG(filepath.Join("..", "parity", "ref", "p5-"+name+".png"))
	if err != nil {
		t.Fatalf("%s: no reference (%v); run parity/ref-p5.mjs %s", name, err, name)
	}
	sub := func(img image.Image) image.Image {
		return img.(interface {
			SubImage(image.Rectangle) image.Image
		}).SubImage(crop)
	}
	mean, off, diff := compare(sub(got), sub(ref))
	writePNG(t, filepath.Join(out, "p5-"+name+"-diff.png"), diff)
	t.Logf("%-10s %v mean |Δ| %.2f / 255, %.1f%% off", name, crop, mean, off*100)
	if mean > budget || off > offBudget {
		t.Errorf("%s drifted from the renderer: mean %.2f (budget %.2f), off %.1f%% (budget %.1f%%); see parity/out/p5-%s-diff.png",
			name, mean, budget, off*100, offBudget*100, name)
	}
}

// p5ShotAt compares the part that starts at one of the page's labelled boxes
// with the same part in the reference, for parts whose place on the page
// belongs to another component (the launch sheet's rhythm is
// LaunchSettingsSheet.tsx's, still [~]). The anchor is a box inside the part,
// so the part's own drawing is what the budget holds, not its parent's edges.
func p5ShotAt(t *testing.T, name, anchor string, s *Store, w, h int, refPoint image.Point, size image.Point, budget, offBudget float64) {
	t.Helper()
	out := filepath.Join("..", "parity", "out")
	os.MkdirAll(out, 0o755)
	ui.Render(s.View, w, h, 1)
	v := ui.NewTester(s.View, w, h)
	v.Frame()
	info, ok := v.Access(anchor)
	if !ok {
		t.Fatalf("%s: the page has no %q", name, anchor)
	}
	b := info.Bounds
	x, y := int(b.X+0.5), int(b.Y+0.5)
	full := ui.Render(s.View, w, h, 1)
	writePNG(t, filepath.Join(out, "p5-"+name+"-where.png"), full)
	got := copyRect(full, image.Rect(x, y, x+size.X, y+size.Y))
	parityOnMac(t)
	ref, err := readPNG(filepath.Join("..", "parity", "ref", "p5-"+name+".png"))
	if err != nil {
		t.Fatalf("%s: no reference (%v); run parity/ref-p5.mjs %s", name, err, name)
	}
	r := copyRect(ref, image.Rect(refPoint.X, refPoint.Y, refPoint.X+size.X, refPoint.Y+size.Y))
	writePNG(t, filepath.Join(out, "p5-"+name+".png"), got)
	mean, off, diff := compare(got, r)
	writePNG(t, filepath.Join(out, "p5-"+name+"-diff.png"), diff)
	t.Logf("%-10s at %d,%d (%s at %.1f,%.1f) mean |Δ| %.2f / 255, %.1f%% off", name, x, y, anchor, b.X, b.Y, mean, off*100)
	if mean > budget || off > offBudget {
		t.Errorf("%s drifted from the renderer: mean %.2f (budget %.2f), off %.1f%% (budget %.1f%%); see parity/out/p5-%s-diff.png",
			name, mean, budget, off*100, offBudget*100, name)
	}
}

func TestP5Parity(t *testing.T) {
	t.Run("agents", func(t *testing.T) {
		s, settle := p5Store(t)
		s.routing = &routing{open: true, read: true, available: true, state: p5Route(), agents: &routingAgents{loaded: true, rows: p5AgentRows}}
		settle()
		p5Shot(t, "agents", s, 1180, 760, image.Rect(50, 18, 1130, 374), 4.5, 0.06)
	})
	t.Run("preflight", func(t *testing.T) {
		s, settle := p5Store(t)
		s.stop = StopWorkspaces
		s.first = &firstRun{stage: "preflight", rows: p5PreflightRows(t)}
		settle()
		// The tool check's own block: the title, the lede and the rows.
		p5Shot(t, "preflight", s, 1180, 1900, image.Rect(280, 182, 900, 958), 4.5, 0.06)
	})
	t.Run("access", func(t *testing.T) {
		s, settle := p5Store(t)
		s.stop = StopWorkspaces
		s.first = &firstRun{stage: "preflight", rows: p5PreflightRows(t)}
		s.access.state = &source.AccessState{KeyStore: "keychain", Rows: []struct {
			ID, Title, Does string
		}{{"endpoint", "Use your own endpoint", "Any service that speaks the Anthropic or OpenAI API. You bring the address, key and model."}}}
		settle()
		// The rows inside AccountWays (.fr-way-endpoint .fr-access, no head).
		p5ShotAt(t, "access", "Tool Use your own endpoint", s, 1180, 1900, image.Pt(280, 1433), image.Pt(620, 70), 4.5, 0.06)
	})
	t.Run("magpie", func(t *testing.T) {
		s, settle := p5Store(t)
		// The reference's bridge has no Magpie sheet: the sheet says so (SHEET_COPY.NO_DESKTOP).
		s.modelGuide.sheetOpen, s.modelGuide.pageProblem = true, magpieSheetNoDesktop
		settle()
		// The head and what the asking came to: the rest of the panel is empty paper.
		p5Shot(t, "magpie", s, 1180, 760, image.Rect(22, 22, 1158, 110), 4.5, 0.06)
	})
	t.Run("guide", func(t *testing.T) {
		s, settle := p5Store(t)
		// A bridge that lists the account's computers (DevicesGuide · magpieRemoteList).
		s.src = p5GuideSource{s.src.(p2DeskSource)}
		s.stop = StopWorkspaces
		s.first = &firstRun{stage: "preflight", rows: p5PreflightRows(t)}
		s.routing = &routing{state: p5FreshRoute(t), read: true, available: true}
		s.modelGuide.live = &source.MagpieLive{Values: &source.MagpieValues{Magpie: true}}
		// The account's other computer, as the reference page lists it (ref-fixture/p5-guide.json).
		raw, err := os.ReadFile(filepath.Join("..", "parity", "ref-fixture", "p5-guide.json"))
		if err != nil {
			t.Fatal(err)
		}
		s.modelGuide.peers = &source.ModelDesktops{}
		if err := json.Unmarshal(raw, s.modelGuide.peers); err != nil {
			t.Fatal(err)
		}
		settle()
		// DevicesGuide alone (.cr-devices); Preflight places it.
		// Down to Codex's line: the reference clipped it on one row, here it is whole (owner 12-27), and what
		// follows stands that much lower.
		p5ShotAt(t, "guide", "Your computers", s, 1180, 2400, image.Pt(280, 1552), image.Pt(620, 465), 4.5, 0.06)
	})
	t.Run("setup", func(t *testing.T) {
		s, settle := p5Store(t)
		s.src = p5SetupSource{s.src.(p2DeskSource)}
		s.stop = StopWorkspaces
		s.first = &firstRun{stage: "preflight", rows: p5PreflightRows(t)}
		s.setupRun = &setupRun{card: "setup-1", line: "brew install codex"}
		ui.Render(s.View, 1180, 1900, 1) // opens the pane; the attach answers on its own goroutine
		time.Sleep(testSlow * 300 * time.Millisecond)
		settle()
		// The Setup line's screen alone (.cr-routing-screen); Preflight places it.
		p5ShotAt(t, "setup", "Setup pane", s, 1180, 1900, image.Pt(280, 996), image.Pt(620, 200), 4.5, 0.06)
	})
	// The same screen as the browser draws it (term_grid.go, the console's terminal).
	t.Run("setup-grid", func(t *testing.T) {
		s, settle := p5Store(t)
		s.src = p5SetupSource{s.src.(p2DeskSource)}
		s.stop = StopWorkspaces
		s.first = &firstRun{stage: "preflight", rows: p5PreflightRows(t)}
		s.setupRun = &setupRun{card: "setup-1", line: "brew install codex"}
		s.keys = make(chan termKeys, 8)
		s.term = openTermWith(s.ctx, s.src, "setup-1", InkOf("ink", false), m17SetupScreen, time.Time{}, s.keys, func() {},
			func(conn *termConn, theme *termTheme, wake func()) (screen, error) {
				return newGrid(conn, theme, wake), nil
			})
		t.Cleanup(s.term.Close)
		time.Sleep(testSlow * 300 * time.Millisecond)
		settle()
		p5ShotAt(t, "setup", "Setup pane", s, 1180, 1900, image.Pt(280, 996), image.Pt(620, 200), 4.5, 0.06)
	})
	t.Run("devices", func(t *testing.T) {
		s, settle := p5Store(t)
		s.modelGuide.live = &source.MagpieLive{Values: &source.MagpieValues{Magpie: true}}
		s.launch = &launchSheet{details: map[string]bool{}, status: p5LaunchStatus(), devices: sheetDevices{machines: p5Machines(), read: true}}
		s.launch.draft = s.launch.status.Values
		settle()
		// The reference's first row, 408 wide and 155 tall (three rows and the
		// two hairlines between them).
		p5ShotAt(t, "launch", "Device Studio Mac", s, 1180, 1560, image.Pt(386, 1038), image.Pt(408, 155), 4.5, 0.06)
	})
}

// p5AgentRows is ref-p5-shots.mjs · agentRows, as the routing agents page reads it.
var p5AgentRows = []routingAgent{
	{ID: "claude", Name: "Claude Code", Bin: "claude", Version: strPtr("2.0.14"), Installed: true, SignedIn: boolPtr(true), InDock: true,
		Command: "claude --permission-mode bypassPermissions", InstallLine: "npm i -g @anthropic-ai/claude-code", LoginLine: strPtr("claude /login"), MagpieAgent: strPtr("claude")},
	{ID: "codex", Name: "Codex", Bin: "codex", Installed: false, Command: "codex", Note: strPtr("Not on this computer yet."),
		InstallLine: "npm i -g @openai/codex", MagpieAgent: strPtr("codex")},
	{ID: "pi", Name: "Pi", Bin: "pi", Version: strPtr("0.31.0"), Installed: true, SignedIn: boolPtr(false),
		Command: "pi", LoginLine: strPtr("pi login")},
}

// p5Route is the reference's routing read-out (p2Store's cleanRoute).
func p5Route() *RouteState {
	def := "group/default"
	group := func(id, name string) RouteModel {
		return RouteModel{ID: id, DisplayName: name, OwnedBy: "magpie", Group: true, Reasoning: true, Levels: []string{"low", "medium", "high"}}
	}
	cw := 32000.0
	return &RouteState{Status: "online", DefaultModel: &def, Models: []RouteModel{
		group("group/default", "default"), group("group/review", "review"),
		{ID: "ollama/qwen3:32b", DisplayName: "qwen3:32b", OwnedBy: "ollama", Levels: []string{}, ContextWindow: &cw},
	}}
}

// p5LaunchStatus is the demo bridge's launch settings (demo-api.ts · launchSettings).
func p5LaunchStatus() *source.LaunchStatus {
	values := source.LaunchChoices{Registry: defaultRegistry, InteractiveBrowser: true, MultiInstance: true, Multiplexer: "herdr"}
	return &source.LaunchStatus{Values: values, Running: values}
}

// p5Machines is ref-p5-shots.mjs · machines: this computer, another, and its sandbox.
func p5Machines() []AccountMachine {
	ws := func(ids ...string) []struct {
		ID   string `json:"id"`
		Name string `json:"name"`
	} {
		out := make([]struct {
			ID   string `json:"id"`
			Name string `json:"name"`
		}, len(ids))
		for i, id := range ids {
			out[i].ID, out[i].Name = id, id
		}
		return out
	}
	sandbox := &struct {
		By       string  `json:"by"`
		At       float64 `json:"at"`
		HostedBy *struct {
			Account string `json:"account"`
			OrderID string `json:"orderId"`
		} `json:"hostedBy"`
	}{By: "desk-2"}
	return []AccountMachine{
		{ID: "desk-1", Name: "Studio Mac", Current: true, Online: true, Workspaces: ws("w1", "w2")},
		{ID: "desk-2", Name: "Denis’s MacBook", Online: true, Workspaces: ws("w3")},
		{ID: "sb-1", Name: "review", Online: false, Sandbox: sandbox},
	}
}

func strPtr(v string) *string { return &v }
func boolPtr(v bool) *bool    { return &v }

// copyRect is a crop of img as a picture of its own, so two crops of different
// places can be subtracted from one another.
func copyRect(img image.Image, r image.Rectangle) *image.RGBA {
	out := image.NewRGBA(image.Rect(0, 0, r.Dx(), r.Dy()))
	for y := 0; y < r.Dy(); y++ {
		for x := 0; x < r.Dx(); x++ {
			out.Set(x, y, img.At(r.Min.X+x, r.Min.Y+y))
		}
	}
	return out
}

// p5PreflightRows is ref-p5-shots.mjs' page · firstRunPreflight for ?fresh=gaps:
// a Mac with Homebrew and Claude Code, and nothing else.
func p5PreflightRows(t *testing.T) []PreflightRow {
	t.Helper()
	raw := `[
{"id":"claude","name":"Claude Code","does":"Runs your agent. You need one of these.","state":"found","optional":false,"note":null,"fix":null},
{"id":"codex","name":"Codex","does":"Runs your agent. You need one of these.","state":"missing","optional":false,"note":null,"fix":{"label":"Install","line":"brew install codex"}},
{"id":"pi","name":"Pi","does":"Runs your agent. You need one of these.","state":"missing","optional":false,"note":null,"fix":{"label":"Install","line":"mkdir -p ~/.local/share ~/.local/bin"}},
{"id":"opencode","name":"OpenCode","does":"Runs your agent. You need one of these.","state":"missing","optional":false,"note":null,"fix":{"label":"Install","line":"curl -fsSL https://opencode.ai/install | bash"}},
{"id":"agy","name":"Antigravity CLI","does":"Runs your agent. You need one of these.","state":"missing","optional":false,"note":null,"fix":{"label":"Install","line":"curl -fsSL https://antigravity.google/cli/install.sh | bash"}},
{"id":"devin","name":"Devin","does":"Runs your agent. You need one of these.","state":"missing","optional":false,"note":null,"fix":{"label":"Install","line":"curl -fsSL https://cli.devin.ai/install.sh | bash"}},
{"id":"dsh","name":"DeepSeek dsh","does":"Runs your agent. You need one of these.","state":"missing","optional":false,"note":null,"fix":null},
{"id":"alma","name":"Alma","does":"Runs your agent. You need one of these.","state":"missing","optional":false,"note":null,"fix":null},
{"id":"multiplexer","name":"herdr or tmux","does":"Keeps your agents alive across restarts.","state":"missing","optional":false,"note":"Without it, your agents stop when you close Cookrew.","fix":{"label":"Install tmux","line":"brew install tmux"}},
{"id":"chrome","name":"Chrome","does":"Lets agents open and use web pages.","state":"missing","optional":false,"note":null,"fix":{"label":"Install","line":"brew install --cask google-chrome"}},
{"id":"magpie","name":"Magpie","does":"Lets agents use other AI models.","state":"missing","optional":true,"note":null,"fix":{"label":"Install","line":"curl -fsSL https://usemagpie.ai/install.sh | sh"}},
{"id":"ollama","name":"Ollama","does":"Gives agents short names, on this computer.","state":"missing","optional":true,"note":null,"fix":{"label":"Install","line":"brew install ollama"}}]`
	var rows []PreflightRow
	if err := json.Unmarshal([]byte(raw), &rows); err != nil {
		t.Fatal(err)
	}
	return rows
}

// p5SetupSource is the reference page's bridge for the Setup card: the browser
// demo's simulated shell (demo-api.ts · ptyAttach), its banner and its prompt,
// on a pane xterm fitted to 84×13 (the demo sends no size of its own).
type p5SetupSource struct{ p2DeskSource }

func (p5SetupSource) Attach(ctx context.Context, id string, s source.PtyStream) {
	s.OnHello(source.Hello{Cols: 84, Rows: 13})
	s.OnData("\x1b[90mCookrew browser demo — simulated shell (the desktop app runs real PTYs)\x1b[0m\r\n\x1b[32m➜\x1b[0m \x1b[36mdemo\x1b[0m $ ")
	<-ctx.Done()
}

// p5FreshRoute is the browser demo's routing read-out on a fresh install
// (demo-api.ts · routeFixture('online')), as the reference page answered it.
func p5FreshRoute(t *testing.T) *RouteState {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join("..", "parity", "ref-p5-route.json"))
	if err != nil {
		t.Fatal(err)
	}
	var st RouteState
	if err := json.Unmarshal(raw, &st); err != nil {
		t.Fatal(err)
	}
	return &st
}

// p5GuideSource answers the Magpie guide's calls the reference page answers;
// what they read is set on the store by the scene.
type p5GuideSource struct{ p2DeskSource }

func (p5GuideSource) MagpieLive(context.Context) (*source.MagpieLive, error) { return nil, nil }
func (p5GuideSource) SetMagpieLive(context.Context, string, bool) error      { return nil }
func (p5GuideSource) ModelDesktops(context.Context) (*source.ModelDesktops, error) {
	return nil, nil
}
func (p5GuideSource) UseModelDesktop(context.Context, source.ModelDesktop, bool) error { return nil }
func (p5GuideSource) OpenMagpiePage(context.Context, []string) (*source.MagpiePage, error) {
	return nil, nil
}
func (p5GuideSource) CloudModels(context.Context) (*source.CloudModels, error) { return nil, nil }
func (p5GuideSource) SetCloudModels(context.Context, bool) error               { return nil }
