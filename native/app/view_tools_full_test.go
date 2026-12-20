package app

import "testing"

// The view's Remote desktop tool stands at the stage's top right, but not over an
// artifact or an agent in full: there that corner is the card's head, its × under it.
func TestViewToolsLeaveACardInFullAlone(t *testing.T) {
	dockMergedOn = true // the chat page as the app ships: the Shelf opens an artifact in full
	t.Cleanup(func() { dockMergedOn = false })
	src := newDeskSource(t, true)
	r, cancel := runDesk(t, src)
	defer cancel()
	r.poll("the workspace", func() bool { return r.s.Workspace != nil })
	r.poll("the tool at the stop", func() bool { _, ok := r.tt.Find("Remote desktop"); return ok })
	r.s.stop = StopAgents
	r.s.openItem("rr-screen") // a Shelf press (agents_chat_side.go · shelfPress)
	r.poll("the card in full, no tool over it", func() bool {
		_, tool := r.tt.Find("Remote desktop")
		return r.s.item == "rr-screen" && !tool
	})
}
