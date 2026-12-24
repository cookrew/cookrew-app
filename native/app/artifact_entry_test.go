package app

import (
	"encoding/json"
	"testing"
)

func needWorld(t *testing.T, w int, cards ...handoff) (*Store, interface {
	Click(string) error
	HasText(string) bool
	Texts() []string
}, func()) {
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
