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
const (
	// No reason left: its channel and its route run the same code in the daemon. Name its
	// interface in Shared and delete Owner's method.
	bothSame = "the channel and the route run the same code: move it to Shared"
	// The daemon answers the channel and the route differently (another source, another shape,
	// a side effect on one only): the daemon is made one first, then it moves.
	bothDrift = "the daemon answers the channel and the route differently: make them one first"
	// The window's workspace is the machine's own focus; another device takes a seat and moves
	// nothing. The route asks fromOwnerDoor before it moves.
	bothFocus = "the window moves the machine's focus, a device its own seat"
	// A terminal's screen and keys, a browser's cast: on the link they ride its own frames,
	// with no request per key. They move when the door carries a stream as cheaply.
	bothTerminal = "keys and screens ride the link's own frames"
	// The window hears the daemon's events on the link, a device on the event stream; the two
	// carry different kinds (14 the link alone).
	bothEvents = "the link's events and the event stream carry different kinds"
	// The desktop reaches the account's other machines through its own daemon; a console with
	// its own session. One reach for both is its own piece of work.
	bothReach = "the account's other machines are reached by the daemon here, by the console's session there"
	// The desktop's own web views hold a card's cookies themselves; a device takes them from the sign-in route.
	bothNative = "the desktop's own web views hold the card's sign-in"
	// A path on this machine is the machine's own file; from another device the bytes are sent.
	bothLocal = "a path here is the machine's own file"
	// Remote answers nothing: the machine has no route for it, so every device but its own window goes without.
	bothNoRoute = "TODO: no route: only the machine's own window has it"
	// The desk is asked where the person is: at the machine, or away from it.
	bothHere = "here or away is what the question is"
	// Not an operation of the machine: what the road itself carries at most.
	bothRoad = "each road says its own limit"
)

var ledgerBoth = map[string][]string{
	bothSame: {
		"Activities", "AddNode", "AddWorkspaceDir", "AnswerMenu", "AutoLand", "CheckWorkspace", "CloseLane",
		"ConnectNodes", "CreateTerminal", "DeskAccess", "DeskAskRead", "DeskComment", "DeskDetail", "DeskReply",
		"DeskResolve", "DeskRestart", "DeskSettings", "DeskView", "EndStrayPane", "FileMachines", "ForkTerminal", "Gauges",
		"GitInfo", "HandBack", "Handoffs", "HitlCutoff", "HitlMarks", "LandLane", "LaunchCheck", "ListLanes", "ListTuning",
		"LooseAdd", "LooseDrop", "LooseList", "LooseTake", "MetricEvents", "OpenLane", "OpenUseSource", "PickSkin",
		"ReadHitlBook", "RecoverAgent", "RemoteCardControl", "RemoveNode", "RemoveWorkspace", "RemoveWorkspaceDir",
		"RenameNode", "RoleDelete", "RoleDistill", "RoleGive", "RoleList", "RoleSaveDraft", "RoleShow", "RoleTakeBack",
		"Roles", "Roster", "RouteSetDefault", "RouteSetSharedMcp", "SaveAttachment", "SaveRole", "SendFile", "ServeBrowse",
		"ServeCheckout", "ServeGate", "ServeImport", "ServeInspect", "ServeSettle", "SetPrimaryDir", "SetTerminalCwd",
		"SetTerminalDir", "SetWorkspaceBrief", "SetWorkspaceIcon", "SetupLineNow", "SetupLineStart", "Skin", "StrayPanes",
		"TeamList", "TeamSave", "TemplateImport", "TerminalRoute", "TerminalRouteSet", "TerminalTuning", "Translate",
		"TranslateHost", "TrustFolder", "TuneTerminal", "TurnSeen", "UpdateNode", "UseSources", "WatchCode", "WatchInvite",
		"WorkspaceRemovePlan", "WorkspaceShots", "WorkspaceTemplates", "Workspaces",
	},
	bothDrift: {
		"AccountStatus", "ListPresets", "ListTurns", "QueryEvents", "ReadImage", "RenameWorkspace", "RouteState",
		"SecretList", "SecretPut", "SpeakAudio", "SpeakAvailable", "SpeakCancel", "StreamBlocks", "StreamIndex",
		"StreamOpen", "StreamOpenWithWindow", "TurnHistory", "WatchForget", "WatchState", "Workspace",
	},
	bothFocus: {
		"CreateWorkspace", "SwitchWorkspace", "TeamFork",
	},
	bothTerminal: {
		"Attach", "BrowserStill", "Input", "OpenCast", "Resize", "Seed",
	},
	bothEvents: {
		"Follow", "FollowTail", "ResyncFleet",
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
	bothNoRoute: {
		"FirstRunAdvance", "FirstRunCanStart", "FirstRunDiscard", "FirstRunPreflight", "FirstRunRead", "FirstRunTask",
		"Monitors", "OpenScreenSettings", "PairingURL", "RemoteAccess", "RemoteRestart", "ServingList", "ServingSessions",
		"SetRemoteSwitch", "Subagents",
	},
	bothRoad: {"AttachLimit"},
	bothHere: {
		"Away", "DeskWake",
	},
}

// Why an operation only the desktop's own window has (Owner) is not on Remote.
const (
	// Asked where the person sits: the account's sign-in, a phone's or a watch's pairing, the
	// words two machines are compared by, this machine's proof. Never from afar, by design.
	ownerMachine = "proved at the machine itself"
	// The app's own hands on this device: its browser, its web views, its ear, its updates.
	ownerHands = "this device's own hands"
	// The link itself and the doors that ride it.
	ownerDoors = "the owner link and its doors"
	// The account's sandboxes, rooms and model desktops: the desktop asks them through its
	// daemon, which holds the session; a console asks the registry itself (Host.Clouds, Host.Rooms).
	ownerAccount = "the account's, asked through the daemon that holds its session"
	// The machine has the route; Remote has no method for it yet.
	ownerTodoClient = "TODO: the route exists, Remote does not ask it"
	// The machine has no route: a machine entered from another device goes without.
	ownerTodoRoute = "TODO: no route: a machine entered from another device goes without"
)

var ledgerOwnerOnly = map[string][]string{
	ownerMachine: {
		"AccountCall", "DeviceBrowserSignIn", "DeviceJoinCode", "PhonePairAnswer", "PhonePairClear", "PhonePairInvite",
		"PhonePairRemove", "PhonePairWaiting", "ProveMachine", "SealPeerAnswer", "SealPeersWaiting", "TrustState",
		"WatchSealConfirm", "WatchSealForget", "WatchSealPending",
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
	ownerTodoClient: {
		"RestoreSegment", "SandboxCreate", "SandboxDestroy", "SandboxList", "TerminalSession",
	},
	ownerTodoRoute: {
		"AccessClear", "AccessSave", "AccessState", "ClearMovedDoor", "DoorsMoved", "LaunchStatus", "LineageSegments",
		"MagpieLive", "NotificationsOn", "RemoteHost", "RoutingAgentsPage", "SandboxShareApply", "SandboxShareList",
		"SandboxSharePatch", "SandboxShareStart", "SaveLaunch", "SearchTurns", "SetMagpieLive", "SetNotifications",
		"SetTelemetry", "ShareAct", "ShareIssue", "ShareList", "SimpleOffer", "StopRemote", "TakeBackDoor",
		"TelemetryStatus", "TerminalRestart", "UseSimple",
	},
}

// Why an operation only the other doors have (Remote) is not asked by the desktop's own window.
const (
	// It is what being away from the machine needs: its loopback pages, its lock, a seat, a stream to revive.
	remoteAway = "only away from the machine"
	// A member's room: its calls are the room's, never the owner's window's.
	remoteRoom = "a member's room"
	// The desktop's own window does it another way, or not at all.
	remoteTodoOwn = "TODO: the machine's own window does it another way or not at all"
)

var ledgerRemoteOnly = map[string][]string{
	remoteAway: {
		"Beacon", "CardStorage", "FetchFile", "ForwardClaim", "GrantAsk", "GrantReveal", "GrantStatus", "Loopback",
		"LoopbackLive", "OpenReplica", "PullFile", "Revive", "TakeSeat", "Unlock", "UnlockBegin", "UnlockForget",
	},
	remoteRoom: {
		"RoomCall", "RoomStop",
	},
	remoteTodoOwn: {
		"ArtifactView", "FilesList", "FilesRaw", "FilesRoots", "ReplySeen", "SwapCrew",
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
const ledgerTwiceAtMost = 152
