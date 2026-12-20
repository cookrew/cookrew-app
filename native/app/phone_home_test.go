package app

import (
	"encoding/json"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/console"
	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

func homeMachine(id, standing string) console.ConsoleMachine {
	return console.ConsoleMachine{Row: console.AccountMachine{ID: id, Name: id}, Standing: standing}
}

// The phone app opens the machine last used when it can, else the first live one,
// else one still being read; never one that is offline or was just tried.
func TestPhonePickMachine(t *testing.T) {
	none := func(string) bool { return false }
	list := []console.ConsoleMachine{homeMachine("off", "offline"), homeMachine("read", "reading"), homeMachine("live", "live"), homeMachine("last", "live")}
	if got := phonePickMachine(list, "last", none); got != "last" {
		t.Fatalf("last used: got %q", got)
	}
	if got := phonePickMachine(list, "off", none); got != "live" {
		t.Fatalf("last used is offline: got %q, want the first live", got)
	}
	tried := func(id string) bool { return id == "live" || id == "last" }
	if got := phonePickMachine(list, "last", tried); got != "read" {
		t.Fatalf("live ones tried: got %q, want the one being read", got)
	}
	if got := phonePickMachine([]console.ConsoleMachine{homeMachine("off", "offline"), homeMachine("lk", "locked")}, "", none); got != "" {
		t.Fatalf("nothing to open: got %q", got)
	}
}

// On a phone the bar's title opens the dock right under the bar, the title again
// puts it away, a press beside it puts it away, and it has no Close (owner 12-18).
func TestPhoneDockHangsFromTheTitle(t *testing.T) {
	withDock(t)
	r, cancel := newDockRig(t, newM17Fake(t), 390, 844)
	defer cancel()
	s, tt := r.s, r.tt
	if err := tt.Click(s.machineName()); err != nil {
		t.Fatal(err)
	}
	r.settle()
	if !s.adock.open {
		t.Fatalf("the title did not open the dock")
	}
	dock, ok := tt.Access("Machines and workspaces")
	if !ok {
		t.Fatalf("no dock drawn")
	}
	if top := dock.Bounds.Y - float32(s.headH()); top < 0 || top > 12 {
		t.Fatalf("the dock stands %v under the bar, want it hanging from it", top)
	}
	if _, ok := tt.Access("Close the dock"); !ok {
		t.Fatalf("no press-beside scrim")
	}
	for _, text := range tt.Texts() {
		if text == "Close" {
			t.Fatalf("a phone's dock still has its Close button")
		}
	}
	// The title again: away.
	if err := tt.Click(s.machineName()); err != nil {
		t.Fatal(err)
	}
	r.settle()
	if s.adock.open {
		t.Fatalf("the title pressed again did not put the dock away")
	}
	// Open, then a press beside it.
	if err := tt.Click(s.machineName()); err != nil {
		t.Fatal(err)
	}
	r.settle()
	if err := tt.Click("Close the dock"); err != nil {
		t.Fatal(err)
	}
	r.settle()
	if s.adock.open {
		t.Fatalf("a press beside the dock did not put it away")
	}
}

// The phone app wears its account where ⋯ was; the avatar opens one menu with the
// account's rows over ⋯'s, and the dock lists the account's other machines.
func TestPhoneAvatarMenuAndMoreMachines(t *testing.T) {
	withDock(t)
	r, cancel := newDockRig(t, newM17Fake(t), 390, 844)
	defer cancel()
	s, tt := r.s, r.tt
	var did []string
	s.ConsoleAccount = &ConsoleAccount{
		Username:    func() string { return "ada" },
		AccountPage: func() { did = append(did, "account") },
		SignOut:     func() { did = append(did, "sign-out") },
		Pair:        func() { did = append(did, "pair") },
		Push:        func(*ui.Context, Ink, *Store) {},
		Opened:      func() { did = append(did, "opened") },
	}
	s.MoreMachines = func() []Machine {
		return []Machine{{ID: "m-far", Name: "Far Mac", Online: false}}
	}
	r.settle()
	if _, ok := tt.Access(s.moreButtonLabel()); ok {
		t.Fatalf("the phone app's bar still has ⋯ beside its avatar")
	}
	if err := tt.Click("Account @ada and menu"); err != nil {
		t.Fatal(err)
	}
	r.settle()
	if !s.moreOpen || !tt.HasText("@ada") || !tt.HasText("SIGN OUT") || !tt.HasText("REFRESH") {
		t.Fatalf("the avatar's menu lacks the account's rows or ⋯'s")
	}
	if err := tt.Click("Sign out"); err != nil {
		t.Fatal(err)
	}
	r.settle()
	if len(did) != 2 || did[0] != "opened" || did[1] != "sign-out" || s.moreOpen {
		t.Fatalf("menu acts: %v (open %v)", did, s.moreOpen)
	}
	if err := tt.Click(s.machineName()); err != nil {
		t.Fatal(err)
	}
	r.settle()
	if !tt.HasText("Far Mac") {
		t.Fatalf("the dock does not list the account's other machine")
	}
}

// stubClouds is a CloudSandboxes that is never asked: the panel's orders are laid in by hand.
type stubClouds struct{ source.CloudSandboxes }

// A sandbox the phone app's console knows (MoreMachines) is that machine's row alone: its
// order, ready, is no second row of the same name (owner 12-19: Sandbox 1 twice, "Ready").
func TestPhoneDockSandboxOnceWhenTheConsoleKnowsIt(t *testing.T) {
	s := &Store{Clouds: stubClouds{}}
	p, _ := s.sandboxes()
	dev, gone := "sbx-1", "sbx-new"
	p.orders = []sandboxOrder{{ID: "o-1", Name: "Sandbox 1", State: "ready", DeviceID: &dev}, {ID: "o-2", Name: "Sandbox 2", State: "starting", DeviceID: &gone}}
	s.MoreMachines = func() []Machine { return []Machine{{ID: dev, Name: "Sandbox 1", Online: true}} }
	_, pending, _ := s.deviceExtras()
	if len(pending) != 1 || pending[0].ID != "o-2" {
		t.Fatalf("pending rows: %+v, want only the order no machine stands for", pending)
	}
}

func TestPhoneDockSharesTheSandboxItStandsIn(t *testing.T) {
	var rows []AccountMachine
	if err := json.Unmarshal([]byte(`[{"id":"sbx-1","name":"Sandbox 1","online":true,"current":true,"sandbox":{"by":"mac-1","at":1}}]`), &rows); err != nil {
		t.Fatal(err)
	}
	s := &Store{PathRelayed: true, Clouds: stubClouds{}}
	s.p6.narrow = true
	s.applyAccount(rows)
	p, _ := s.sandboxes()
	dev := rows[0].ID
	p.orders = []sandboxOrder{{ID: "o-1", State: "ready", DeviceID: &dev}}
	if s.dockWantsSandbox() {
		t.Fatal("the current sandbox should count as a sandbox the account already has")
	}
	tt := ui.NewTester(func(c *ui.Context) {
		s.dockFootRow(c, InkOf("ink", false), true)
	}, 390, 844)
	for _, label := range []string{"New room", "Share", "Remove"} {
		if _, ok := tt.Access(label); !ok {
			t.Fatalf("missing %q in the action bar: %q", label, tt.Texts())
		}
	}
	if err := tt.Click("Share"); err != nil {
		t.Fatal(err)
	}
	if !s.p7RoomUI.Open || s.p7RoomUI.DeviceID != dev {
		t.Fatalf("Share did not open the current sandbox: %+v", s.p7RoomUI)
	}
}
