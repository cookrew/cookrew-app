package app

import (
	"context"
	"encoding/json"
	"reflect"
	"sort"
	"strings"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/console"
	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// THE TABLE OF WAYS IN (session.go). Every part a host has reaches every
// machine it shows, or sessionGaps says why not. A part added to Host and not
// handed out in Wire fails here; so does a gap that was closed and is still
// listed. The owner's rule is that the same machine feels the same from every
// device: this is where a difference has to be written down to exist.
// See postmortem/2026-12-25-the-same-machine-is-a-different-app-from-each-device.md.

type sessionEar struct{}

func (sessionEar) Available(context.Context) (bool, error)            { return true, nil }
func (sessionEar) Start(context.Context, func(json.RawMessage)) error { return nil }
func (sessionEar) Stop(context.Context) error                         { return nil }

type sessionFull struct{}

func (sessionFull) Offered() bool { return true }
func (sessionFull) On() bool      { return false }
func (sessionFull) Toggle()       {}

type sessionNative struct{}

func (sessionNative) Show(*ui.Context, NativeCard, float32, float32, float32, bool, func()) bool {
	return false
}
func (sessionNative) Failed(string) string { return "" }
func (sessionNative) Targets(string, []string) (map[string]NativeRect, float64, float64) {
	return nil, 0, 0
}
func (sessionNative) Run(context.Context, string, NativeOp) (any, error) { return nil, nil }
func (sessionNative) Held() []NativeHold                                 { return nil }

// fullHost is a host with every part there is. A new field of Host is given a
// value here (TestSessionHostIsWhole), so the table says where it lands.
func fullHost() *Host {
	return &Host{
		SchemeAuto:     true,
		Skin:           func() string { return "ink" },
		KeepSkin:       func(string) {},
		Native:         sessionNative{},
		PickFiles:      func() ([]string, error) { return nil, nil },
		PickFolder:     func() (string, error) { return "", nil },
		PickToSend:     func(context.Context) ([]PickedFile, error) { return nil, nil },
		Ear:            sessionEar{},
		Kept:           &console.MemKV{},
		RunKept:        NewRunMemory(),
		KeptOfMachines: NewRunMemory(),
		OpenMachine:    func(string) {},
		OpenMachineAt:  func(string, string) {},
		MoreMachines:   func() []Machine { return nil },
		OpenRoom:       func(source.RoomRow) {},
		Account:        &ConsoleAccount{},
		Fullscreen:     sessionFull{},
		Clouds:         &console.Sandboxes{},
		Rooms:          &phoneRooms{},
	}
}

func TestSessionHostIsWhole(t *testing.T) {
	v := reflect.ValueOf(*fullHost())
	for i := 0; i < v.NumField(); i++ {
		if v.Field(i).IsZero() {
			t.Errorf("Host.%s has no value in fullHost: give it one, hand it out in Host.Wire, and name it in sessionPartsOf", v.Type().Field(i).Name)
		}
	}
	parts := sessionPartsOf(&Store{})
	for i := 0; i < v.NumField(); i++ {
		if _, ok := parts[v.Type().Field(i).Name]; !ok {
			t.Errorf("Host.%s is not in sessionPartsOf: the table cannot say which machines get it", v.Type().Field(i).Name)
		}
	}
}

// sessionPartsOf is which of the host's parts a store was handed, by the Host field's name.
func sessionPartsOf(st *Store) map[string]bool {
	return map[string]bool{
		"SchemeAuto":     st.SchemeAuto,
		"Skin":           st.KeptSkin != "",
		"KeepSkin":       st.KeepSkin != nil,
		"Native":         st.Native != nil,
		"PickFiles":      st.PickFiles != nil,
		"PickFolder":     st.PickWorkspaceFolder != nil,
		"PickToSend":     st.PickToSend != nil,
		"Ear":            st.PhoneEar != nil,
		"Kept":           st.Kept != nil,
		"RunKept":        st.RunKept != nil,
		"KeptOfMachines": st.Kept != nil && st.MachineID != "",
		"OpenMachine":    st.OpenMachine != nil,
		"OpenMachineAt":  st.OpenMachineAt != nil,
		"MoreMachines":   st.MoreMachines != nil,
		"OpenRoom":       st.OpenRoom != nil,
		"Account":        st.ConsoleAccount != nil,
		"Fullscreen":     st.PageFullscreen != nil,
		"Clouds":         st.Clouds != nil,
		"Rooms":          st.Rooms != nil,
	}
}

// The reasons a way in goes without a part. One sentence each, said once.
const (
	// A path picked on this device names nothing on a machine that is not this device:
	// PickToSend reads the picks here and saves them there.
	gapPaths = "this device's paths mean nothing on that machine"
	// The console keeps its page's skin itself (p8_console_skin.go); the desktop's window wears its own machine's.
	gapSkin = "the shell keeps its own skin"
	// The window's own store holds the account's side (its dock, its sandboxes, its rooms,
	// the ways to other machines): a machine drawn inside it asks the window (dockHost).
	gapInside = "inside a window: the window's own store has it"
	// A member reads another account's room: nothing of this account's is ordered or opened from inside it.
	gapRoom = "a member's room is another account's"
	// A member's words go to the room's agent through the room, whose door carries no file (pickFiles says so).
	gapRoomWords = "a room takes a member's words only"
	// The Devices level is no machine: it has no page, no prompt box and no terminal of its own.
	gapDevices = "the Devices level is no machine"
	// The machine one sits at is not unlocked from afar: no connect code of it is asked or kept here.
	gapOwnCode = "the machine is this device"
	// A member's room keeps what is the room's, each under the room's name: the member's reads
	// (newMemberReads) and its panes (pane_kept.go). The rest of this device's storage is its
	// machines' (the last place stood at, a sandbox dismissed), and a room does not write there.
	gapRoomKept = "a member's room keeps its reads and its panes, under its own name"

	// NOT YET: differences with no reason but that nobody wired them. Each is a line of work.
	todoPageCode = "TODO: a machine's own page keeps no connect code (it has no machine id to keep it under)"
)

// sessionDoors is every way into a machine there is.
var sessionDoors = []struct {
	name string
	door func(window *Store) Door
}{
	{"own", func(*Store) Door { return Door{Kind: DoorOwn} }},
	{"page", func(*Store) Door { return Door{Kind: DoorPage} }},
	{"machine", func(*Store) Door { return Door{Kind: DoorMachine, MachineID: "m1", Name: "Studio"} }},
	{"machine-inside", func(w *Store) Door { return Door{Kind: DoorMachine, MachineID: "m1", Name: "Studio", Inside: w} }},
	{"room", func(*Store) Door {
		return Door{Kind: DoorRoom, Name: "@ada’s sandbox", Member: &roomMember{owner: "ada"}, Stop: StopAgents}
	}},
	{"room-inside", func(w *Store) Door {
		return Door{Kind: DoorRoom, Name: "@ada’s sandbox", Scope: "sbx-1", Member: &roomMember{owner: "ada"}, Stop: StopAgents, Inside: w}
	}},
	{"devices", func(*Store) Door { return Door{Kind: DoorDevices} }},
}

// sessionGaps is every part a way in goes without, and why.
var sessionGaps = map[string]map[string]string{
	"own":  {"KeptOfMachines": gapOwnCode},
	"page": {"KeptOfMachines": todoPageCode},
	"machine": {
		"PickFiles": gapPaths, "PickFolder": gapPaths,
		"Skin": gapSkin, "KeepSkin": gapSkin,
	},
	"machine-inside": {
		"PickFiles": gapPaths, "PickFolder": gapPaths,
		"Skin": gapSkin, "KeepSkin": gapSkin,
		"OpenMachine": gapInside, "OpenMachineAt": gapInside, "MoreMachines": gapInside, "OpenRoom": gapInside,
		"Account": gapInside, "Fullscreen": gapInside, "Clouds": gapInside, "Rooms": gapInside,
	},
	"room": {
		"PickFiles": gapPaths, "PickFolder": gapPaths, "PickToSend": gapRoomWords,
		"Skin": gapSkin, "KeepSkin": gapSkin,
		"OpenMachineAt": gapRoom, "MoreMachines": gapRoom, "OpenRoom": gapRoom, "Clouds": gapRoom, "Rooms": gapRoom,
		"OpenMachine": gapRoom,
		"Kept":        gapRoomKept, "RunKept": gapRoomKept, "KeptOfMachines": gapRoom,
	},
	"room-inside": {
		"PickFiles": gapPaths, "PickFolder": gapPaths,
		"Skin": gapSkin, "KeepSkin": gapSkin,
		"OpenMachine": gapInside, "OpenMachineAt": gapInside, "MoreMachines": gapInside, "OpenRoom": gapInside,
		"Account": gapInside, "Fullscreen": gapInside, "Clouds": gapInside, "Rooms": gapInside,
		"PickToSend": gapRoomWords,
		"Kept":       gapRoomKept, "RunKept": gapRoomKept, "KeptOfMachines": gapRoom,
	},
	"devices": {
		"SchemeAuto": gapDevices, "Skin": gapDevices, "KeepSkin": gapDevices, "Native": gapDevices,
		"PickFiles": gapDevices, "PickFolder": gapDevices, "PickToSend": gapDevices, "Ear": gapDevices,
		"RunKept": gapDevices, "KeptOfMachines": gapDevices, "OpenMachineAt": gapDevices, "MoreMachines": gapDevices, "OpenRoom": gapDevices,
		"Fullscreen": gapDevices,
	},
}

func TestSessionEveryWayInHasEveryPartOrSaysWhy(t *testing.T) {
	for _, way := range sessionDoors {
		window := fullHost().Stand(Door{Kind: DoorOwn})
		st := fullHost().Stand(way.door(window))
		gaps := sessionGaps[way.name]
		if gaps == nil {
			t.Errorf("%s: no entry in sessionGaps", way.name)
			continue
		}
		var missing, stale []string
		for part, has := range sessionPartsOf(st) {
			_, excused := gaps[part]
			switch {
			case !has && !excused:
				missing = append(missing, part)
			case has && excused:
				stale = append(stale, part)
			}
		}
		sort.Strings(missing)
		sort.Strings(stale)
		if len(missing) > 0 {
			t.Errorf("%s goes without %s: hand it out in Host.Wire, or say why in sessionGaps", way.name, strings.Join(missing, ", "))
		}
		if len(stale) > 0 {
			t.Errorf("%s has %s now: take it out of sessionGaps", way.name, strings.Join(stale, ", "))
		}
		for part := range gaps {
			if _, known := sessionPartsOf(st)[part]; !known {
				t.Errorf("%s: sessionGaps names %s, which is no part of Host", way.name, part)
			}
		}
	}
}

// What a door says of its machine lands on the store, whichever host stands it.
func TestSessionDoorFacts(t *testing.T) {
	window := fullHost().Stand(Door{Kind: DoorOwn})
	if window.MachineID != "" || window.PathRelayed || window.PhonePage || window.p6.guestIn || window.dockHost != nil {
		t.Fatalf("the window's own store reads as a machine away: %q relayed %v page %v", window.MachineID, window.PathRelayed, window.PhonePage)
	}
	if page := fullHost().Stand(Door{Kind: DoorPage}); !page.PhonePage || page.PathRelayed {
		t.Fatalf("a machine's own page: PhonePage %v, relayed %v", page.PhonePage, page.PathRelayed)
	}
	fleet := &FleetSnapshot{}
	st := fullHost().Stand(Door{Kind: DoorMachine, MachineID: "m1", Name: "Studio", FirstFleet: fleet})
	if st.MachineID != "m1" || !st.PathRelayed || !st.PathMachines || st.PathDesktop != "Studio" || st.firstFleet != fleet {
		t.Fatalf("a machine away: id %q relayed %v machines %v name %q", st.MachineID, st.PathRelayed, st.PathMachines, st.PathDesktop)
	}
	if st.p6.guestIn || st.dockHost != nil || st.member != nil {
		t.Fatal("a machine with a window of its own was wired as one inside another's")
	}
	in := fullHost().Stand(Door{Kind: DoorMachine, MachineID: "m1", Name: "Studio", Inside: window})
	if !in.p6.guestIn || in.dockHost != window || in.MachineID != "m1" || in.PathDesktop != "Studio" {
		t.Fatalf("a machine inside the window: guestIn %v, dock host %v, id %q", in.p6.guestIn, in.dockHost == window, in.MachineID)
	}
	// With no window and no prefs file of its own, a machine keeps its panes with what the page
	// or the phone keeps, under its name, and an artifact's full screen takes the page's; drawn
	// inside a window, both are the window's.
	if st.pane.kept == nil || st.pane.keptKey != paneKeptKey("m1") || st.WinFull == nil {
		t.Fatalf("a machine away: panes kept %v under %q, the page's full screen %v", st.pane.kept != nil, st.pane.keptKey, st.WinFull != nil)
	}
	// Its pages show in the window's web views: a machine of the person's own account with its
	// coboard, a room's sandbox with its files alone.
	if own, ok := in.Native.(awayPages); !ok || !own.own || own.scope != "m1" {
		t.Fatalf("a machine inside the window: its web views are %#v", in.Native)
	}
	if room := fullHost().Stand(Door{Kind: DoorRoom, Scope: "sbx-1", Member: &roomMember{owner: "ada"}, Inside: window}); room.Native == nil || room.Native.(awayPages).own {
		t.Fatalf("a room inside the window: its web views are %#v", room.Native)
	}
	if in.pane.kept != nil || in.WinFull != nil || in.pane.scope != "m1" {
		t.Fatalf("a machine inside the window: panes kept apart %v, a full screen of its own %v, scope %q", in.pane.kept != nil, in.WinFull != nil, in.pane.scope)
	}
	if away := fullHost().Stand(Door{Kind: DoorRoom, Name: "@ada’s sandbox", Scope: "sbx-1", Member: &roomMember{owner: "ada"}}); away.pane.keptKey != paneKeptKey("sbx-1") || away.WinFull == nil {
		t.Fatalf("a member's room: panes kept under %q, the page's full screen %v", away.pane.keptKey, away.WinFull != nil)
	}
	member := &roomMember{owner: "ada"}
	canvas := json.RawMessage(`{"nodes":[]}`)
	leave := func() {}
	room := fullHost().Stand(Door{Kind: DoorRoom, Name: "@ada’s sandbox", Member: member, Stop: StopAgents, FirstCanvas: canvas, LeaveRoom: leave})
	if room.member != member || room.stop != StopAgents || string(room.firstCanvas) != string(canvas) || room.LeaveRoom == nil || room.MachineID != "" {
		t.Fatalf("a member's room: member %v stop %v canvas %s", room.member == member, room.stop, room.firstCanvas)
	}
	if devices := fullHost().Stand(Door{Kind: DoorDevices}); !devices.OnConsole || devices.PathRelayed {
		t.Fatalf("the Devices level: OnConsole %v relayed %v", devices.OnConsole, devices.PathRelayed)
	}
	// A store made by hand has no host: a machine entered from it is stood with none, as before.
	bare := &Store{}
	if h := bare.hostOf(); h == nil || h.Native != nil || h.Kept != nil {
		t.Fatal("a store with no host gives a machine entered from it something")
	}
}
