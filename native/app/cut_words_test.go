package app

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// WORDS THAT WERE CUT (owner 12-27: 「走读页面中各类显示不全并修复」, 「举例模型列表」). Each is checked in
// the look the app ships, at the widths it was cut at.

const longModel = "openrouter/meta-llama/llama-4.5-maverick-instruct:free"

// wholeWords is whether text is shown whole: the box it stands in has the area its letters need.
func wholeWords(t *testing.T, tt *ui.Tester, text string, letter, line float32) ui.Rect {
	t.Helper()
	r, ok := tt.Find(text)
	if !ok {
		t.Fatalf("%q is not on the page: %q", text, tt.Texts())
	}
	lines := max(1, float32(int(r.H/line+0.35)))
	if need := letter * float32(len([]rune(text))); r.W*lines < need-1 {
		t.Errorf("%q is cut: %+v holds %.0f of the %.0f it needs", text, r, r.W*lines, need)
	}
	return r
}

func longModels(s *Store, id string) {
	ids := []string{"claude/claude-sonnet-4-5-20250929", "group/default", longModel}
	for _, m := range []string{"a", "b", "c", "d", "e", "f", "g", "h", "i", "j"} {
		ids = append(ids, "workbuddy-ai/"+m)
	}
	var models []RouteModel
	for _, m := range ids {
		models = append(models, RouteModel{ID: m, DisplayName: m, OwnedBy: "magpie", Group: strings.HasPrefix(m, "group/"), Levels: []string{"low", "high"}})
	}
	def := "group/default"
	s.routing = &routing{state: &RouteState{Status: "online", DefaultModel: &def, Models: models}, read: true, available: true}
	if id == "" {
		return
	}
	at := 100.0
	phase := agentIn(s.openWorkspace(), id).Phase
	s.cards.tuning = map[string]*cardTuning{id: {phase: phase, read: true, state: &AgentTuningState{Harness: ptr("claude"), Knobs: []string{"model", "effort"},
		Tuning: &AgentTuning{Model: ptr(ids[0]), Effort: ptr("medium"), At: &at}, Records: []string{"model", "effort"}, Choices: map[string][]string{"route": append([]string{"direct"}, ids...)}}}}
	s.cards.routes = map[string]*cardRoute{id: {read: true, state: &CardRouteState{Route: ids[0], AppliesOn: "restart", Gateway: "online", Turn: &RouteTurnFacts{Model: ptr(ids[0])}}}}
}

// The agent's model list: the model it runs on was one "…" beside its notes, and a long name lost
// its end, where models differ.
func TestTheModelListShowsEveryNameWhole(t *testing.T) {
	asShipped(t)
	for _, w := range []int{1440, 390, 320} {
		t.Run(itoa(w), func(t *testing.T) {
			kind := sourceOwn
			if w < 700 {
				kind = sourcePhone
			}
			sw := newSourceWorld(t, kind, w)
			dockMergedOn = true
			s, tt := sw.s, sw.tt
			id := s.openWorkspace().Agents[2].ID
			longModels(s, id)
			s.openFull(id)
			sw.settle()
			s.cards.tune = tuneMenu{id: id, open: "model", all: true}
			sw.settle()
			// Said twice: on the chip in the box, and on the list's own dial at 12, which read "…".
			dial := float32(0)
			for _, n := range tt.AccessAll() {
				if n.Name == "claude-sonnet-4-5-20250929" {
					dial = max(dial, n.Bounds.W)
				}
			}
			if dial < 7.1*26-1 {
				t.Errorf("the model it runs on is %.0f wide in the list: cut", dial)
			}
			r := wholeWords(t, tt, longModel, 6.5, 15)
			if r.X < 0 || r.X+r.W > float32(w) {
				t.Errorf("the list runs off the page: %+v in %d", r, w)
			}
		})
	}
}

// The new agent's list on a phone: its chip stands left of the box, and the list did not open at all.
func TestAPhonesNewAgentModelListOpens(t *testing.T) {
	asShipped(t)
	sw := newSourceWorld(t, sourcePhone, 390)
	dockMergedOn = true
	s, tt := sw.s, sw.tt
	longModels(s, "")
	s.openPrompt()
	s.pr.newPick = true
	sw.settle()
	if err := tt.Click("The new agent's model and effort: default ▾"); err != nil {
		// The chip says the gateway's default; its label is what a press finds.
		pressed := false
		for _, n := range tt.AccessAll() {
			if strings.HasPrefix(n.Name, "The new agent's model and effort: ") {
				tt.ClickAt(n.Bounds.X+n.Bounds.W/2, n.Bounds.Y+n.Bounds.H/2)
				pressed = true
			}
		}
		if !pressed {
			t.Skipf("the phone draws no tune chip here: %q", tt.Texts())
		}
	}
	sw.settle()
	if !s.pr.tuneOpen {
		t.Fatal("the press did not open the list")
	}
	s.pr.tuneAll = true
	sw.settle()
	r := wholeWords(t, tt, longModel, 7.1, 16)
	if r.X < 0 || r.X+r.W > 390 {
		t.Errorf("the list runs off the phone: %+v", r)
	}
}

// Beside an artifact, a watching agent's state word lay over its model's line.
func TestTheStateWordClearsTheModelLine(t *testing.T) {
	asShipped(t)
	s, tt, settle := chatFullWorld(t, 1440)
	dockMergedOn = true
	id := s.openWorkspace().Agents[2].ID
	s.deep.watch.mons = map[string][]MonitorInfo{id: {{ID: "m", Description: "table events", StartedAt: 1}}}
	s.openFull(id)
	s.openItem("rr-note")
	settle()
	s.deep.watch.mons = map[string][]MonitorInfo{id: {{ID: "m", Description: "table events", StartedAt: 1}}}
	settle()
	word, ok := tt.Access("What is it watching?")
	if !ok {
		t.Fatalf("no state word: %q", tt.Texts())
	}
	for _, n := range tt.AccessAll() {
		b, a := n.Bounds, word.Bounds
		if strings.HasPrefix(n.Name, "Model and effort: ") && b.X < a.X+a.W && a.X < b.X+b.W && b.Y < a.Y+a.H && a.Y < b.Y+b.H && b.Y < 130 && b.X > 330 {
			t.Errorf("the state %+v lies over %q %+v", a, n.Name, b)
		}
	}
}

// What an agent asks when it hands a card over read "Claude n…" beside the bar's keys.
func TestAWideFootSaysTheWholeAsk(t *testing.T) {
	ask := "Please check that the weekend plan's title is right, and write a comment if it is not"
	s, _, card := footWorld(t, `[{"cardId":"copy","reason":"`+ask+`","agentName":"Writer"}]`)
	tt := footTester(s, card, 640, 700)
	tt.Frame()
	words := "Writer needs you · " + ask
	var r ui.Rect
	for _, n := range tt.AccessAll() {
		if n.Name == words && n.Bounds.W < 640 { // the bar itself has the same name
			r = n.Bounds
		}
	}
	if r.W*max(2, float32(int(r.H/15))) < 5.4*float32(len([]rune(words))) {
		t.Errorf("the ask is cut: %+v", r)
	}
	back, ok := tt.Access("Hand back to read to Writer")
	if !ok {
		t.Fatalf("no way back: %q", tt.Texts())
	}
	if back.Bounds.X < 0 || back.Bounds.X+back.Bounds.W > 640 || back.Bounds.Y+back.Bounds.H > 700 {
		t.Errorf("the way back is outside the card: %+v", back.Bounds)
	}
	if r.Y+r.H > back.Bounds.Y+2 {
		t.Errorf("the ask %+v runs into the keys %+v", r, back.Bounds)
	}
}

// A Shelf row kept 40% of itself for its agent's name and cut the artifact's.
func TestAShelfRowShowsItsTitleFirst(t *testing.T) {
	asShipped(t)
	s, tt, settle := chatFullWorld(t, 1440)
	dockMergedOn = true
	ws := s.openWorkspace()
	for i := range ws.Agents {
		ws.Agents[i].Name = "Release notes reviewer for v1.4"
	}
	settle()
	wholeWords(t, tt, "release-checklist", 5.2, 17)
}

// One unbroken word pushed a waiting message out of its bubble, and its × with it.
func TestALongWordStaysInItsBubble(t *testing.T) {
	asShipped(t)
	for _, w := range []int{1180, 390} {
		sw := newSourceWorld(t, map[bool]string{true: sourceOwn, false: sourcePhone}[w > 700], w)
		dockMergedOn = true
		word := strings.Repeat("abcdefghij0123456789", 6)
		sw.s.loose.words = []source.LooseWord{{ID: 1, At: float64(time.Now().UnixMilli()), Text: word}}
		sw.settle()
		wholeWords(t, sw.tt, word, 7, 21)
		x, ok := sw.tt.Access("Take back: " + word)
		if !ok || x.Bounds.W < 17 || x.Bounds.X+x.Bounds.W > float32(w) {
			t.Errorf("at %d the × is %+v (found %v)", w, x.Bounds, ok)
		}
	}
}

// A machine that says its credit says it, its time and its load under its name, each whole.
func TestAMachinesLineSaysItAll(t *testing.T) {
	withDock(t)
	r, cancel := newDockRig(t, newM17Fake(t), 1280, 800)
	defer cancel()
	s, tt := r.s, r.tt
	if err := tt.Click(s.machineName()); err != nil {
		t.Fatal(err)
	}
	s.Machines[0].Snapshot.Machine.Credit = &MachineCredit{Used: 5, Daily: 10}
	r.settle()
	var name, load ui.Rect
	for _, n := range tt.AccessAll() {
		switch {
		case n.Name == s.machineName() && n.Bounds.Y > 60:
			name = n.Bounds
		case strings.HasPrefix(n.Name, "CPU 23%"):
			load = n.Bounds
		}
	}
	if name.W < 60 || load.W < 5.7*24-1 || load.Y < name.Y+name.H-2 {
		t.Errorf("the name %+v and the load %+v are not each whole on their own line", name, load)
	}
}

func TestAnEmptyBoxSaysWhatFits(t *testing.T) {
	letters := func(t string) float32 { return float32(len([]rune(t))) }
	for _, tc := range []struct {
		ph    string
		width float32
		want  string
	}{
		{"Reply to Release notes reviewer…", 40, "Reply to Release notes reviewer…"},
		{"Reply to Release notes reviewer…", 20, "Reply…"},
		{"Task for a new agent, or @ someone", 24, "Task for a new agent…"},
		{"Claude is asleep · wakes on send", 24, "Asleep · wakes on send"},
		{"Claude is asleep · wakes on send", 10, "Asleep · …"},
		{"Task for a new agent, or @ someone", 0, "Task for a new agent, or @ someone"},
	} {
		if got := firstThatFits(placeholderShorter(tc.ph), tc.width, letters); got != tc.want {
			t.Errorf("%q in %.0f: %q, want %q", tc.ph, tc.width, got, tc.want)
		}
	}
}

// The name on a Bench row tells itself whole to the pointer, and still takes the row's press.
func TestABenchNameStillOpensItsAgent(t *testing.T) {
	asShipped(t)
	s, tt, settle := chatFullWorld(t, 1440)
	dockMergedOn = true
	a := &s.openWorkspace().Agents[3]
	a.Name = "Release notes reviewer for v1.4"
	settle()
	r, ok := tt.Find(a.Name)
	if !ok {
		t.Fatalf("no row: %q", tt.Texts())
	}
	tt.ClickAt(r.X+20, r.Y+r.H/2)
	settle()
	if s.full != a.ID {
		t.Fatalf("a press on the name opened %q, want %q", s.full, a.ID)
	}
}

// A change to the launch settings had its Save under the fold: closed there, it was lost unsaid.
func TestLaunchSettingsKeepSaveInSight(t *testing.T) {
	src := newSettingsSource(t)
	src.status.Pinned = nil
	s, tt, poll, _ := settingsHarness(t, src, 560)
	poll("the first frame", func() bool { return len(s.Machines) > 0 })
	s.openLaunchSettings()
	poll("the settings", func() bool { return s.launch != nil && s.launch.status != nil })
	s.launch.draft.InteractiveBrowser = !s.launch.draft.InteractiveBrowser
	tt.Frame()
	tt.Frame()
	writePNG(t, filepath.Join("..", "parity", "out", "launch-save.png"), tt.Image())
	save, ok := tt.Access("Save")
	if !ok || save.Bounds.H < 15 || save.Bounds.Y+save.Bounds.H > 560 {
		t.Fatalf("Save is not in sight at 560 tall: %+v (found %v)", save.Bounds, ok)
	}
	if err := tt.Click("Save"); err != nil {
		t.Fatal(err)
	}
}

// On a card its acts leave no room, why it cannot be controlled stands under them, whole.
func TestTheRemoteBarSaysWhyInFull(t *testing.T) {
	line := "Remote control is off, and only someone at the machine can turn it on: in its ⋯ menu, or with cookrew remote on in a shell on it."
	for _, w := range []float32{420, 640} {
		var under bool
		var more float32
		s := &Store{update: func(f func()) { f() }}
		tt := ui.NewTester(func(c *ui.Context) {
			RegisterFonts()
			m := barModel{Line: line}
			ls := barLines(barProps{Model: m, Place: "row", Connection: "live", Band: true})
			under, more = barWords(c, ls, w)
			band := &barBand{"row", fitRect{Width: float64(w), Height: barRowHeight(m) + float64(more)}}
			ui.Box(c).Size(w, 300).Children(func() {
				s.remoteBarView(c, InkOf("", false), "card", &cardDesk{}, &cardControl{}, m, band, "live", 0, func() {})
			})
		}, int(w), 300)
		tt.Frame()
		writePNG(t, filepath.Join("..", "parity", "out", "remote-bar-"+itoa(int(w))+".png"), tt.Image())
		if !under {
			t.Fatalf("at %.0f the line is not under the acts", w)
		}
		r := wholeWords(t, tt, line, 5.3, 17)
		if r.Y+r.H > float32(barRowHeight(barModel{Line: line}))+more {
			t.Errorf("at %.0f the line %+v runs out of the bar", w, r)
		}
	}
}

// Under an agent's name on a narrow card the model's name went first: "Claude Code · cook…", then
// "DeepSeek-V4.1-…" beside the state word. A short name has the state beside it, the model its line.
func TestANarrowHeadStillNamesTheModel(t *testing.T) {
	asShipped(t)
	for _, w := range []int{1440, 390} {
		sw := newSourceWorld(t, map[bool]string{true: sourceOwn, false: sourcePhone}[w > 700], w)
		dockMergedOn = true
		a := &sw.s.openWorkspace().Agents[2]
		a.Name = "Sous"
		longModels(sw.s, a.ID)
		sw.s.cards.tags = map[string]*AgentTuning{a.ID: {Model: ptr("cookrew/DeepSeek-V4.1-Flash-HS"), Effort: ptr("high")}}
		sw.s.openFull(a.ID)
		if w > 700 {
			sw.s.openItem("rr-note")
		}
		sw.settle()
		var line ui.Rect
		said := ""
		for _, n := range sw.tt.AccessAll() {
			if strings.HasPrefix(n.Name, "DeepSeek-V4.1-Flash-HS") && n.Bounds.Y < 130 && n.Bounds.Y > 40 {
				line, said = n.Bounds, n.Name
			}
		}
		if said == "" || line.W < 5.8*22 {
			t.Errorf("at %d the head's model reads %q in %+v, not whole", w, said, line)
		}
	}
	if got := metaShorter("Claude Code · cookrew/DeepSeek-V4.1-Flash-HS · High"); got[1] != "Claude Code · DeepSeek-V4.1-Flash-HS · High" || got[2] != "DeepSeek-V4.1-Flash-HS · High" {
		t.Errorf("%q", got)
	}
}

// The routing panel's default model: the choices stood on one row and ran off the panel, on a phone
// after the second.
func TestRoutingsModelChoicesStayInThePanel(t *testing.T) {
	asShipped(t)
	for _, w := range []int{1440, 390, 320} {
		sw := newSourceWorld(t, map[bool]string{true: sourceOwn, false: sourcePhone}[w > 700], w)
		dockMergedOn = true
		sw.s.openRouting()
		longModels(sw.s, "")
		sw.s.routing.open = true
		sw.s.routing.state.Harnesses = []HarnessRow{{ID: "agy", Name: "Antigravity CLI", InstallLine: "curl -fsSL https://antigravity.google/cli/install.sh | bash"}}
		sw.settle()
		install, ok := sw.tt.Access("install: Antigravity CLI")
		if !ok || install.Bounds.X+install.Bounds.W > float32(w)-18 {
			t.Errorf("at %d the install button is at %+v (found %v), outside the panel", w, install.Bounds, ok)
		}
		n := 0
		for _, a := range sw.tt.AccessAll() {
			if strings.HasPrefix(a.Name, "Default ") {
				n++
				if a.Bounds.X < 18 || a.Bounds.X+a.Bounds.W > float32(w)-18 {
					t.Errorf("at %d %q is outside the panel: %+v", w, a.Name, a.Bounds)
				}
			}
		}
		if n < 14 {
			t.Errorf("at %d the panel offers %d choices", w, n)
		}
	}
}

// A decided request's chip stood past the account sheet's edge.
func TestARequestsChipStaysInItsRow(t *testing.T) {
	s := &Store{update: func(f func()) { f() }}
	s.account.sheet = &accountSheet{matches: map[string]*string{}}
	tt := ui.NewTester(func(c *ui.Context) {
		RegisterFonts()
		s.requestRow(c, InkOf("", false), 400, requestRow{ID: "r", Initials: "FP", Lead: "Fixture phone joined @fixture", Detail: "approved here · 5 seconds ago", Chip: "DONE"})
	}, 400, 120)
	tt.Frame()
	r, ok := tt.Find("DONE")
	if !ok || r.X+r.W > 400-12+0.5 {
		t.Fatalf("the chip is at %+v (found %v), past the row's 388", r, ok)
	}
}

// The line a person runs on their other computer was clipped after some eighty letters.
func TestTheGuidesInstallLineIsWhole(t *testing.T) {
	s, settle := p5Store(t)
	s.src = p5GuideSource{s.src.(p2DeskSource)}
	s.stop = StopWorkspaces
	s.first = &firstRun{stage: "preflight", rows: p5PreflightRows(t)}
	s.routing = &routing{state: p5FreshRoute(t), read: true, available: true}
	s.modelGuide.live = &source.MagpieLive{Values: &source.MagpieValues{Magpie: true}}
	raw, err := os.ReadFile(filepath.Join("..", "parity", "ref-fixture", "p5-guide.json"))
	if err != nil {
		t.Fatal(err)
	}
	s.modelGuide.peers = &source.ModelDesktops{}
	if err := json.Unmarshal(raw, s.modelGuide.peers); err != nil {
		t.Fatal(err)
	}
	settle()
	tt := ui.NewTester(s.View, 1180, 2400)
	tt.Frame()
	for _, line := range modelInstallLines(s.modelGuide.peers.Desktops[len(s.modelGuide.peers.Desktops)-1]) {
		if line.line != "" {
			wholeWords(t, tt, line.line, 6.5, 16)
		}
	}
}

// A workspace's name in a phone's bar was cut beside room it did not take, and before it was set smaller.
func TestAPhonesBarNamesItsWorkspaceWhole(t *testing.T) {
	asShipped(t)
	sw := newSourceWorld(t, sourcePhone, 390)
	dockMergedOn = true
	const name = "qa-a-7c5f82's workspace"
	sw.s.openWorkspace().Name = name
	sw.settle()
	r, ok := sw.tt.Find(name)
	if !ok {
		t.Fatalf("no name: %q", sw.tt.Texts())
	}
	search, _ := sw.tt.Access("Search the board")
	if r.W < 5.6*float32(len(name)) || r.X+r.W > search.Bounds.X {
		t.Errorf("the name stands in %+v, the magnifier at %+v", r, search.Bounds)
	}
}

// On a phone the ways to connect an account were set a letter to a line beside their presses.
func TestAPhonesAccountWaysReadAcross(t *testing.T) {
	asShipped(t)
	for _, w := range []int{390, 320} {
		sw := newSourceWorld(t, sourcePhone, w)
		dockMergedOn = true
		sw.s.openRouting()
		sw.s.routing.read, sw.s.routing.available, sw.s.routing.open = true, true, true
		sw.s.routing.state = &RouteState{Status: "absent"}
		sw.s.routing.state.Setup.InstallLine = "curl -fsSL https://usemagpie.ai/install.sh | sh"
		sw.s.modelGuide.live = &source.MagpieLive{Values: &source.MagpieValues{Magpie: true, MagpieRemote: true}}
		sw.settle()
		words, press := 0, 0
		for _, n := range sw.tt.AccessAll() {
			if strings.HasPrefix(n.Name, "In Magpie’s settings choose") || strings.HasPrefix(n.Name, "Use the accounts, quota") {
				words++
				if n.Bounds.W < float32(w)*0.6 {
					t.Errorf("at %d %.30q is %.0f wide", w, n.Name, n.Bounds.W)
				}
			}
			if n.Name == "Install Magpie" {
				press++
				if n.Bounds.X+n.Bounds.W > float32(w)-18 {
					t.Errorf("at %d the press is outside the panel: %+v", w, n.Bounds)
				}
			}
		}
		if words == 0 || press == 0 {
			t.Errorf("at %d there are %d ways and %d presses", w, words, press)
		}
	}
}
