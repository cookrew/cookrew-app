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
	// A team is picked from what a search found (the Board is only its search, owner 12-08).
	click(t, tt, settle, "Search the board")
	tt.Type("e")
	settle()
	click(t, tt, settle, "SELECT")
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
		case "POST /api/serve/browse":
			return map[string]any{"ok": false, "reason": "not-account"}
		case "POST /api/serve/inspect":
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
	if !slices.Contains(calls, "POST /api/serve/inspect") {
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
