package app

import (
	"encoding/json"
	"testing"

	"github.com/egoist/mygo/ui"
)

func needWorld(t *testing.T, w int, cards ...handoff) (*Store, *ui.Tester, func()) {
	t.Helper()
	s, tt, settle := mergedDockWorld(t, w)
	front := s.frontWorkspace()
	if front == nil {
		t.Fatal("the fixture has no open workspace")
	}
	for i := range cards {
		cards[i].WorkspaceID = front.ID
	}
	list, _ := json.Marshal(cards)
	s.applyHandoffs(list)
	settle()
	handoffShot(t, tt, "need-line-"+itoa(w)+"-"+itoa(len(cards)))
	return s, tt, settle
}

// Whatever the feed shows, the cards that need the person stand in one line over the prompt
// box: the first of them, how many more wait, and one press opens it (owner 12-24).
func TestTheCardsThatNeedYouStandOverTheBox(t *testing.T) {
	for _, w := range []int{1180, 390} {
		t.Run(itoa(w), func(t *testing.T) {
			s, tt, settle := needWorld(t, w,
				handoff{CardID: "rr-browser", CardName: "Release notes", AgentName: "Planner", Reason: "Sign in to GitHub"},
				handoff{CardID: "rr-note", CardName: "release-checklist", AgentName: "Checker", Reason: "read the list"})
			if !s.needStripShown() {
				t.Fatal("no line over the box though two cards need the person")
			}
			must(t, tt.Click("1 more need you"))
			settle()
			if s.p6.pending != "artifacts" {
				t.Fatalf("the count opened %q, not the artifacts list", s.p6.pending)
			}
			s.p6.pending = ""
			settle()
			must(t, tt.Click("Planner needs you · Sign in to GitHub. Open Release notes"))
			settle()
			if s.item != "rr-browser" {
				t.Fatalf("the line opened %q", s.item)
			}
			if s.needStripShown() {
				t.Fatal("the line stays over the box while its card is open and says so itself")
			}
		})
	}
}

// Nothing handed over: no line, and the feed keeps its room.
func TestNoLineOverTheBoxWhenNothingNeedsYou(t *testing.T) {
	s, tt, _ := needWorld(t, 390)
	if s.needStripShown() || tt.HasText("Open") && tt.HasText("needs you ·") {
		t.Fatalf("a line stands over the box with nothing handed over: %v", tt.Texts())
	}
}

// A page under its agent's turn is a card that opens on one press; one that needs the person says so.
func TestAPageIsACardUnderItsTurn(t *testing.T) {
	items := []FleetAttachment{{ID: "n1", Kind: "note", Title: "notes"}, {ID: "b1", Kind: "browser", Title: "Docs"}, {ID: "b2", Kind: "browser", Title: "Table"}}
	s := &Store{}
	if got := s.chatArtifactLead(items); got != 1 {
		t.Fatalf("the card is item %d, not the first page", got)
	}
	s.handoffs = []handoff{{CardID: "b2", AgentName: "Host", Reason: "your move"}}
	if got := s.chatArtifactLead(items); got != 2 {
		t.Fatalf("the card is item %d, not the page that needs the person", got)
	}
	if got := s.chatArtifactLead(items[:1]); got != -1 {
		t.Fatalf("a turn of notes has a card: %d", got)
	}
}

// The capsule's artifacts list holds only what needs the person or changed: one nobody touched
// stays on the Shelf, an ALL away (owner 12-25).
func TestTheArtifactsListLeavesOutTheUntouched(t *testing.T) {
	for _, w := range []int{1180, 390} {
		t.Run(itoa(w), func(t *testing.T) {
			s, tt, settle := mergedDockWorld(t, w)
			named := func() map[string]int {
				out := make(map[string]int)
				for _, n := range tt.AccessAll() {
					out[n.Name]++
				}
				return out
			}
			listed := make(map[string]bool)
			for _, a := range s.dockPending().items {
				listed[a.ID] = true
			}
			before := named()
			s.p6.pending = "artifacts"
			settle()
			handoffShot(t, tt, "artifacts-list-"+itoa(w))
			after := named()
			ws, untouched := s.openWorkspace(), 0
			for _, it := range s.shelfOf(ws, s.chatStations(ws)) {
				if listed[it.t.ID] {
					continue
				}
				untouched++
				row := map[bool]string{true: "Browser", false: "Note"}[it.t.Kind == "browser"] + ": " + it.t.Title
				if after[row] > before[row] {
					t.Errorf("%q is in the list and nobody touched it", row)
				}
			}
			if untouched == 0 {
				t.Fatal("the fixture has no untouched artifact")
			}
		})
	}
}

// The pinned artifacts' rail ends over the line of cards that need the person: the line is as
// wide as the box and ran under the rail's foot (0.8.278, seen in the release package).
func TestThePinnedRailEndsOverTheLine(t *testing.T) {
	s, _, _ := needWorld(t, 1180)
	plain := s.rail.pd.stageH
	s, _, _ = needWorld(t, 1180, handoff{CardID: "rr-browser", CardName: "Release notes", AgentName: "Planner", Reason: "Sign in to GitHub"})
	if got, want := s.rail.pd.stageH, plain-needStripH-8; got != want {
		t.Fatalf("the rail's room is %v high with a card waiting, want %v (%v with none)", got, want, plain)
	}
}
