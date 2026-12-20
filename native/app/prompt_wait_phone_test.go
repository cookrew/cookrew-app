package app

import "testing"

// On a phone the agent's own menu over the box reaches over the pill beside it: at the
// box's width alone (the row less the pill) it was 256 of 390 and every option wrapped
// to three or four lines while the left of the screen stood empty.
func TestPhoneWaitMenuTakesTheBarsWidth(t *testing.T) {
	dockMergedOn = true // the one bar, the pill at the box's left, as the app ships
	t.Cleanup(func() { dockMergedOn = false })
	s, tt, cancel := slipsStore(t)
	defer cancel()
	s.shell.chatTour = "done"
	settle(tt)
	s.chatPick(chatAgentNamed(t, s, "Planner"), true)
	tt.SetSize(390, 844)
	atRest(t, s, tt)
	box, ok := tt.Access("Allow this edit to CHANGELOG.md?")
	if !ok {
		t.Fatalf("no menu over the phone's box: %q", tt.Texts())
	}
	if box.Bounds.X < 0 || box.Bounds.X+box.Bounds.W > 390 {
		t.Fatalf("the menu runs off the screen: %v", box.Bounds)
	}
	if box.Bounds.W < 330 {
		t.Fatalf("the menu is %v wide on a 390 phone, the box's width alone: %v", box.Bounds.W, box.Bounds)
	}
	if yes, ok := tt.Access("Yes"); !ok || yes.Bounds.X < box.Bounds.X {
		t.Fatalf("the first option is not inside the menu: %v %v", yes.Bounds, box.Bounds)
	}
}
