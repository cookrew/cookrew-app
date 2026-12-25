package app

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// teamSource is the demo cast with a saved team, a served door (free or
// paid, by address) and a cloud sandbox provider, noting every call.
type teamSource struct {
	*accountSource
	mu    sync.Mutex
	calls []string
	forks []source.TeamForkSpec
	// checkout is what the machine answers a card payment's start with ("" refuses it).
	checkout string
}

func (t *teamSource) note(call string) {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.calls = append(t.calls, call)
}

func (t *teamSource) called() []string {
	t.mu.Lock()
	defer t.mu.Unlock()
	return append([]string{}, t.calls...)
}

func (t *teamSource) TeamList(context.Context) ([]source.TeamMeta, error) {
	return []source.TeamMeta{{Name: "Release crew", SavedAt: 2, NodeCount: 3, TerminalCount: 2}}, nil
}
func (t *teamSource) RoleList(context.Context) ([]source.AgentRole, error) { return nil, nil }
func (t *teamSource) TeamFork(_ context.Context, spec source.TeamForkSpec) error {
	t.mu.Lock()
	t.forks = append(t.forks, spec)
	t.mu.Unlock()
	t.note("fork")
	return nil
}
func (t *teamSource) TeamSave(_ context.Context, name string, ids []string) error {
	t.note(fmt.Sprintf("save %s %d", name, len(ids)))
	return nil
}
func (t *teamSource) TemplateImport(_ context.Context, team string) error {
	t.note("template " + team)
	return nil
}
func (t *teamSource) ServingList(context.Context) ([]source.ServedTeam, error) { return nil, nil }
func (t *teamSource) ServingSessions(context.Context) ([]source.ServingSession, error) {
	return nil, nil
}

func face(paid bool) string {
	access, price := "account", ""
	if paid {
		access, price = "paid", `,"priceUsd":"5"`
	}
	return fmt.Sprintf(`{"name":"Research İ crew","serviceId":"s1","slug":"bob","door":"Orch","access":%q%s,"version":1,"agents":3,"paymentRails":["x402"]}`, access, price)
}

func (t *teamSource) ServeBrowse(context.Context, string) (json.RawMessage, error) {
	return json.RawMessage(`{"ok":false,"reason":"not-account"}`), nil
}
func (t *teamSource) ServeInspect(_ context.Context, link string) (json.RawMessage, error) {
	t.note("inspect " + link)
	if link == "nowhere" {
		return json.RawMessage(`{"ok":false,"reason":"not-serving"}`), nil
	}
	return json.RawMessage(`{"ok":true,"face":` + face(strings.Contains(link, "paid")) + `}`), nil
}

const quoted = `{"kind":"pay","rails":[{"rail":"x402","price":"5","asset":"USDC","chain":"base","payTo":"0xab","expiry":0,"shown":"x402-terms/1|base|8453|5000000|0xab|0xcd|60|USDC|2"}]}`

func (t *teamSource) ServeGate(_ context.Context, link, intent string) (json.RawMessage, error) {
	t.note("gate " + intent)
	return json.RawMessage(`{"ok":true,"door":"direct","phase":` + quoted + `,"wallet":{"address":"0x1234567890abcdef"}}`), nil
}
func (t *teamSource) ServeCheckout(context.Context, string) (json.RawMessage, error) {
	if t.checkout != "" {
		return json.RawMessage(t.checkout), nil
	}
	return json.RawMessage(`{"ok":false,"reason":"unavailable"}`), nil
}
func (t *teamSource) ServeSettle(_ context.Context, _, rail, _, shown string) (json.RawMessage, error) {
	t.note("settle " + rail + " " + shown)
	return json.RawMessage(`{"ok":true,"phase":{"kind":"open"}}`), nil
}
func (t *teamSource) ServeImport(_ context.Context, link string, paid *source.Paid) (json.RawMessage, error) {
	if paid != nil {
		t.note(fmt.Sprintf("import %s %s %s %s", link, paid.Price, paid.Asset, paid.Rail))
	} else {
		t.note("import " + link)
	}
	return json.RawMessage(`{"ok":true,"node":{"id":"n","position":{"x":0,"y":0}}}`), nil
}

func runTeams(t *testing.T) (*Store, *teamSource, *ui.Tester, func()) {
	src := &teamSource{accountSource: &accountSource{fx: loadFixture(t)}}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	t.Cleanup(cancel)
	updates := make(chan func(), 64)
	s := &Store{stop: StopWorkspaces}
	s.Run(ctx, src, func(fn func()) { updates <- fn })
	tt := ui.NewTester(s.View, 1180, 900)
	settle := func() {
		for {
			select {
			case fn := <-updates:
				fn()
			case <-time.After(200 * time.Millisecond):
				tt.Frame()
				return
			}
		}
	}
	settle()
	return s, src, tt, settle
}

func click(t *testing.T, tt *ui.Tester, settle func(), labels ...string) {
	t.Helper()
	for _, l := range labels {
		if err := tt.Click(l); err != nil {
			t.Fatalf("click %q: %v\n%q", l, err, tt.Texts())
		}
		settle()
	}
}

// The board's selection (RosterPanel.tsx, popover): SELECT, tick, then FORK TEAM and SAVE TEAM on the picked.
func TestTeamForkAndSave(t *testing.T) {
	s, src, tt, settle := runTeams(t)
	boardSelect(t, tt, settle)
	// Nothing picked: the team acts stand still.
	click(t, tt, settle, "SAVE TEAM")
	if s.teams.save != nil {
		t.Fatal("SAVE TEAM opened with nothing picked")
	}
	// Another workspace's agent is not ticked: the row says where it lives.
	find := func(q string) { s.board.query = q; tt.Frame(); settle() }
	find("Writer")
	click(t, tt, settle, "Writer")
	if !tt.HasText("“Writer” lives in Docs Site — switch there to clip it") || s.board.pick.has("ds-writer") {
		t.Fatalf("foreign pick: %+v %q", s.board.pick, tt.Texts())
	}
	find("Planner")
	click(t, tt, settle, "Planner")
	find("Reviewer")
	click(t, tt, settle, "Reviewer")
	if !tt.HasText("2 SELECTED") {
		t.Fatalf("count: %q", tt.Texts())
	}
	click(t, tt, settle, "FORK TEAM")
	if s.teams.fork == nil || !tt.HasText("LIVE CANVAS") || !tt.HasText("FORK DIRECTORIES") {
		t.Fatalf("picker: %q", tt.Texts())
	}
	want := 2
	click(t, tt, settle, "Fork name")
	tt.Type("中文 fork")
	tt.Frame()
	tt.Key(0, ui.KeyEnter)
	settle()
	src.mu.Lock()
	forks := append([]source.TeamForkSpec{}, src.forks...)
	src.mu.Unlock()
	if f := s.teams.fork; f != nil {
		t.Logf("still open: busy=%v problem=%q included=%d nothing=%v", f.busy, f.problem, len(f.included), f.nothingIncluded())
	}
	if len(forks) != 1 || len(forks[0].NodeIDs) != want || !forks[0].Worktree || forks[0].Name != "中文 fork" || s.teams.fork != nil {
		t.Fatalf("forks %+v (want %d nodes)", forks, want)
	}
	for _, id := range forks[0].NodeIDs {
		if id != "rr-planner" && id != "rr-reviewer" {
			t.Fatalf("forked %q, not a pick", id)
		}
	}
	// The sheet gone, the board is back with its pick.
	if s.board == nil || !tt.HasText("2 SELECTED") {
		t.Fatalf("board after fork: %q", tt.Texts())
	}
	click(t, tt, settle, "SAVE TEAM", "Team name")
	tt.Type("Night shift 🌙")
	tt.Frame()
	tt.Key(0, ui.KeyEnter)
	settle()
	if got := src.called(); got[len(got)-1] != fmt.Sprintf("save Night shift 🌙 %d", want) {
		t.Fatalf("calls %q", got)
	}
	if !tt.HasText("Saved team Night shift 🌙. New workspace now offers it under FROM TEMPLATE.") {
		t.Errorf("toast: %q", tt.Texts())
	}
}

func TestImportServedTeam(t *testing.T) {
	s, src, tt, settle := runTeams(t)
	openImport(t, s, tt, settle)
	if !tt.HasText("Release crew") || !tt.HasText("2 agents · 3 cards · saved here, only you see it") {
		t.Fatalf("shelf: %q", tt.Texts())
	}
	click(t, tt, settle, "Served team address")
	tt.Type("nowhere")
	tt.Frame()
	click(t, tt, settle, "LOOK UP")
	if !tt.HasText("Nobody is serving a team at that address.") {
		t.Fatalf("refusal: %q", tt.Texts())
	}
	click(t, tt, settle, "Served team address")
	for range len("nowhere") {
		tt.Key(0, ui.KeyBackspace)
	}
	tt.Type("10.0.0.2:8639/paid-crew")
	tt.Frame()
	click(t, tt, settle, "LOOK UP")
	if !tt.HasText("5 USD · a seat — the next step shows the terms") {
		t.Fatalf("face: %q", tt.Texts())
	}
	click(t, tt, settle, "CONTINUE — REVIEW THE TERMS")
	// The direct walk, at its pay step: the terms, the wallet chip, the price on the primary.
	if !tt.HasText("◈ " + fillCopy(mkt("mkt.pay.rail.usdc"), map[string]string{"wallet": "0x1234…cdef"})) {
		t.Fatalf("gate: %q", tt.Texts())
	}
	pay := fillCopy(mkt("mkt.pay.action.pay"), map[string]string{"price": "5", "asset": "USDC"})
	click(t, tt, settle, pay, mkt("mkt.gate.open.action"))
	got := src.called()
	tail := got[len(got)-2:]
	if !strings.HasPrefix(tail[0], "settle x402 x402-terms/1|base") || tail[1] != "import 10.0.0.2:8639/paid-crew 5 USDC x402" {
		t.Fatalf("calls %q", got)
	}
}

func TestImportSavedTeam(t *testing.T) {
	s, src, tt, settle := runTeams(t)
	openImport(t, s, tt, settle)
	click(t, tt, settle, "Release crew")
	if got := src.called(); got[len(got)-1] != "template Release crew" || s.teams.imp != nil {
		t.Fatalf("calls %q", got)
	}
}
