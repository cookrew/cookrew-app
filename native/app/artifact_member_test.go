package app

import "testing"

// A room member (a sandbox's guest) meets the same thing as its owner (owner 12-24: one
// interaction for both): the line over the box, the artifact it opens, and the bar at its foot
// with the key that hands it back.
func TestARoomMemberMeetsTheSameLineAndBar(t *testing.T) {
	for _, w := range []int{1180, 390} {
		t.Run(itoa(w), func(t *testing.T) {
			s, tt, settle := needWorld(t, w)
			s.member = &roomMember{owner: "anvztor", say: func(string, func(string)) {}}
			front := s.frontWorkspace()
			s.handoffs = []handoff{{CardID: "rr-browser", CardName: "Release notes", AgentName: "Checker", Reason: "read the list", WorkspaceID: front.ID}}
			settle()
			if !s.needStripShown() {
				t.Fatal("no line over a member's box though a card needs them")
			}
			must(t, tt.Click("Checker needs you · read the list. Open Release notes"))
			settle()
			handoffShot(t, tt, "member-foot-"+itoa(w))
			if s.item != "rr-browser" {
				t.Fatalf("the line opened %q for a member", s.item)
			}
			if !findPrefix(tt, "Done, hand back to Checker") {
				t.Fatalf("no hand-back key at the foot for a member: %q", tt.Texts())
			}
			if _, ok := tt.Find("Decline"); !ok {
				t.Fatalf("no Decline at the foot for a member: %q", tt.Texts())
			}
		})
	}
}
