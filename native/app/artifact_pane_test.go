package app

import (
	"strings"
	"testing"

	"github.com/egoist/mygo/ui"
)

// THE ARTIFACT'S CARD AND WHERE IT STANDS (owner 12-25): one card on the window an agent's card
// stands on, beside the conversation where a desk has room, over it elsewhere; the pinned one
// by default; and no other renderer of an artifact's page.

// paneWorld is the shipped Agents page, w wide, with the fixture's page pinned.
func paneWorld(t *testing.T, w int) (*Store, *ui.Tester, func()) {
	t.Helper()
	s, tt, settle := chatFullWorld(t, w)
	pinCard(t, s, "rr-browser")
	settle()
	return s, tt, settle
}

// itemBeside is whether the artifact the person opened stands beside the conversation.
func (s *Store) itemBeside() bool { return s.item != "" && s.twoPanes() }

func wantLabels(t *testing.T, tt *ui.Tester, where string, labels ...string) {
	t.Helper()
	for _, label := range labels {
		if _, ok := tt.Find(label); !ok {
			t.Errorf("%s: no %q: %q", where, label, tt.Texts())
		}
	}
}

// A desk with room keeps the conversation at the left and stands the pinned artifact's card at
// its right: the box stays the conversation's, nothing floats over the page, » hides the card
// and the key at the conversation's edge brings it back, both kept.
func TestThePinnedArtifactIsACardBesideTheConversation(t *testing.T) {
	s, tt, settle := paneWorld(t, 1440)
	shelfShot(tt, "pane-docked.png")
	if s.item != "" || s.pane.shown != "rr-browser" {
		t.Fatalf("item %q, shown %q: want the pinned page as the pane's own card", s.item, s.pane.shown)
	}
	if !s.agentsChatOn() || !s.oneBarOn() {
		t.Fatal("the pinned card took the chat page's box")
	}
	wantLabels(t, tt, "the pane's own card", "Unpin Release notes", "Hide Release notes", "Full screen", "Remove Release notes")
	if findPrefix(tt, "Back to ") {
		t.Error("the pane's own card has a way back, to nowhere")
	}
	if tt.HasText("PINNED ARTIFACTS") {
		t.Error("the pinned panel is still drawn")
	}
	ws := s.paneWorkspace()
	must(t, tt.Click("Hide Release notes"))
	settle()
	shelfShot(tt, "pane-hidden.png")
	if s.pane.shown != "" || !s.panePrefOf(ws).Folded {
		t.Fatalf("» left %q standing (folded %v)", s.pane.shown, s.panePrefOf(ws).Folded)
	}
	must(t, tt.Click("Show Release notes"))
	settle()
	if s.pane.shown != "rr-browser" || s.panePrefOf(ws).Folded {
		t.Fatalf("the edge's key left %q standing (folded %v)", s.pane.shown, s.panePrefOf(ws).Folded)
	}
	// A press on its Shelf row while it is hidden shows it too, and opens nothing over it.
	s.foldPane(true)
	s.openItem("rr-browser")
	settle()
	if s.item != "" || s.pane.shown != "rr-browser" {
		t.Fatalf("opening the hidden pinned card: item %q, shown %q", s.item, s.pane.shown)
	}
}

// An artifact opened beside an agent in full keeps the agent: the two are apart, the box still
// speaks to the agent, both cards stand on the one window, and ‹ gives the place back to the
// pinned card.
func TestAnArtifactOpensBesideTheAgentInFull(t *testing.T) {
	s, tt, settle := paneWorld(t, 1440)
	a, _ := chatTwoAgents(t, s)
	s.openFull(a.ID)
	settle()
	s.openItem("rr-note")
	settle()
	shelfShot(tt, "pane-beside-agent.png")
	if s.full != a.ID || s.item != "rr-note" {
		t.Fatalf("agent %q and item %q, want %s with the note beside it", s.full, s.item, a.Name)
	}
	if !s.itemBeside() || s.itemAlone() || !s.fullInActive() {
		t.Fatalf("beside %v, alone %v, agent in its column %v", s.itemBeside(), s.itemAlone(), s.fullInActive())
	}
	if !s.oneBarOn() {
		t.Fatal("the card beside the agent took the box")
	}
	if to, _ := s.promptTo(); to != a.ID {
		t.Fatalf("the box speaks to %q, want the agent in full", to)
	}
	wantLabels(t, tt, "the two cards", "Close "+a.Name, "Pin release-checklist", "Back to Release notes", "Full screen", "Remove release-checklist")
	must(t, tt.Click("Back to Release notes"))
	settle()
	if s.item != "" || s.pane.shown != "rr-browser" || s.full != a.ID {
		t.Fatalf("‹ left item %q, shown %q, agent %q", s.item, s.pane.shown, s.full)
	}
	// The agent's ⤢ takes the whole stage: the card the person opened gives way.
	s.openItem("rr-note")
	settle()
	must(t, tt.Click("Expand"))
	settle()
	if s.item != "" || !s.fullMax || s.pane.shown != "" {
		t.Fatalf("⤢: item %q, max %v, shown %q", s.item, s.fullMax, s.pane.shown)
	}
}

// With no room for both, the card the person opened takes the conversation's column: no box
// under it (L267), the pinned card never takes that place unasked, and closing the card shows
// the agent again, where it was.
func TestANarrowDeskGivesTheCardTheConversationsColumn(t *testing.T) {
	s, tt, settle := paneWorld(t, 1000)
	if s.twoPanes() {
		t.Fatalf("a desk %v wide has room for two: active %v", s.stageW, s.activeWidth())
	}
	if s.pane.shown != "" {
		t.Fatalf("the pinned card took the conversation's place unasked: %q", s.pane.shown)
	}
	a, _ := chatTwoAgents(t, s)
	s.openFull(a.ID)
	settle()
	s.openItem("rr-note")
	settle()
	shelfShot(tt, "pane-narrow.png")
	if s.full != a.ID || !s.itemAlone() || s.oneBarOn() {
		t.Fatalf("agent %q, alone %v, box %v", s.full, s.itemAlone(), s.oneBarOn())
	}
	if _, ok := tt.Find("Close " + a.Name); ok {
		t.Error("the agent's card is drawn under the artifact's")
	}
	must(t, tt.Click("Back to "+a.Name))
	settle()
	if s.item != "" || s.full != a.ID {
		t.Fatalf("‹ left item %q and agent %q", s.item, s.full)
	}
	wantLabels(t, tt, "the agent again", "Close "+a.Name)
	// Asked for while the card stands over it, the agent shows: the card gives way.
	s.openItem("rr-note")
	settle()
	s.openFull(a.ID)
	settle()
	if s.item != "" || s.full != a.ID {
		t.Fatalf("the agent asked for under a card: item %q, agent %q", s.item, s.full)
	}
}

// A phone: the card is a sheet over the whole stage with its grabber and the same keys; the
// agent in full stays under it and shows again as the card closes.
func TestAPhonesCardIsASheetOverTheAgent(t *testing.T) {
	s, tt, settle := paneWorld(t, 390)
	if s.pane.shown != "" {
		t.Fatalf("a phone shows the pinned card unasked: %q", s.pane.shown)
	}
	a, _ := chatTwoAgents(t, s)
	s.openFull(a.ID)
	settle()
	s.openItem("rr-note")
	settle()
	shelfShot(tt, "pane-phone.png")
	if s.full != a.ID || !s.itemAlone() || s.itemInActive() {
		t.Fatalf("agent %q, alone %v, in the page %v", s.full, s.itemAlone(), s.itemInActive())
	}
	wantLabels(t, tt, "a phone's card", "Pull down to close", "Pin release-checklist", "Back to "+a.Name, "Full screen", "Remove release-checklist")
	s.openItem("")
	settle()
	if s.full != a.ID || s.item != "" {
		t.Fatalf("closing the sheet left agent %q, item %q", s.full, s.item)
	}
}

// The menu's block is the standing card's, the pane's own pinned one too: the head keeps four
// keys, so a page's way to a real browser is here, with what the head's first key does.
func TestTheMenuSpeaksOfTheCardThatStands(t *testing.T) {
	s, tt, settle := paneWorld(t, 1440)
	var opened []string
	prev := externalOpener
	externalOpener = func(href string) { opened = append(opened, href) }
	t.Cleanup(func() { externalOpener = prev })
	ws := s.paneWorkspace()

	must(t, tt.Click("More"))
	settle()
	wantLabels(t, tt, "the pinned card's menu", "Open in your browser", "Hide", "Remove artifact")
	must(t, tt.Click("Open in your browser"))
	settle()
	if len(opened) != 1 || !strings.Contains(opened[0], "notes.example") {
		t.Fatalf("the pinned page was handed over as %q", opened)
	}
	must(t, tt.Click("More"))
	settle()
	must(t, tt.Click("Hide"))
	settle()
	if s.pane.shown != "" || !s.panePrefOf(ws).Folded {
		t.Fatalf("the menu's Hide left %q standing (folded %v)", s.pane.shown, s.panePrefOf(ws).Folded)
	}
	// Hidden, no card stands: the menu has no artifact's block.
	must(t, tt.Click("More"))
	settle()
	if _, ok := tt.Find("Remove artifact"); ok {
		t.Error("the menu speaks of an artifact with no card standing")
	}
	s.moreOpen = false
	// One the person opened: Back, which closes it; a note has no real browser to go to.
	s.openItem("rr-note")
	settle()
	must(t, tt.Click("More"))
	settle()
	wantLabels(t, tt, "an opened card's menu", "Back", "Remove artifact")
	if _, ok := tt.Find("Open in your browser"); ok {
		t.Error("a note is offered to a real browser")
	}
	must(t, tt.Click("Back"))
	settle()
	if s.item != "" {
		t.Fatalf("the menu's Back left %q open", s.item)
	}
}

// A trial run is driven a line at a time (p8_drive.go): the standing card's full screen, the
// pane hidden and shown, and back.
func TestDriveWalksTheCardsForms(t *testing.T) {
	s, _, settle := paneWorld(t, 1440)
	drive := func(line, want string) {
		t.Helper()
		if got := s.Drive(line); got != want {
			t.Fatalf("%s: %q, want %q", line, got, want)
		}
		settle()
	}
	drive("full", "")
	if !s.browser.full || s.browser.id != "rr-browser" {
		t.Fatalf("full: full screen %v of %q, want the pinned page's", s.browser.full, s.browser.id)
	}
	drive("full", "")
	if s.browser.full {
		t.Fatal("full again did not leave full screen")
	}
	drive("pane hide", "")
	if s.pane.shown != "" {
		t.Fatalf("pane hide left %q standing", s.pane.shown)
	}
	drive("full", "no artifact's card stands")
	drive("pane show", "")
	drive("item rr-note", "")
	drive("back", "")
	if s.item != "" || s.pane.shown != "rr-browser" {
		t.Fatalf("back left item %q, shown %q", s.item, s.pane.shown)
	}
	drive("pane sideways", "pane hide | pane show")
}

// The line between the two drags the card's width; each keeps its least, and it is kept.
func TestThePanesWidthIsThePersonsWithinBounds(t *testing.T) {
	s, tt, settle := paneWorld(t, 1440)
	active := s.activeWidth()
	if got, want := s.paneWidth(active), active-max(paneConvMinW, float32(int(active*paneConvPart))); got != want {
		t.Fatalf("the card is %v wide by default, want %v of %v", got, want, active)
	}
	ws := s.paneWorkspace()
	for _, tc := range []struct{ asked, want float32 }{{5000, active - paneConvMinW}, {10, paneMinW}, {600, 600}} {
		s.holdPanePref(ws, panePref{Width: float64(tc.asked)})
		if got := s.paneWidth(active); got != tc.want {
			t.Errorf("asked %v wide: %v, want %v", tc.asked, got, tc.want)
		}
	}
	settle()
	line, ok := tt.Find("Resize the artifact card")
	if !ok {
		t.Fatalf("no line to drag: %q", tt.Texts())
	}
	x, y := line.X+line.W/2, line.Y+line.H/2
	tt.Press(x, y)
	tt.Move(x-60, y)
	tt.Move(x-120, y)
	tt.Release(x-120, y)
	settle()
	if got := s.panePrefOf(ws).Width; got <= 600 {
		t.Fatalf("dragged 120 left, the card is %v wide, want wider than 600", got)
	}
}

// One page stream: a page no card asked for is let go, after two frames of grace.
func TestAPageNoCardShowsIsNotStreamed(t *testing.T) {
	s := &Store{}
	s.cast = &castView{id: "page"}
	s.castAsked = true
	s.castSweep()
	if s.cast == nil || s.castAsked {
		t.Fatal("a stream asked for this frame was let go, or its asking kept")
	}
	s.castSweep()
	if s.cast == nil {
		t.Fatal("one frame unasked ended the stream: a walk between views would dial it twice")
	}
	s.castSweep()
	if s.cast != nil {
		t.Fatal("a page no card showed for two frames is still streamed")
	}
}

// A long deck says where it stands instead of overflowing its card with pips.
func TestALongDecksPagerCounts(t *testing.T) {
	s, tt, settle := paneWorld(t, 390)
	s.openItem("rr-note")
	settle()
	if _, ok := tt.Find("Next"); ok {
		t.Error("a phone's short deck has arrows: it pages with the thumb on its pips")
	}
	ws := s.openWorkspace()
	for i := 0; i < 40; i++ {
		ws.Loose = append(ws.Loose, FleetAttachment{ID: "extra-" + itoa(i), Kind: "note", Title: "Extra " + itoa(i)})
	}
	settle()
	shelfShot(tt, "pager-count.png")
	ids, _, _ := s.itemDeck()
	if len(ids) < 40 {
		t.Fatalf("the deck has %d artifacts", len(ids))
	}
	if !findPrefix(tt, itoa(indexOf(ids, "rr-note")+1)+" / "+itoa(len(ids))) {
		t.Fatalf("a deck of %d shows no count: %q", len(ids), tt.Texts())
	}
	wantLabels(t, tt, "a long deck", "Previous", "Next")
}

func indexOf(ids []string, id string) int {
	for i, v := range ids {
		if v == id {
			return i
		}
	}
	return -1
}

// The app as it ships (the flat look, the dock at the stage's left) wears the same two cards:
// the pinned card beside the conversation, a card beside an agent in full, and a phone's sheet.
func TestTheCardsAsTheAppShips(t *testing.T) {
	asShipped(t)
	for _, w := range []int{1440, firstWindowW, 390} {
		s, tt, settle := paneWorld(t, w)
		k := mobileInk(InkOf("ink", false), float32(w))
		setFaceLook(k)
		settle()
		shelfShot(tt, "look-docked-"+itoa(w)+".png")
		a, _ := chatTwoAgents(t, s)
		s.openFull(a.ID)
		settle()
		s.openItem("rr-note")
		settle()
		shelfShot(tt, "look-beside-agent-"+itoa(w)+".png")
		if s.full != a.ID || s.item != "rr-note" {
			t.Fatalf("w %d: agent %q, item %q", w, s.full, s.item)
		}
	}
}

// The app's first window has room for the conversation and an artifact's card side by side,
// on each kind of machine it shows: the pinned card stands docked there without a press.
func TestTheFirstWindowHasRoomForTheConversationAndACard(t *testing.T) {
	asShipped(t)
	onEverySource(t, firstWindowW, func(t *testing.T, sw *sourceWorld) {
		s, tt := sw.s, sw.tt
		pinCard(t, s, "rr-browser")
		sw.settle()
		if !s.twoPanes() {
			t.Fatalf("the first window has %v for the conversation and a card, which need %v", s.activeWidth(), float32(paneConvMinW+paneMinW))
		}
		if _, ok := tt.Find("Resize the artifact card"); !ok {
			t.Fatalf("the pinned card does not stand beside the conversation: %q", tt.Texts())
		}
	})
}
