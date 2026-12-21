package app

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
)

type markDeskSource struct {
	source.Source
	source.ArtifactDesk
	comments chan map[string]any
}

func (m markDeskSource) DeskComment(_ context.Context, _ string, input map[string]any) (json.RawMessage, error) {
	m.comments <- input
	return json.RawMessage(`{}`), nil
}

func TestThePageSaysAMarkOrThatItStopped(t *testing.T) {
	m, stopped := markOf(map[string]any{"box": []any{0.1, -0.2, 0.5, 1.4}, "underText": "  Continue  "})
	if m == nil || stopped || m.Box != [4]float64{0.1, 0, 0.5, 1} || m.UnderText != "Continue" {
		t.Fatalf("mark %+v stopped %v", m, stopped)
	}
	if m, stopped := markOf(map[string]any{"cancelled": true}); m != nil || !stopped {
		t.Fatal("a cancelled mark was read as one")
	}
	if m, stopped := markOf(nil); m != nil || stopped {
		t.Fatal("nothing yet was read as something")
	}
}

func TestACommentOnAMarkCarriesTheBoxAndItsWords(t *testing.T) {
	src := markDeskSource{comments: make(chan map[string]any, 1)}
	s := &Store{src: src, update: func(f func()) { f() }}
	s.artDesk.init()
	card := Card{ID: "c1", Artifact: &CardArtifact{ID: "a_1", Version: 2}}
	s.artDesk.mark["c1"] = &deskMark{Box: [4]float64{0.1, 0.2, 0.3, 0.4}, UnderText: "Continue"}
	draft := "Put the phone sign-in here"
	s.artDesk.draft["c1"] = &draft
	s.deskSend(card, 2)
	select {
	case got := <-src.comments:
		anchor := got["anchor"].(map[string]any)
		if anchor["kind"] != "mark" || anchor["description"] != "Put the phone sign-in here" || anchor["underText"] != "Continue" {
			t.Fatalf("anchor %+v", anchor)
		}
		if box := anchor["box"].([]float64); len(box) != 4 || box[3] != 0.4 {
			t.Fatalf("box %v", box)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("no comment sent")
	}
}
