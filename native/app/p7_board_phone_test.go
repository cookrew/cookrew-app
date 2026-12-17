package app

import (
	"context"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// p7PhoneAccountSource puts the account on the phone bar, as a signed-in Mac does.
type p7PhoneAccountSource struct{ source.Source }

func (p7PhoneAccountSource) AccountStatus(context.Context) (source.AccountStatus, error) {
	return source.AccountStatus{}, nil
}

// TestP7BoardBoxFitsPhoneBar: the open board's box at a phone's width stays
// inside the bar, from its left inset to the magnifier's right edge, instead
// of the desk's 320 running off the left edge over the magnifier.
func TestP7BoardBoxFitsPhoneBar(t *testing.T) {
	const w, h = 360, 780 // a Galaxy S24 in DIPs
	fx := loadFixture(t)
	s := &Store{Machines: fx.Machines, Workspace: &Workspace{}, List: WorkspaceList{ActiveID: "demo-ws"}, src: p7PhoneAccountSource{}}
	s.openBoard()
	tt := ui.NewTester(s.View, w, h)
	// The bar's magnifier shares the name: the field is the text field.
	acc, ok := tt.AccessByRole(ui.RoleTextField, "Search the board")
	if !ok {
		t.Fatalf("no board field: %q", tt.Texts())
	}
	clear, ok := tt.Find("Close the board")
	if !ok {
		t.Fatalf("no close button: %q", tt.Texts())
	}
	if acc.Bounds.X < 10 {
		t.Errorf("field starts at %v, off the bar's left inset", acc.Bounds.X)
	}
	if edge := float32(w) - s.p6PhoneSearchRight(); clear.X+clear.W > edge+0.5 {
		t.Errorf("box reaches %v, past the magnifier's right edge %v", clear.X+clear.W, edge)
	}
}
