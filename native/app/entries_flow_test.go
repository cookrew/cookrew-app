package app

import (
	"encoding/json"
	"slices"
	"testing"

	"github.com/egoist/mygo/ui"
)

// boardSelect is the way to a team act: the header's search box opens the
// board (BoardSearch.tsx), SELECT turns its rows into ticks (RosterPanel.tsx,
// the popover), and each name is ticked.
func boardSelect(t *testing.T, tt *ui.Tester, settle func(), names ...string) {
	t.Helper()
	click(t, tt, settle, "Search the board", "SELECT")
	if !tt.HasText("0 SELECTED") || !tt.HasText("DONE") {
		t.Fatalf("selection mode: %q", tt.Texts())
	}
	click(t, tt, settle, names...)
}

// openImport is a cookrew://install link landing (App.tsx · onDeepLink): the
// import sheet with its field empty, through import-request.ts's seam.
func openImport(t *testing.T, s *Store, tt *ui.Tester, settle func()) {
	t.Helper()
	if !s.RequestImport("") {
		t.Fatal("no import sheet answered")
	}
	settle()
	if s.teams.imp == nil {
		t.Fatalf("no sheet: %q", tt.Texts())
	}
}

// SELECT and DONE: the ticks come and go, a pick survives DONE only until the board closes.
func TestBoardSelectionMode(t *testing.T) {
	s, _, tt, settle := runTeams(t)
	boardSelect(t, tt, settle, "Planner")
	if !slices.Equal(s.board.pick.picked, []string{"rr-planner"}) || !tt.HasText("1 SELECTED") {
		t.Fatalf("pick %+v", s.board.pick)
	}
	click(t, tt, settle, "Planner") // again: unticked
	if len(s.board.pick.picked) != 0 {
		t.Fatalf("untick %+v", s.board.pick)
	}
	// A browser of this canvas ticks with no workspace check (openElement).
	// The first in the canvas's order, which is the board's (RosterPanel.tsx · elements).
	var browser *boardRow
	for _, r := range s.boardRows(s.board) {
		if r.kind == "browser" && r.name == "Release notes" {
			browser = &r
			break
		}
	}
	if browser == nil {
		t.Fatal("no browser row in the fixture")
	}
	click(t, tt, settle, browser.name)
	if !slices.Equal(s.board.pick.picked, []string{browser.id}) || !tt.HasText("1 SELECTED") || s.item != "" {
		t.Fatalf("element pick %+v item %q: %q", s.board.pick, s.item, tt.Texts())
	}
	click(t, tt, settle, "DONE")
	if tt.HasText("SELECTED") || !tt.HasText("SELECT") {
		t.Fatalf("done: %q", tt.Texts())
	}
	tt.Key(0, ui.KeyEscape)
	settle()
	if s.board != nil {
		t.Fatal("board still open")
	}
}

// The Seats tab's OPEN on a held seat: the account sheet steps aside and the
// import sheet opens on the team's address, already looking it up.
func TestSeatsOpenTeam(t *testing.T) {
	team := "@bob/İstanbul-crew"
	f := &accountFixture{handle: func(channel string, args []json.RawMessage) any {
		switch channel {
		case "account:status":
			return map[string]any{"username": "fixture", "displayName": "Fixture 中文", "requests": 0}
		case "account:profile":
			return ok(map[string]any{"username": "fixture", "displayName": "Fixture 中文", "claimedAt": 0, "devices": []any{}})
		case "account:admittedDevices":
			return []any{}
		case "account:seats":
			return ok(map[string]any{"serving": []any{}, "held": []any{map[string]any{"seat": map[string]any{
				"id": "seat-9", "team": team, "account": "fixture", "source": "granted", "by": "bob 🚀", "createdAt": 1}}}})
		case "account:requests":
			return map[string]any{"pending": []any{}, "answered": []any{}}
		case "serve:browse":
			return map[string]any{"ok": false, "reason": "not-account"}
		case "serve:inspect":
			return map[string]any{"ok": false, "reason": "not-serving"}
		}
		return nil
	}}
	h := newAccountHarness(t, f)
	h.wait("F中")
	h.click(avatarTitle("fixture", 0))
	h.wait("@FIXTURE")
	h.click(tabSeats)
	h.wait("OPEN") // the held seat's row, once account:seats answers
	h.click("OPEN")
	if h.s.account.sheet != nil {
		t.Fatal("the account sheet stayed over the import sheet")
	}
	if h.s.teams.imp == nil || h.s.teams.imp.link != team {
		t.Fatalf("import sheet %+v", h.s.teams.imp)
	}
	h.wait("Nobody is serving a team at that address.")
	f.mu.Lock()
	calls := slices.Clone(f.calls)
	f.mu.Unlock()
	if !slices.Contains(calls, "serve:inspect") {
		t.Fatalf("no look-up: %q", calls)
	}
}

// Where no import sheet answers, OPEN is not drawn and a request says so.
func TestImportRequestUnanswered(t *testing.T) {
	s := &Store{}
	if s.RequestImport("@a/b") || s.teams.imp != nil {
		t.Fatal("answered with no Serve source")
	}
}
