package app

import (
	"encoding/json"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// footWorld is a store with one artifact card ("copy", v2 of 3, one open thread) and the cards in `asks` handed over.
type footSource struct {
	*handoffSource
	source.ArtifactDesk
}

func footWorld(t *testing.T, asks string) (*Store, *handoffSource, Card) {
	t.Helper()
	hand := &handoffSource{back: make(chan [2]string, 4)}
	src := footSource{handoffSource: hand}
	s := &Store{src: src, update: func(f func()) { f() }}
	card := Card{ID: "copy", Artifact: &CardArtifact{ID: "a_copy", Version: 2}}
	s.artDesk.init()
	s.artDesk.loadedAt[card.ID] = time.Now()
	s.artDesk.detail[card.ID] = &deskDetail{ArtifactID: "a_copy", Head: 3, Agent: "Writer", Threads: []deskThread{{
		Version: 2, Status: "open", Anchor: deskAnchor{Kind: "artifact"}, Posts: []deskPost{{Body: "Please shorten this."}},
	}}}
	if asks != "" {
		s.applyHandoffs(json.RawMessage(asks))
	}
	return s, hand, card
}

func footTester(s *Store, card Card, w, h int) *ui.Tester {
	return ui.NewTester(func(c *ui.Context) {
		RegisterFonts()
		fw, fh := c.Size()
		ui.Box(c).Size(fw, fh).Children(func() { s.artifactFoot(c, InkOf("", false), card, fw, fh) })
	}, w, h)
}

// What a card asks of the person is ONE bar at the page's foot, on a desk and on a phone:
// the agent's ask, the versions, the feedback and the way back stand together (owner 12-24).
func TestTheStateBarIsOneBarAtTheFoot(t *testing.T) {
	for _, size := range [][2]int{{1180, 700}, {390, 700}} {
		t.Run(itoa(size[0]), func(t *testing.T) {
			s, _, card := footWorld(t, `[{"cardId":"copy","reason":"read v2","agentName":"Writer"}]`)
			tt := footTester(s, card, size[0], size[1])
			tt.Frame()
			handoffShot(t, tt, "foot-ask-"+itoa(size[0]))
			bar, ok := tt.Access("Writer needs you · read v2")
			if !ok {
				t.Fatalf("no bar: %v", tt.Texts())
			}
			if foot := bar.Bounds.Y + bar.Bounds.H; foot != float32(size[1]) || bar.Bounds.Y < float32(size[1])/2 {
				t.Fatalf("the bar is not at the foot: %+v", bar.Bounds)
			}
			for _, label := range []string{"Older version", "Newer version", "Decline", "Hand back to read to Writer"} {
				key, ok := tt.Access(label)
				if !ok {
					t.Fatalf("%q is not in the bar: %v", label, tt.Texts())
				}
				if key.Bounds.Y < bar.Bounds.Y || key.Bounds.X < 0 || key.Bounds.X+key.Bounds.W > float32(size[0]) {
					t.Fatalf("%q is outside the bar: %+v in %+v", label, key.Bounds, bar.Bounds)
				}
			}
			// The feedback is asked for beside the way back, not in another corner.
			feedback := "Feedback"
			if size[0] <= 390 {
				feedback = "Feedback · 1"
			}
			if _, ok := tt.Access(feedback); !ok {
				t.Fatalf("no %q beside the way back: %v", feedback, tt.Texts())
			}
		})
	}
}

// A card that asks nothing has no bar; an artifact nobody handed over has the quiet one.
func TestTheStateBarOnlyWhenSomethingIsAsked(t *testing.T) {
	s, _, card := footWorld(t, "")
	plain := Card{ID: "page"}
	tt := ui.NewTester(func(c *ui.Context) {
		RegisterFonts()
		if got := s.artifactFoot(c, InkOf("", false), plain, 1180, 700); got != 0 {
			t.Fatalf("a plain page has a bar of %v", got)
		}
		if got := s.artifactFoot(c, InkOf("", false), card, 1180, 700); got != footRowH {
			t.Fatalf("an artifact's bar is %v tall", got)
		}
	}, 1180, 700)
	tt.Frame()
	if _, ok := tt.Access("Ask Writer to read"); !ok {
		t.Fatalf("no way to ask the agent to read: %v", tt.Texts())
	}
	if _, ok := tt.Access("Decline"); ok {
		t.Fatal("Decline on a card nobody handed over")
	}
}

// With several cards waiting, the bar says where this one stands, and handing it back shows the next.
func TestHandingBackShowsTheNextInLine(t *testing.T) {
	s, src, card := footWorld(t, `[{"cardId":"copy","reason":"read v2","agentName":"Writer"},{"cardId":"table","reason":"your move","agentName":"Host"}]`)
	tt := footTester(s, card, 390, 700)
	tt.Frame()
	handoffShot(t, tt, "foot-line-390")
	if !tt.HasText("1 / 2") {
		t.Fatalf("the bar does not say where it stands in the line: %v", tt.Texts())
	}
	must(t, tt.Click("Hand back to read to Writer"))
	select {
	case got := <-src.back:
		if got != [2]string{"copy", handBackDone} {
			t.Fatalf("handed back %v", got)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("nothing was handed back")
	}
	if s.item != "table" {
		t.Fatalf("the next card that needs the person is not shown: item %q", s.item)
	}
	if s.handoffOf("copy") != nil || s.handoffOf("table") == nil {
		t.Fatal("the line is wrong after handing one back")
	}
}

// A phone's artifact head is the desk's four keys (owner 12-24): no New tab, no holders'
// faces, no expand and no corner key over the page.
func TestAPhonesArtifactHeadIsTheSameFourKeys(t *testing.T) {
	s, tt, settle := mergedDockWorld(t, 390)
	s.openItem("rr-note")
	settle()
	if !findPrefix(tt, "Back to ") {
		t.Fatalf("no back key on the phone's artifact head: %q", tt.Texts())
	}
	for _, label := range []string{"Pin release-checklist", "Full screen", "Remove release-checklist"} {
		if _, ok := tt.Find(label); !ok {
			t.Fatalf("no %q key on the phone's artifact head", label)
		}
	}
	for _, gone := range []string{"Expand", "Used by Planner", "New tab"} {
		if _, ok := tt.Find(gone); ok {
			t.Errorf("the phone's artifact head still has %q", gone)
		}
	}
}
