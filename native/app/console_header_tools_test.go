package app

import (
	"encoding/base64"
	"slices"
	"strings"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/console"
	"github.com/cookrew/cookrew-app/native/core/console/consoletest"
	"github.com/egoist/mygo/ui"
)

func sp(s string) *string { return &s }

// searchFixture is two machines' feeds: Studio read (two workspaces, three agents, a deck), Old box not.
func searchFixture() []Machine {
	studio := &FleetSnapshot{Workspaces: []FleetWorkspace{
		{ID: "w1", Name: "Cookrew", Agents: []FleetAgent{
			{ID: "a1", Name: "Builder", Harness: "Claude Code", Phase: "idle", Task: sp("ship the search")},
			{ID: "a2", Name: "Reviewer", Harness: "Codex", Phase: "waiting", Reply: sp("Which branch?"), Orch: true,
				Attachments: []FleetAttachment{{ID: "b1", Kind: "browser", Title: "", Host: sp("github.com")}}},
		}, Loose: []FleetAttachment{{ID: "n1", Kind: "note", Title: "Plan"}}},
		{ID: "w2", Name: "Site", Agents: []FleetAgent{{ID: "a3", Name: "Writer", Harness: "Claude Code", Phase: "thinking"}}},
	}}
	return []Machine{
		{ID: "m1", Name: "Studio", Online: true, Snapshot: studio},
		{ID: "m2", Name: "Old box", Online: true, Said: "Update Cookrew on Old box."},
	}
}

func TestConsoleSearchRows(t *testing.T) {
	rows := consoleSearchRows(searchFixture())
	var keys []string
	for _, r := range rows {
		keys = append(keys, r.kind+":"+r.name)
	}
	// Waiting first, then working, then resting; then each workspace's deck (deckOf: the last note first).
	want := []string{"agent:Reviewer", "agent:Writer", "agent:Builder", "note:Plan", "browser:github.com"}
	if !slices.Equal(keys, want) {
		t.Fatalf("rows %v, want %v", keys, want)
	}
	if r := rows[0]; r.status != "waiting" || r.word != "needs you" || r.line != "Which branch?" || r.machineName != "Studio" || r.workspaceName != "Cookrew" || !r.orch {
		t.Fatalf("reviewer row %+v", r)
	}
	if r := rows[1]; r.line != "Nothing said yet." || r.status != "working" {
		t.Fatalf("an agent with nothing said: %+v", r)
	}
	if b := rows[4]; b.line != "github.com" || b.item != "b1" {
		t.Fatalf("browser row %+v", b)
	}
	// Every word somewhere: the name, line, workspace, machine or the state's word.
	for q, n := range map[string]int{"": 5, "needs you": 1, "studio cookrew": 4, "site writer": 1, "browser": 1, "nobody": 0} {
		if got := len(consoleMatch(rows, q)); got != n {
			t.Errorf("match %q: %d rows, want %d", q, got, n)
		}
	}
	if consoleWaiting(rows) != 1 {
		t.Fatal("one waits on you")
	}
	if w, n := consoleWorking(rows); w != 1 || n != 3 {
		t.Fatalf("working %d/%d", w, n)
	}
	if got := consoleBoardCount(rows, false); got != "2 active · 3 total" {
		t.Fatalf("at rest %q", got)
	}
	if got := consoleBoardCount(consoleMatch(rows, "studio"), true); got != "3 agents · 1 browser · 1 note" {
		t.Fatalf("found %q", got)
	}
	if got := consoleBoardCount(nil, true); got != "nothing found" {
		t.Fatalf("none %q", got)
	}
}

func TestConsoleSearchSteps(t *testing.T) {
	for _, c := range [][4]int{{-1, 3, 1, 0}, {-1, 3, -1, 2}, {2, 3, 1, 0}, {0, 3, -1, 2}, {1, 3, 1, 2}, {0, 0, 1, -1}} {
		if got := consoleStep(c[0], c[1], c[2]); got != c[3] {
			t.Errorf("step(%d,%d,%d)=%d want %d", c[0], c[1], c[2], got, c[3])
		}
	}
	var rows []consoleRow
	for i := range 7 {
		rows = append(rows, consoleRow{kind: "agent", name: string(rune('a' + i))})
	}
	rows = append(rows, consoleRow{kind: "note", name: "n"})
	es := consoleEntries(rows, "all", p7SectionCap)
	var shape []string
	for _, e := range es {
		shape = append(shape, e.kind+":"+e.of)
	}
	want := []string{"head:agent", "row:", "row:", "row:", "row:", "row:", "more:agent", "head:note", "row:"}
	if !slices.Equal(shape, want) {
		t.Fatalf("entries %v", shape)
	}
	// The note's row is the 8th of the walked list, whatever the cap hid before it.
	if es[8].at != 7 || es[6].count != 7 {
		t.Fatalf("note at %d, more %d", es[8].at, es[6].count)
	}
	if got := consoleEntries(rows, "note", p7SectionCap); len(got) != 1 || got[0].at != 0 {
		t.Fatalf("one kind: %+v", got)
	}
}

const toolsMac = "2a3b4c5d-6e7f-8091-a2b3-c4d5e6f70819"

// liveConsole signs in through the fixture's registry, opens the gate by password, and waits
// for toolsMac to be read through the relay: the Devices level with a machine's screen lit.
func liveConsole(t *testing.T, fleet map[string]any, mac map[string]any) (*consolePage, *consoletest.Registry) {
	t.Helper()
	code := make([]byte, 32)
	for i := range code {
		code[i] = byte(i*5 + 1)
	}
	cfg := map[string]any{"code": base64.RawURLEncoding.EncodeToString(code), "machineId": toolsMac, "grant": "the-pass",
		"fleet": fleet, "gauges": map[string]any{"cpuPercent": 12}}
	for k, v := range mac {
		cfg[k] = v
	}
	reg := consoletest.NewRegistry(t)
	reg.Macs[toolsMac] = consoletest.StartMac(t, cfg)
	reg.Desktops = []map[string]any{{"id": toolsMac, "name": "Studio", "online": true, "appVersion": "0.6.9", "profile": map[string]any{"os": "darwin"}}}
	kept, pending, keys := &console.MemKV{}, &console.MemKV{}, &console.MemDevices{}
	p := loadConsole(t, reg, kept, pending, keys, console.DevicesRoute)
	p.until(t, "the sign-in page", func() bool { return p.tt.HasText("Sign in") })
	p.click(t, "Sign in")
	p.until(t, "the trip to the auth host", func() bool { return strings.HasPrefix(p.went1(), reg.AuthOrigin+"/authorize") })
	p = loadConsole(t, reg, kept, pending, keys, backTo(reg, p.went1()))
	p.until(t, "the gate", func() bool { return p.tt.HasText("Use the account password") })
	p.click(t, "Use the account password")
	p.until(t, "the grant trip", func() bool { return p.went1() != "" })
	p = loadConsole(t, reg, kept, pending, keys, backTo(reg, p.went1()))
	p.until(t, "Studio read", func() bool {
		ms := p.app.C.Devices.Get().Machines
		return len(ms) == 1 && ms[0].Standing == "live" && len(p.app.consoleRows()) > 0
	})
	return p, reg
}

var toolsFleet = map[string]any{"machine": map[string]any{"id": toolsMac, "name": "Studio"}, "workspaces": []any{
	map[string]any{"id": "w1", "name": "Cookrew", "agents": []any{
		map[string]any{"id": "t1", "name": "Builder", "harness": "Claude Code", "phase": "thinking", "task": "ship the search", "attachments": []any{}},
		map[string]any{"id": "t2", "name": "Reviewer", "harness": "Codex", "phase": "waiting", "reply": "Which branch?", "attachments": []any{
			map[string]any{"id": "b1", "kind": "browser", "title": "Pull request", "host": "github.com"}}},
	}, "loose": []any{}, "counts": map[string]any{"agents": 2, "notes": 0, "browsers": 1}}}}

// TestConsoleHeaderTools drives the Devices level's bar as ConsoleHeaderTools.tsx works:
// `/` opens the search over every machine, BOARD lists what they say, the keys walk it and
// Enter opens the row's own place; ⋯ and the account's menu hold the way to the account.
func TestConsoleHeaderTools(t *testing.T) {
	p, reg := liveConsole(t, toolsFleet, nil)
	for _, want := range []string{"Search agents, browsers, notes…", "Devices"} {
		if !p.tt.HasText(want) {
			t.Fatalf("%q missing: %q", want, p.tt.Texts())
		}
	}
	// The closed box counts who waits on you.
	if !p.tt.HasText("1") {
		t.Fatalf("no needs-you count: %q", p.tt.Texts())
	}

	// `/` opens it; at rest it is the plain board, the count who has run.
	p.tt.Key(0, ui.KeySlash)
	p.settle()
	if !p.app.find.open || !p.tt.HasText("BOARD") || !p.tt.HasText("2 active · 2 total") {
		t.Fatalf("`/` did not open the board: %q", p.tt.Texts())
	}
	for _, want := range []string{"Reviewer", "Builder", "Pull request", "NEEDS YOU", "WORKING", "STUDIO", "COOKREW"} {
		if !p.tt.HasText(want) {
			t.Fatalf("board at rest lacks %q: %q", want, p.tt.Texts())
		}
	}
	// A query groups what it found by kind, the kind chips above.
	p.tt.Type("github")
	p.settle()
	// (The canvas names Reviewer on its own; the board's row is the one that says its line.)
	if p.app.find.query != "github" || !p.tt.HasText("1 browser") || p.tt.HasText("Which branch?") {
		t.Fatalf("the query %q: %q", p.app.find.query, p.tt.Texts())
	}
	p.tt.Type("zzz")
	p.settle()
	if !p.tt.HasText("Nothing matches “githubzzz”.") {
		t.Fatalf("no match words: %q", p.tt.Texts())
	}
	// Esc clears the query first, then folds the list.
	p.tt.Key(0, ui.KeyEscape)
	p.settle()
	if p.app.find.query != "" || !p.app.find.open {
		t.Fatalf("Esc with a query: %q open=%v", p.app.find.query, p.app.find.open)
	}
	p.tt.Key(0, ui.KeyEscape)
	p.settle()
	if p.app.find.open {
		t.Fatal("the second Esc left the board open")
	}

	// ↓ walks the rows, and Enter opens the one it stands on: Builder in Studio's crew, in full.
	p.tt.Key(0, ui.KeySlash)
	p.settle()
	p.tt.Type("cookrew")
	p.settle()
	p.tt.Key(0, ui.KeyDown) // from the first (Reviewer: waiting ranks first) to Builder
	p.settle()
	p.tt.Key(0, ui.KeyEnter)
	p.until(t, "Builder opened", func() bool {
		r := p.app.C.Router.Get()
		return r.Kind == "machine" && r.Machine == toolsMac && r.Workspace == "w1" && r.Agent == "t1" && r.Full
	})
	if p.app.find.open {
		t.Fatal("the board stayed open over the machine")
	}
	p.app.C.Runtime.Leave()
	p.until(t, "back on Devices", func() bool { return p.app.machine == nil && p.tt.HasText("Search agents, browsers, notes…") })

	// A browser picked opens at its own full view (the items side).
	if err := p.tt.Click("Search every machine"); err != nil {
		t.Fatal(err)
	}
	p.settle()
	p.click(t, "Pull request")
	p.until(t, "the browser opened", func() bool {
		r := p.app.C.Router.Get()
		return r.Kind == "machine" && r.Side == "items" && r.Item == "b1" && r.Workspace == "w1" && r.Agent == ""
	})
	p.app.C.Runtime.Leave()
	p.until(t, "back on Devices", func() bool { return p.app.machine == nil && p.tt.HasText("Search agents, browsers, notes…") })

	// ONE BUTTON (owner 2026-12-19, as on the phone): the avatar, no ⋯ beside it; its menu
	// holds the account (who, its page, Sign out) over ⋯'s rows (how many work, the skin, Refresh).
	if p.tt.HasText("More") {
		t.Fatalf("⋯ is still on the bar beside the avatar: %q", p.tt.Texts())
	}
	p.click(t, "Account @drej and menu")
	for _, want := range []string{"@drej", "ACCOUNT & SECURITY", "SIGN OUT", "1/2 WORKING", "SKIN: PAPER…", "REFRESH"} {
		if !p.tt.HasText(want) {
			t.Fatalf("⋯ lacks %q: %q", want, p.tt.Texts())
		}
	}
	p.click(t, "Skin: Paper…")
	if !p.app.devices.skinSheet || !p.tt.HasText("Skin") {
		t.Fatalf("no skin sheet: %q", p.tt.Texts())
	}
	p.app.devices.chooseSkin("sakura")
	p.app.devices.skinSheet = false
	p.settle()
	if p.app.Skin != "sakura" {
		t.Fatalf("the skin picked is not this page's: %q", p.app.Skin)
	}
	p.click(t, "Account @drej and menu")
	p.click(t, "Account & security")
	if got := p.went1(); got != reg.AuthOrigin+"/account" {
		t.Fatalf("the menu · Account & security went to %q", got)
	}
	if p.app.devices.moreOpen {
		t.Fatal("a row pressed left the menu open")
	}
}
