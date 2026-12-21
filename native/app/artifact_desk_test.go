package app

import (
	"encoding/json"
	"testing"
)

func TestADeskDetailReadsTheMachinesAnswer(t *testing.T) {
	raw := `{"artifactId":"a_1","title":"Login copy","head":3,"agent":"Atlas",
	  "versions":[{"n":1,"open":1},{"n":2,"open":0},{"n":3,"open":2}],
	  "threads":[{"id":"a_1.t1","version":3,"status":"open","anchor":{"kind":"text","quote":"Welcome"},"posts":[{"author":"drej","authorKind":"person","body":"Warmer"}]},
	             {"id":"a_1.t2","version":3,"status":"resolved","anchor":{"kind":"artifact"},"posts":[]},
	             {"id":"a_1.t3","version":1,"status":"open","anchor":{"kind":"artifact"},"posts":[]}],
	  "handoff":{"agentName":"Atlas"}}`
	var d deskDetail
	if err := json.Unmarshal([]byte(raw), &d); err != nil {
		t.Fatal(err)
	}
	if d.Head != 3 || d.Agent != "Atlas" || d.Handoff == nil || d.Threads[0].Anchor.Quote != "Welcome" {
		t.Fatalf("read %+v", d)
	}
	if got := deskOpenOn(&d, 3); got != 1 {
		t.Fatalf("open on v3 = %d, want 1 (the resolved one does not count)", got)
	}
	if got := deskOpenOn(&d, 1); got != 1 {
		t.Fatalf("open on v1 = %d, want 1", got)
	}
}

func TestTheFeedbackPanelTakesRoomOnlyWhenOpen(t *testing.T) {
	s := &Store{}
	s.artDesk.init()
	card := Card{ID: "c1", Artifact: &CardArtifact{ID: "a_1", Version: 1}}
	if w := s.deskPanelWidth(card, 1000); w != 0 {
		t.Fatalf("closed panel took %v", w)
	}
	s.artDesk.open["c1"] = true
	if w := s.deskPanelWidth(card, 1000); w != 0 {
		t.Fatalf("a panel with nothing read took %v", w)
	}
	s.artDesk.detail["c1"] = &deskDetail{ArtifactID: "a_1", Head: 1}
	if w := s.deskPanelWidth(card, 1000); w != deskPanelW {
		t.Fatalf("wide page: %v, want %v", w, deskPanelW)
	}
	if w := s.deskPanelWidth(card, 500); w != 500 {
		t.Fatalf("narrow page: %v, want the whole width", w)
	}
	if w := s.deskPanelWidth(Card{ID: "c1"}, 1000); w != 0 {
		t.Fatalf("a card with no artifact took %v", w)
	}
}

func TestAQuoteIsClipped(t *testing.T) {
	if got := clip("abcdef", 4); got != "abc…" {
		t.Fatalf("clip = %q", got)
	}
	if got := clip("设计稿", 5); got != "设计稿" {
		t.Fatalf("clip = %q", got)
	}
}

func TestOnANarrowPageThePanelTakesTheLowerPart(t *testing.T) {
	if got := deskPanelUnderH(800); got != 360 {
		t.Fatalf("tall page: %v, want 360", got)
	}
	if got := deskPanelUnderH(500); got != 250 {
		t.Fatalf("half of 500: %v", got)
	}
	if got := deskPanelUnderH(120); got != 120 {
		t.Fatalf("a page shorter than the least: %v, want all of it", got)
	}
}
