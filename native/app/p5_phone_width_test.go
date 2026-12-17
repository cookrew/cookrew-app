package app

import (
	"testing"

	"github.com/cookrew/cookrew-app/native/core/console"
	"github.com/egoist/mygo/ui"
)

// THE PAIR AND INVITE PAGES FIT A PHONE (owner 12-09, S24 screenshot): both were laid out
// 480 wide at (w-520)/2+20, which is left of a 412-wide screen, so every line was cut.
func TestPairAndInvitePagesFitAPhone(t *testing.T) {
	const w, h = 390, 844
	inside := func(tt *ui.Tester, what string) {
		t.Helper()
		r, ok := tt.Find(what)
		if !ok {
			t.Fatalf("%q is not on the page: %q", what, tt.Texts())
		}
		// The visible box is clipped to the window: a line that ran off shows as the whole
		// width from 0. Inside the page's 20s it is whole.
		if r.X < 19.5 || r.X+r.W > w-19.5 {
			t.Fatalf("%q is cut by a %d-wide screen: visible from x %.1f, %.1f wide", what, w, r.X, r.W)
		}
	}
	k := InkOf("ink", false)
	page := &p5PairPage{}
	who := console.SessionState{Status: console.StatusIn, Username: "drej"}
	pair := ui.NewTester(func(c *ui.Context) {
		p5PairDraw(c, k, page, who, "", func() {}, func() {}, func() {})
	}, w, h)
	pair.Frame()
	inside(pair, p5PageHead)
	inside(pair, p5PageLead)

	invite := ui.NewTester(func(c *ui.Context) {
		p5InviteView(c, k, p5InviteState{kind: "signed-out"}, false, false, "", 0, func() {}, func() {}, func() {}, func() {}, func() {})
	}, w, h)
	invite.Frame()
	inside(invite, ProductName)
	inside(invite, p5InvitedNoName)
}
