package source

import (
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"reflect"
	"sort"
	"strings"
	"testing"
)

// THE LEDGER OF DOORS. Every operation the app can ask of a machine is a method of Owner (the
// desktop's own machine, over the owner link's channels) or of Remote (every other way in, over
// the machine's HTTP API). The owner's rule (2026-12-25) is that a machine is the same from
// every device: an operation belongs in Shared (shared.go), implemented once for every door.
//
// What is not there yet is written here, each with the reason it differs. The test fails when
// an operation appears on either side and is not accounted for: that is where a change made
// for one door is caught before it is missed on the others.

// Why an operation that exists on BOTH sides is not served through one implementation yet.
// Each reason was read off the daemon: what its channel does, and what its route does.
const (
	// The live feed. The window hears the daemon's events on the link and reads what stands
	// beside them (the canvas bare, every card's subagents and monitors once, the full view's
	// pages and its push); a device follows the event stream, which opens with what it would
	// have read, and the canvas route carries each card's git. The kinds a machine serves are
	// the same on both; the two move together, when the window follows the stream. Measured on
	// a real daemon (own_door_bench_e2e_test.go): the door costs 0.3 to 0.8 ms an ask over
	// the channel, and 1.7 times the channel on an answer of 360 KB.
	bothFeed = "the live feed: the link's events and reads here, the event stream there"
	// A terminal's screen and keys, a browser's cast: on the link they ride its own frames,
	// with no request per key. They move when the door carries a stream as cheaply.
	bothTerminal = "keys and screens ride the link's own frames"
	// TWO INDEX SPACES (main/claude-fork.ts · checkpoint-session-alignment). The window lists a
	// card's turns from the tracker's ledger, whose numbering goes on across a compact; a device
	// lists them from the session file's stream (stream-adapters.ts), numbered from that file.
	// A fork, a team fork and the exact read mark (ReplyReader, the other doors' alone) are
	// joined in the lister's space, and the ledger can miss a checkpoint the stream shows. One
	// space first, in the daemon; then the three move together.
	bothTurnSpaces = "TODO: the window lists a card's turns from the ledger, a device from the session file's stream"
	// The desk is asked where the person is. The channel answers the machine's own viewer, here
	// (MAC_VIEWER, remoteDesk.access('here')); the route answers a device away, by its
	// credential (use-source-routes.ts: "everything here is a device somewhere else").
	bothHere = "here or away is what the question is"
	// The machine's own switch for remote control, its restart, its settings pane and the address
	// it hands a phone: set where the person sits. No route reaches them, by design; a device
	// is told so (ErrDesktopOnly) or answered nothing.
	bothAtTheMachine = "the machine's own switch and address: only where the person sits, by design"
	// The first run is walked at the machine itself; every other door opens on a machine
	// already set up, and is told the first run is closed.
	bothFirstRun = "the first run is walked at the machine itself"
	// At the machine, the whole account (account:status); away from it, only its face (/api/account).
	bothAccount = "the whole account at the machine, its face away from it"
	// The desktop reaches the account's other machines through its own daemon; a console with
	// its own session. One reach for both is its own piece of work.
	bothReach = "the account's other machines are reached by the daemon here, by the console's session there"
	// The desktop's own web views hold a card's cookies themselves; a device takes them from the sign-in route.
	bothNative = "the desktop's own web views hold the card's sign-in"
	// A path on this machine is the machine's own file; from another device the bytes are sent.
	bothLocal = "a path here is the machine's own file"
	// Not an operation of the machine: what the road itself carries at most.
	bothRoad = "each road says its own limit"
)

var ledgerBoth = map[string][]string{
	bothFeed: {
		"Follow", "FollowTail", "Monitors", "ResyncFleet",
		"StreamBlocks", "StreamIndex", "StreamOpen", "StreamOpenWithWindow",
		"Subagents", "Workspace",
	},
	bothTerminal: {
		"Attach", "BrowserStill", "Input", "OpenCast", "Resize", "Seed",
	},
	bothTurnSpaces: {
		"ForkTerminal", "ListTurns", "TurnHistory",
	},
	bothHere: {
		"Away", "DeskAccess", "DeskRestart", "DeskSettings", "DeskWake",
		"OpenUseSource", "RemoteCardControl", "UseSources",
	},
	bothAtTheMachine: {
		"OpenScreenSettings", "PairingURL", "RemoteAccess", "RemoteRestart", "SetRemoteSwitch",
	},
	bothFirstRun: {
		"FirstRunAdvance", "FirstRunCanStart", "FirstRunDiscard", "FirstRunPreflight", "FirstRunRead", "FirstRunTask",
	},
	bothAccount: {
		"AccountStatus",
	},
	bothReach: {
		"AccountMachines", "CallMachine", "FleetOf", "GaugesOf",
	},
	bothNative: {
		"CardCookies", "SaveCardCookies", "SaveCardStorage",
	},
	bothLocal: {
		"KeepFile",
	},
	bothRoad: {"AttachLimit"},
}

// Why an operation only the desktop's own window has (Owner) is not on Remote.
const (
	// Asked where the person sits: the account's sign-in, a phone's or a watch's pairing, the
	// words two machines are compared by, this machine's proof, who is on this machine and the
	// Stop for them all. Never from afar, by design: no route reaches them.
	ownerMachine = "proved at the machine itself"
	// The app's own hands on this device: its browser, its web views, its ear, its updates.
	ownerHands = "this device's own hands"
	// The link itself and the doors that ride it.
	ownerDoors = "the owner link and its doors"
	// The account's sandboxes, rooms and model desktops: the desktop asks them through its
	// daemon, which holds the session; a console asks the registry itself (Host.Clouds, Host.Rooms).
	ownerAccount = "the account's, asked through the daemon that holds its session"
	// A channel with a method here and no view that asks it. It gets a route when one does.
	ownerUnused = "no view asks it yet"
	// The machine has no route for it: a machine entered from another device, a phone and the
	// console go without. Keys, money and this machine's own settings are among them (an
	// agent's access, a shared route's budget, launch settings, notifications, telemetry), so
	// which of them a device away may reach is the owner's to say, one by one. Each that may
	// is a route, a method on Remote and a line in Shared.
	ownerTodoRoute = "TODO: no route: a machine entered from another device goes without"
)

var ledgerOwnerOnly = map[string][]string{
	ownerMachine: {
		"AccountCall", "DeviceBrowserSignIn", "DeviceJoinCode", "PhonePairAnswer", "PhonePairClear", "PhonePairInvite",
		"PhonePairRemove", "PhonePairWaiting", "ProveMachine", "RemoteHost", "SealPeerAnswer", "SealPeerCompare", "SealPeersWaiting",
		"StopRemote", "TrustState", "WatchSealConfirm", "WatchSealForget", "WatchSealPending",
	},
	ownerHands: {
		"ListenAvailable", "ListenStart", "ListenStop", "NativeHeld", "NativeResult", "NotifyRemote",
		"OpenAgentMagpie", "OpenExternal", "OpenMagpiePage", "SetUpdateCheck", "SettleRemote", "UpdateStatus",
	},
	ownerDoors: {
		"Dispatch", "GuestBoot", "GuestDoor", "Own", "OwnDoor", "RoomDoor",
	},
	ownerAccount: {
		"ChatCardCall", "ChatCardGrant", "ChatCards", "ChatCollab", "ChatLeave", "ChatPost", "ChatRoom", "ChatRooms",
		"ChatSend", "ChatShare", "ChatWatch", "CloudModels", "ModelDesktops", "RoomInvitesNew", "RoomInvitesRevoke",
		"SandboxEnd", "SandboxOrder", "SandboxOrders", "SandboxProviders", "SetCloudModels", "UseModelDesktop",
	},
	ownerUnused: {
		"LineageSegments", "RestoreSegment", "SandboxCreate", "SandboxDestroy", "SandboxList",
	},
	ownerTodoRoute: {
		"AccessClear", "AccessSave", "AccessState", "ClearMovedDoor", "DoorsMoved", "LaunchStatus",
		"MagpieLive", "NotificationsOn", "RoutingAgentsPage", "SandboxShareApply", "SandboxShareList",
		"SandboxSharePatch", "SandboxShareStart", "SaveLaunch", "SetMagpieLive", "SetNotifications",
		"SetTelemetry", "ShareAct", "ShareIssue", "ShareList", "SimpleOffer", "TakeBackDoor",
		"TelemetryStatus", "UseSimple",
	},
}

// Why an operation only the other doors have (Remote) is not asked by the desktop's own window.
const (
	// It is what being away from the machine needs: its loopback pages, its lock, a seat, a stream to revive.
	remoteAway = "only away from the machine"
	// A member's room: its calls are the room's, never the owner's window's.
	remoteRoom = "a member's room"
	// An artifact's bytes and the folders a machine shares are fetched from a machine away
	// (the sheets a phone opens them in); its own window reads them off this disk, in its web views.
	remoteBytes = "fetched from a machine away; its own window reads them off this disk"
	// The exact read mark: joined in the space a device lists a card's turns in (bothTurnSpaces).
	// The window marks a reply read by the older acknowledgement, which names no checkpoint.
	remoteTurnSpaces = "TODO: the exact read mark, in the stream's numbering: the window lists turns from the ledger"
	// A route with a method here and no view that asks it.
	remoteUnused = "no view asks it yet"
)

var ledgerRemoteOnly = map[string][]string{
	remoteAway: {
		"Beacon", "CardStorage", "FetchFile", "ForwardClaim", "GrantAsk", "GrantReveal", "GrantStatus", "Loopback",
		"LoopbackLive", "OpenReplica", "PullFile", "Revive", "Seat", "TakeSeat", "Unlock", "UnlockBegin", "UnlockForget",
	},
	remoteRoom: {
		"RoomCall", "RoomStop",
	},
	remoteBytes: {
		"ArtifactView", "FilesList", "FilesRaw", "FilesRoots",
	},
	remoteTurnSpaces: {
		"ReplySeen",
	},
	remoteUnused: {
		"SwapCrew",
	},
}

// methodsOf is the exported methods this package declares on *Owner and on *Remote, read from
// its source: a promoted method (Shared's on Owner) is not one of them.
func methodsOf(t *testing.T) (owner, remote map[string]bool) {
	t.Helper()
	owner, remote = map[string]bool{}, map[string]bool{}
	pkgs, err := parser.ParseDir(token.NewFileSet(), ".", func(info fs.FileInfo) bool {
		return !strings.HasSuffix(info.Name(), "_test.go")
	}, 0)
	if err != nil {
		t.Fatal(err)
	}
	for _, pkg := range pkgs {
		for _, file := range pkg.Files {
			for _, decl := range file.Decls {
				fn, ok := decl.(*ast.FuncDecl)
				if !ok || fn.Recv == nil || len(fn.Recv.List) != 1 || !fn.Name.IsExported() {
					continue
				}
				star, ok := fn.Recv.List[0].Type.(*ast.StarExpr)
				if !ok {
					continue
				}
				switch id, _ := star.X.(*ast.Ident); {
				case id != nil && id.Name == "Owner":
					owner[fn.Name.Name] = true
				case id != nil && id.Name == "Remote":
					remote[fn.Name.Name] = true
				}
			}
		}
	}
	return owner, remote
}

// flat is a ledger as name -> reason; a name written twice fails.
func flat(t *testing.T, what string, ledger map[string][]string) map[string]string {
	t.Helper()
	out := map[string]string{}
	for reason, names := range ledger {
		for _, name := range names {
			if _, twice := out[name]; twice {
				t.Errorf("%s names %s twice", what, name)
			}
			out[name] = reason
		}
	}
	return out
}

func TestLedgerEveryOperationIsOneForAllDoorsOrSaysWhy(t *testing.T) {
	owner, remote := methodsOf(t)
	shared := map[string]bool{}
	st := reflect.TypeOf((*Shared)(nil)).Elem()
	for i := 0; i < st.NumMethod(); i++ {
		shared[st.Method(i).Name] = true
	}
	both, ownerOnly, remoteOnly := flat(t, "ledgerBoth", ledgerBoth), flat(t, "ledgerOwnerOnly", ledgerOwnerOnly), flat(t, "ledgerRemoteOnly", ledgerRemoteOnly)

	var problems []string
	say := func(format string, args ...any) { problems = append(problems, fmt.Sprintf(format, args...)) }
	for name := range shared {
		// One implementation: Remote's. A method still on Owner shadows it, and the window would
		// go on asking the channel while every other door asks the route.
		if owner[name] {
			say("%s is in Shared and still a method of Owner: delete Owner's, or the window never uses the shared one", name)
		}
		if !remote[name] {
			say("%s is in Shared and Remote does not implement it", name)
		}
		for what, ledger := range map[string]map[string]string{"ledgerBoth": both, "ledgerOwnerOnly": ownerOnly, "ledgerRemoteOnly": remoteOnly} {
			if _, listed := ledger[name]; listed {
				say("%s is in Shared now: take it out of %s", name, what)
			}
		}
	}
	for name := range owner {
		_, inBoth := both[name]
		_, inOwner := ownerOnly[name]
		switch {
		case remote[name] && !inBoth:
			say("%s is on Owner and on Remote, two implementations, and ledgerBoth does not say why: serve it once (shared.go) or write the reason", name)
		case !remote[name] && !inOwner && !shared[name]:
			say("%s is on Owner only and ledgerOwnerOnly does not say why: every other door goes without it", name)
		case remote[name] && inOwner, !remote[name] && inBoth:
			say("%s is listed in the wrong ledger", name)
		}
	}
	for name := range remote {
		_, inRemote := remoteOnly[name]
		if !owner[name] && !shared[name] && !inRemote {
			say("%s is on Remote only and ledgerRemoteOnly does not say why: the machine's own window goes without it (name its interface in Shared)", name)
		}
		if (owner[name] || shared[name]) && inRemote {
			say("%s is listed in ledgerRemoteOnly and the window has it", name)
		}
	}
	for what, ledger := range map[string]map[string]string{"ledgerBoth": both, "ledgerOwnerOnly": ownerOnly, "ledgerRemoteOnly": remoteOnly} {
		for name := range ledger {
			if !owner[name] && !remote[name] {
				say("%s names %s, which neither Owner nor Remote has any more", what, name)
			}
		}
	}
	sort.Strings(problems)
	for _, p := range problems {
		t.Error(p)
	}
}

// TestLedgerCounts says how far the one implementation has come. It fails on nothing but a
// count that moved the wrong way: an operation added to two sides, or to one.
func TestLedgerCounts(t *testing.T) {
	owner, remote := methodsOf(t)
	st := reflect.TypeOf((*Shared)(nil)).Elem()
	twice := 0
	for name := range owner {
		if remote[name] {
			twice++
		}
	}
	t.Logf("one implementation for every door: %d operations; written twice: %d; the window's alone: %d; the other doors' alone: %d",
		st.NumMethod(), twice, len(owner)-twice, len(remote)-twice-st.NumMethod())
	if twice > ledgerTwiceAtMost {
		t.Errorf("%d operations are written twice (on Owner and on Remote), more than the %d there were: a new one goes in Shared", twice, ledgerTwiceAtMost)
	}
}

// ledgerTwiceAtMost is how many operations were written twice when this was last lowered. It only goes down.
const ledgerTwiceAtMost = 48
