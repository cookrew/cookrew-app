// Package app holds the shared MyGo views and their state.
package app

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"github.com/cookrew/cookrew-app/native/app/zoom"
	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

type CardTab struct {
	ID    string `json:"id"`
	URL   string `json:"url"`
	Title string `json:"title"`
}

type Card struct {
	Position struct {
		X float32 `json:"x"`
		Y float32 `json:"y"`
	} `json:"position"`
	Size struct {
		Width  float32 `json:"width"`
		Height float32 `json:"height"`
	} `json:"size"`
	ID      string  `json:"id"`
	Kind    string  `json:"kind"`
	Name    string  `json:"name"`
	Preset  string  `json:"preset,omitempty"`
	Command string  `json:"command,omitempty"`
	Role    *string `json:"role,omitempty"`
	// SessionRole is a role given to this session only (the dashed badge; role_rail.go).
	SessionRole *source.SessionRole `json:"sessionRole,omitempty"`
	Orch        bool                `json:"orch,omitempty"`
	Cwd         string              `json:"cwd,omitempty"`
	Brief       string              `json:"brief,omitempty"`
	// RecruitedBy is the card that recruited it (cookrew recruit; shared/model.ts): the sender of its brief.
	RecruitedBy  *string            `json:"recruitedBy,omitempty"`
	Git          *source.GitInfo    `json:"git,omitempty"`
	LaneAutoLand bool               `json:"laneAutoLand,omitempty"`
	LaneLast     *source.LandResult `json:"laneLast,omitempty"`
	// A browser's page and tabs, a note's words.
	URL         string    `json:"url,omitempty"`
	Tabs        []CardTab `json:"tabs,omitempty"`
	ActiveTabID string    `json:"activeTabId,omitempty"`
	Content     string    `json:"content,omitempty"`
	// A note that came as its head says its whole length and which body it is; 0 once it is whole (note_bodies.go).
	ContentBytes int    `json:"contentBytes,omitempty"`
	ContentTag   string `json:"contentTag,omitempty"`
	CustomName   string `json:"customName,omitempty"`
	Locked       bool   `json:"locked,omitempty"`
	// Pinned: kept by the person: first on the Shelf, and the card a desk stands beside the
	// conversation when none is opened (artifact_pinned.go, artifact_pane.go).
	Pinned bool `json:"pinned,omitempty"`
	// CastOnly: show this browser card as the Mac's own Chrome (the live cast) on
	// the phone, never in the phone's web view (owner 12-11, 云窗 · `cookrew browser
	// cast`). The Mac's card Chrome IS a real desktop Chrome, so a site sees a real
	// desktop browser either way.
	CastOnly bool `json:"castOnly,omitempty"`
	// File: this browser card IS one file, kept in the machine's store (file_face.go).
	File *CardFile `json:"file,omitempty"`
	// Artifact: the card shows a version of an artifact an agent published (artifact_desk.go).
	Artifact *CardArtifact `json:"artifact,omitempty"`
	// A line into a session at someone else's app, and the checkpoint a fork came from (M10, cards.go).
	ServedSession json.RawMessage `json:"servedSession,omitempty"`
	ForkOf        *CardForkOf     `json:"forkOf,omitempty"`
}

// CardFile is a file artifact's facts (src/shared/model.ts · FileFacts).
type CardFile struct {
	Name string  `json:"name"`
	Size float64 `json:"size"`
	Hash string  `json:"hash"`
	Mime string  `json:"mime"`
}

type CardForkOf struct {
	SourceName string `json:"sourceName"`
	TurnIndex  int    `json:"turnIndex"`
}

type Workspace struct {
	Name        string   `json:"name"`
	Dir         string   `json:"dir"`
	Dirs        []string `json:"dirs,omitempty"`
	Nodes       []Card   `json:"nodes"`
	Connections []struct {
		A string `json:"a"`
		B string `json:"b"`
	} `json:"connections"`
}

type WorkspaceMeta struct {
	ID    string   `json:"id"`
	Name  string   `json:"name"`
	Icon  string   `json:"icon"`
	Dir   string   `json:"dir"`
	Dirs  []string `json:"dirs"`
	Brief string   `json:"brief"`
}

type WorkspaceList struct {
	Workspaces []WorkspaceMeta `json:"workspaces"`
	ActiveID   string          `json:"activeId"`
}

// Store is read and written on the UI thread. Network results go through update.
type Store struct {
	// host is the app in the person's hands that wired this store, and doorKind which
	// machine it is of (session.go): a machine entered from here is stood by the same host.
	host     *Host
	doorKind DoorKind
	// fileSend is the one file artifact being sent to another machine, its picker and its fate (file_send.go).
	fileSend *fileSend
	// SchemeAuto: this page follows the system's dark appearance (a browser's page); the
	// desktop's window is always light (main.tsx · applyColorScheme; p8_scheme.go).
	SchemeAuto bool
	// PhonePage: this is a phone's page of one machine (main.tsx · browserPage, no console):
	// it reloads for the machine's newer build (machine-session.ts · watchBuild).
	PhonePage bool
	builds    buildWatch
	// OnSkin is told every time the worn skin changes (main.go keeps the window's material in step:
	// only Glass has one). main sets it before Run.
	OnSkin func(string)
	// Native shows a browser card of this machine in the system's web view
	// (native_page.go); the desktop app sets it before Run, nothing else does.
	Native NativePages
	// fileFaceOn: file cards turned to their face from their content; fileFetches: a phone's
	// fetches of files to show, by hash (file_view.go).
	fileFaceOn  map[string]bool
	fileFetches map[string]*fileFetch
	// nativeHeld: this pass builds the stage under a sheet, so its web views stay hidden (native_held.go).
	nativeHeld bool
	// phonePages: the cards the person opened in this phone's own browser (B,
	// asked for by hand); handedOver: the cards an agent handed to the person
	// now (phone_page_choice.go). Both by card id.
	phonePages map[string]bool
	handedOver map[string]bool
	// handoffs: those cards as the machine lists them, oldest first (handoff_asks.go).
	handoffs []handoff
	needTall float32 // how tall the line of cards that need the person last stood (artifact_entry.go · needStrip)
	// desk: each artifact card's feedback view (artifact_desk.go).
	artDesk deskState
	// KeptSkin is the skin a browser page kept (cookrew.theme), worn until the machine says its
	// own; KeepSkin keeps the machine's (p8_page_skin.go).
	KeptSkin string
	KeepSkin func(string)
	// userInputAt is the last press or key anywhere in the window (p8_user_input.go).
	userInputAt time.Time
	// presenceAt is the last presence ping to the idle lock (p8_user_input.go).
	presenceAt time.Time
	Link       string
	// The path badge's facts (p7_path_badge.go · pathView): the page's origin,
	// whether it rides the relay (the console's machine), and that machine's name.
	PathOrigin  string
	PathRelayed bool
	PathDesktop string
	// fwd is whether this device's browser reached the machine's port names (open_external_plan.go).
	fwd forwardReach
	// PathLatency is the measured round trip, nil until measured; PathMachines: the console, whose
	// account machines are one level out (path-link.ts · machinesUrl).
	PathLatency  *float64
	pathTrip     pathTrip // the round trip last timed on the line (p7_path_badge.go · lineTrip)
	PathMachines bool
	// p7CompanionOpen is CompanionAvatar's sheet (p7_companion.go).
	p7CompanionOpen bool
	// p7PathOpen is PathSheet, from More → Connection.
	p7PathOpen bool
	// p7Inside is HeaderRoute.tsx · remoteRoute: inside another machine, its name and
	// what its guest reports (remote-machine-store · heard); nil outside every machine.
	// Only MachineGuestView sets it (p6_machine_guest.go · enterMachine).
	p7Inside *p7RemoteRoute
	// p7GuestCommand is remotePlace.command: the route's steps ask the guest to go there.
	p7GuestCommand func(kind string)
	// member is set on a room member's app (p6_room_app.go): its words are said
	// through the room, and no key is typed into a terminal from it.
	member *roomMember
	// p4Guest is MachineGuestView's share report (p4_guest_share.go): on a guest's
	// Store, report tells its window SHARE was pressed; on the window, sharing is
	// the visit whose room's sheet is up.
	p4Guest struct {
		report  func()
		sharing *p6Guest
	}
	Workspace *Workspace
	List      WorkspaceList
	Err       string
	Skin      string
	hold      pressHold // shapes held still under a press (press_hold.go)
	// Sealer is the app's keychain sealer (native/shell_secrets.go): the trial
	// hooks seal and open through it; nothing draws with it.
	Sealer Sealer
	// Crashes is the desktop's crash folder (crash_sheet.go); nil: no sheet, no ⋯ row.
	Crashes  CrashReports
	crashAsk *crashAsk
	// Updater installs releases on a signed desktop bundle (core/update), nil elsewhere; Quit ends the app after.
	Updater AppUpdater
	Quit    func()
	// daemonDown is how cookrewd ended, when it did ("": it has not): the sheet
	// says so and the app has nothing left to drive (daemon_sheet.go).
	daemonDown string
	// daemonRefused: it declined to start (exit 78), and daemonWords are why, in
	// its own words (DaemonRefused); the sheet says those instead of "stopped".
	daemonRefused bool
	daemonWords   string
	// daemonVersion is the version that stopped (DaemonLog): "Start Cookrew again" is no help
	// when an old one stops at every start.
	daemonVersion string
	// OpenMachine goes into another machine of the account (the console's router; machine-opener.ts).
	OpenMachine func(id string)
	// OpenRoom opens a room shared with this account as its member (the console's own member
	// view, console_room.go); nil: the desktop's (p7MemberPlaceOpen). The Room panel's Shared with you.
	OpenRoom func(room source.RoomRow)
	// LeaveRoom: this store is a member's room the console opened from the Room panel; it goes back.
	LeaveRoom func()
	// OpenMachineAt goes into another machine at one of its workspaces (the phone app's dock).
	OpenMachineAt func(id, workspace string)
	// MoreMachines are the account's machines the phone app's console knows and this
	// machine's own read does not (the dock lists them, phone_home.go).
	MoreMachines func() []Machine
	// ConsoleAccount is the phone app's own account, worn as the bar's avatar (phone_home.go).
	ConsoleAccount *ConsoleAccount
	// PageFullscreen is the console page's full screen, a row of the menu where the browser offers it.
	PageFullscreen PageFullscreen
	// OnConsole: the console's Devices level, which no machine serves (its new device sheet is the console's).
	OnConsole bool
	// Kept is the host's lasting storage (the phone's Kept, the desktop's file); nil keeps nothing (sandbox_dismiss.go).
	Kept keptKV
	// RunKept holds what must outlast this store but never this run of the app, in memory only:
	// a remembered unlock box (unlock_kept.go). Nil holds it for this store alone.
	RunKept keptKV
	// deskPlace: the window returns where it was left, and keeps where it is (desk_last_place.go).
	deskPlace deskPlaceState
	// MachineID is the machine this store reads through the relay ("" on the machine's own
	// window): what this device holds for it in Kept (its connect code, its unlock key) is read by it.
	MachineID string
	// Clouds orders and ends cloud sandboxes where the source does not (the console's registry routes).
	Clouds source.CloudSandboxes
	// Rooms is the owner's room calls where the source has none (the phone app's console, phone_rooms.go).
	Rooms interface {
		source.RoomChat
		source.RoomInvites
	}
	// Machines is the devices level: this machine first (its own feed), then the account's others.
	Machines []Machine

	PickWorkspaceFolder func() (string, error)
	// PickFiles is the paperclip's native dialog (attach:pick); nil where there is none.
	PickFiles func() ([]string, error)
	// PickToSend is a phone's paperclip: the system's photo picker, the picks read here and
	// saved on the agents' machine (its paths mean nothing there). Nil on a desk.
	PickToSend func(ctx context.Context) ([]PickedFile, error)
	// PhoneEar is a phone's own recognizer (native/speech): the mic hears on the phone and its
	// words land in the draft as the Mac's ear's do. Nil on a desk, where the source's ear hears.
	PhoneEar PhoneEar
	// WinChrome is the window's part where the bar is its title bar (Windows,
	// p7_win_caption.go); nil where the window has a title bar of its own.
	WinChrome *WinChrome
	// WinFull is the window's own full screen, which an artifact's true full screen takes
	// (art_full.go); nil where there is none. winFullMine: the artifact took the window there.
	WinFull     *WindowFull
	winFullMine bool
	// bareDraw: the artifact being drawn is in true full screen, edge to edge (no rounding).
	bareDraw bool
	// itemPull: how far a phone's artifact sheet's grabber is pulled down (phone_motion.go · itemGrabber).
	itemPull ui.Point
	// fullOver is a nested store's artifact in true full screen, handed up to this window's
	// store to draw over the whole window (art_full.go); nil for none this frame.
	fullOver func(ww, wh float32)
	// pr is the global prompt (prompt_state.go).
	pr        promptBox
	creating  *workspaceCreate
	wall      *workspaceWall
	renaming  *workspaceEdit // the rename sheet (workspace_wall.go), over the wall or by itself
	moreOpen  bool
	skinSheet bool // the skin picker (skin_sheet.go)
	// remoteTold is what the other machines' capsule entries told this desktop (remote_notices.go).
	remoteTold remoteNotices
	board      *boardPanel
	inspector  *detailPanel
	// first is the first run (firstrun.go); nil until main says its stage.
	first  *firstRun
	hints  *firstHints
	remote *remoteRows
	// use is the remote desk (use_state.go): picker, unlock, screen cards' bars.
	use useDesk
	// setupRun is the Setup card's line as it runs (one at a time, the first run's or the routing panel's).
	setupRun *setupRun
	routing  *routing
	account  accountModel
	// accountLinks is the SECURITY tab's sign-in links (m17_links.go).
	accountLinks  m17Links
	access        accessRows
	nudge         accountNudge
	metrics       *p1Metrics // the Activity panel while it is open (p1_metrics_view.go)
	p1deck        p1Deck     // the full view paged sideways (p1_deck_swipe.go)
	modelGuide    modelGuide
	launch        *launchSheet
	share         shareDevices
	firstAutoName string
	directories   *workspaceDirs

	stop     Stop
	open     string // the workspace the crew and the artifacts are of ("" = the one in front)
	focus    string // the agent the keys stand on
	crewCols int    // the crew's columns the owner picked (0 = the default)
	// Activity is each terminal's turn, by terminal id (the card's words).
	Activity map[string]Activity
	// card is the agent whose card is open on the crew ("" = none).
	card string
	// hoverFace is the crew's face the pointer rests on, as last told to the zoom's motion (crew_light.go).
	hoverFace string
	// drafts are the reply boxes' words, by agent; sent is what was last sent and when.
	drafts map[string]*string
	sent   map[string]sentReply
	// ahead is the turns drawn before their machine reported them (ahead_turn.go).
	ahead map[string]*aheadTurn
	// lines is what this app typed into each agent's input line, and the tracker's reading of it (live_line.go).
	lines map[string]liveLine
	// unfolded is the words a card's body was unfolded on, by agent (CardBody.tsx · openOn).
	unfolded map[string]string
	// unfoldScroll is how far an unfolded body is scrolled, by agent; folding starts it over (CardBody.tsx · scrollTop = 0).
	unfoldScroll map[string]*ui.ScrollState
	// full is the agent shown in full ("" = none); look is its body's look
	// ("log", the terminal; "chat" the transcript, not ported yet).
	full string
	// fullMax: the agent in full takes the whole stage (its ⤢); fullCol: the sheet being drawn stands in
	// the Agents page's Active column; stageW: the stage's width as this frame draws it (full_active.go).
	fullMax, fullCol bool
	stageW           float64
	look             string
	jumps            turnJumps // a search hit's turn, waiting for its transcript (turn_jump.go)
	term             *liveTerm
	// item is the browser or note shown in full ("" = none).
	item string
	// trail is the full views' walk: the place each was opened from, so back lands
	// there instead of on the stop behind the sheet (full_back.go).
	trail []fullStep
	// cast is the one page stream: the artifact's card's, or its full screen's (cast.go).
	// castAsked: a card asked for it this frame; castIdle: the frames it went unasked
	// (artifact_pane.go · castSweep).
	cast      *castView
	castAsked bool
	castIdle  int
	// pane is the artifact card's place beside the conversation, by workspace (artifact_pane.go).
	pane      paneState
	browser   browserChrome // the page's chrome in full (browser_layer.go)
	noteEdit  *noteEdit
	notes     noteBodies // the notes' bodies, read behind the first picture (note_bodies.go)
	chat      *chatModel
	chatKept  []*chatModel // transcripts seen lately, newest last (chat_page.go · letGoChat)
	keys      chan termKeys
	lastInput map[string]time.Time
	// closing is the card the close sheet asks about ("" = none).
	closing   string
	closeBusy bool
	closeErr  string
	// deep is the full view's deep parts (M08): translation, pictures, artifacts, watches.
	deep fullDeep
	// cards is the agent cards' controls: dials, route, menu, renames, pages, vault (cards.go).
	cards cardControls
	// teams is the M12 sheets: fork, save, import and its gate, new device, artifact and files (sheet_kit.go).
	teams teamSheets
	// shell is the ⋯ menu's switches, the toasts, the notices, the crash and the wall's recency (shell_state.go).
	shell shellState
	// m13 is the watch's pairing, the six words, another computer's words and the sandbox share (watch_sheet.go).
	m13 m13Sheets
	// m17 is the cards' failures and refusals, the bar's card and another machine's card (m17_*.go).
	m17 m17Cards
	// dv is the devices stop's hands: the picked face, each screen's scroll, the keys' ring (devices_hands.go).
	dv devicesHands
	ak akHands
	// crew is the crew's drag and the swaps a drop made (crew_slots.go).
	// roles is the Agents view's roles rail, its drag, its undo and its sheets (role_rail.go).
	roles roleDesk
	// crewLeft is where the crew's stage starts this frame: the roles rail's width, else 0 (view.go).
	crewLeft float64
	// crewTop is the room over the crew this frame: the roles' line when the dock has their rail's place.
	crewTop float64
	// slips are the live agents over the crew: the open one, their height, who asked whom (crew_slips.go).
	slips      crewSlips
	chatReadAt map[string]chatRead
	// chatHeldReads are Mark reads the Mac had not finished when tapped; each is
	// acknowledged once the ledger carries its checkpoint (agents_chat.go).
	chatHeldReads map[string]*chatHeld
	// chatClearing are Got its waiting out their Undo; chatSwipe is where a block rests under a
	// finger (chat_actions.go).
	chatClearing map[string]chatCleared
	chatSwipe    map[string]*ui.Point
	// sayHold is the sentence a finger holds, its menu open; quotes are the sentences each agent's
	// box answers next (say_hold.go).
	sayHold    *sayHold
	quotes     map[string]string
	forward    *sayForward // the batch being picked to go to another workspace (say_forward.go)
	chatScroll ui.ScrollState
	chatTail   string
	// chatFootAt is where the feed's end was when the reader last stood on it (chatFootGrew), -1 away
	// from it; chatLetFoot is a bubble or a panel the person just opened or folded: its growth is not to be run after.
	chatFootAt  float32
	chatLetFoot bool
	// chatJumped is a block brought into sight (slipJump), which may stand near the end: the feed
	// stays by it until something new is said, or the reader goes to the end.
	chatJumped bool
	// chatSeen is each feed agent's chatAt when the reader last stood at the foot; while they
	// read older messages, a changed or new agent enters chatNewIds and the feed offers a way down.
	chatSeen   map[string]float64
	chatNewIds map[string]bool
	chatSeenWS string
	// chatAway stays set once the reader leaves the foot. Content that gets shorter can make
	// an old scroll offset look "near the foot"; only reaching the real end clears it.
	chatAway       bool
	chatBubbleOpen map[string]map[chatBubbleKey]bool
	chatBubbleFit  map[chatBubbleShape]int
	chatReveal     chatBubbleKey // the bubble just opened: its Less is brought into sight
	chatFlashUntil time.Time
	// chatWatchOpen is the agent whose monitors and shells are open under its block (agents_chat_watch.go).
	chatWatchOpen string
	// chatSheet is the phone's open station over the feed: "" the chat, "bench", "shelf".
	chatSheet string
	// chatNew is the head whose + is open under it: "" none, "bench" (a harness to make an
	// agent on) or "shelf" (an artifact kind) — chat_side_new.go.
	chatNew string
	// shellFresh is a shell just made and opened, whose view takes the keyboard (shell_card.go).
	shellFresh string
	// chatRowH is each message row's measured height; only the rows in sight are built (agents_chat.go).
	chatRowH map[string]float32
	// chatRowNew are the rows built but not measured yet.
	chatRowNew map[string]bool
	// loose is the chat page's words waiting for an @ (loose_words.go).
	loose loosePile
	// gulp is the pill at the box's left and the words it is swallowing (gulp_pill.go).
	gulp      gulpState
	chatViewH float64
	// chatAnchorH is the feed's height as the bottom anchor last saw it (chatKeepFoot).
	chatAnchorH float64
	// chatShown: the agents whose block stood in the timeline this run; one stays until read.
	chatShown  map[string]bool
	chatBounce chatBounce // the feed's elastic edge (agents_chat_bounce.go)
	// chatSideW and chatSplit: the width of Bench and Shelf, and the agents part of its height, as dragged.
	chatSideW, chatSplit float32
	// shelfSwipe is where each Shelf row a finger swiped rests (shelf_pin.go).
	shelfSwipe map[string]*ui.Point
	// chatTour is the new Agents page's tour as it runs (agents_chat_tour.go).
	chatTour chatTourState
	// adock is the machines-and-workspaces dock at the Agents view's left (agents_dock.go).
	adock agentsDock
	// dockHost is the window's store when this one is a machine entered in it: its dock is the window's.
	dockHost *Store
	p6       p6State
	// p7Room is the rooms this window holds (p7_room_store.go).
	p7Room p7Rooms
	// p7Devices is the devices stop's rooms (p7_rooms_devices.go), and p7MemberRoom the one open (p7_member_room_place.go).
	p7Devices    p7DevicesRooms
	p7MemberOpen *source.RoomRow
	// p7RoomUI is the room's sheet (p7_room_sheet.go), and p7RoomCopied the link it copied last.
	p7RoomUI p7RoomUI
	// p7RoomLinks is the invite link each room's sheet minted last, shown again when the sheet reopens (p7_room_links.go).
	p7RoomLinks map[string]*source.RoomInvite
	// p7RoomScroll is the room sheet's scroll place (a test pins it to measure a part where the reference has it).
	p7RoomScroll   ui.ScrollState
	p7RoomCopied   bool
	p7RoomCopiedAt float64
	// p7RoomClock is the instant the sheet's "expires in …" reads (a test pins it); nil is now.
	p7RoomClock func() float64
	// p7RoomAgain, set by the devices stop, reads its rooms again when the sheet closes.
	p7RoomAgain func()
	// noCast is a bridge with no browser stream (the renderer's demo client): a
	// page in full stands on its unavailable surface (cast.go).
	noCast bool
	// roleRailShown is the width of the roles rail this frame drew at the Agents view's left,
	// 0 for none (role_rail.go): the dock and the box centre between the two rails.
	roleRailShown float64
	// m15 is the zoom's motion between its stops (m15_tween.go).
	m15 m15Zoom

	// frames counts the frames built and who asked for them (frame_meter.go).
	frames frameMeter
	// chatLists are the Bench's and the Shelf's places among their rows (agents_chat_side.go).
	chatLists struct{ bench, shelf ui.ListState }

	ctx      context.Context
	src      source.Source
	update   Updater
	stream   streamLine // changes off the stream, waiting to be folded (stream_line.go)
	cardAt   cardIndex  // where each card of the open canvas stands (card_index.go)
	pending  bool
	stateRev uint64
	listRev  uint64
	// replica is the page copy drawn over the canvas (p2_replica.go); off unless the page asks.
	replica p2Replica
	// fleetGap: this machine's feed missed a delta and was asked to start over; deltas wait for its snapshot.
	fleetGap            bool
	fleetMark, fleetTag string
	// fleetFirst is the first part of this machine's fleet, its rest still on the way (fleet_parts.go).
	fleetFirst *FleetSnapshot
	// accountArrive: a machine just made, for runAccount to look for now (machineArriving).
	accountArrive chan string
	// firstCanvas, set before Run, is a canvas already read for this store (a room's probe):
	// Run shows it and the first load does not ask for it again.
	firstCanvas json.RawMessage
	// firstFleet, set before Run, is that machine's fleet as another store last read it
	// (a guest entered from the desktop): drawn at once, until the feed's own snapshot lands.
	firstFleet *FleetSnapshot
}

type Updater func(fn func())

func (s *Store) Run(ctx context.Context, src source.Source, update Updater) {
	update = s.frames.counting(update) // who asks for frames (frame_meter.go)
	s.ctx, s.src, s.update = ctx, src, update
	if seed := s.firstFleet; seed != nil {
		s.firstFleet = nil
		s.applyFleet(FleetEvent{Type: "snapshot", Snapshot: seed})
	}
	keepRevivable(src)
	s.replica.on, s.replica.boot, s.replica.local, s.replica.fixture = p2ReplicaFlag()
	// Whose store this is stands before Run, and the goroutines started here that need it are
	// told it: the field is the UI thread's, and the window's own store is wired there once
	// more after Run has begun (main.go).
	owners := s.member == nil
	if owners {
		// A room member's app reads the room's canvas and nothing of the sandbox's account,
		// first run, watches or window picker (shared/room-guest-routes.ts · MEMBER_VIEW_ROUTES).
		s.refreshAccount()
		s.accountArrive = make(chan string, 1)
		go s.runAccount(ctx)
		go s.runHereGauges(ctx, s.src, s.update)
		go s.runRemoteNotices(ctx)
		go s.runFirstRun(ctx)
		go s.loadWatches(ctx)
		s.startUse()
	}
	go s.runFaceClock(ctx)
	if s.PathRelayed {
		go followPath(ctx, src, update)
	}
	go s.runShell(ctx, owners)
	go s.readHandoffs(ctx, !owners)
	go src.Follow(ctx, func(c source.Change) {
		s.frames.hears(string(c.Kind))
		if c.Kind == source.BrowserStepFrame {
			// A step's keyframe: no view shows a still of a page any more (owner 12-25), so
			// no frame is built for one.
			return
		}
		if c.Kind == source.FleetChanged {
			// Decode the fleet before handing it to the UI, which only folds and draws it.
			var event FleetEvent
			if json.Unmarshal(c.Payload, &event) == nil {
				s.stream.hear(update, func() {
					if ctx.Err() == nil {
						s.applyFleet(event)
						s.aheadFleet()
					}
				}, true)
			}
			return
		}
		if c.Kind == source.ActivityChanged {
			s.hearActivity(ctx, update, c.Payload) // decoded here, folded with the line
			return
		}
		// Every change is folded from one line, in the order it came (stream_line.go).
		s.stream.hear(update, func() {
			if ctx.Err() != nil {
				return
			}
			switch c.Kind {
			case source.WorkspaceChanged:
				if !s.pending {
					s.stateRev++
					s.applyWorkspace(c.Payload)
				}
			case source.WorkspacesChanged:
				if !s.pending {
					s.listRev++
					s.applyList(c.Payload)
				}
			case source.LinkChanged:
				json.Unmarshal(c.Payload, &s.Link)
				s.notesLinkOf()
				s.slipLineBack()
			case source.StreamOpened:
				s.notesLink(true)
			case source.ChatEventChanged:
				s.p7RoomPushed(c.Payload)
			case source.NoteOpened:
				s.openFromNote(c.Payload)
			case source.NativeRunAsked:
				s.runNative(c.Payload)
			case source.SkinChanged:
				var skin string
				if json.Unmarshal(c.Payload, &skin) == nil {
					s.setSkin(skin)
				}
			case source.BuildChanged:
				var b struct{ ID json.RawMessage }
				if json.Unmarshal(c.Payload, &b) == nil {
					s.builds.saw(b.ID)
				}
			case source.HandoffsChanged:
				s.applyHandoffs(c.Payload)
			case source.RouteChanged:
				s.applyRoute(c.Payload)
			case source.AccountChanged:
				s.refreshAccount()
				s.gateAccountChanged()
				if s.firstShowing() || (s.routing != nil && s.routing.open) {
					s.readModelGuide()
				}
			case source.AccountRequestsChanged:
				var id string
				if json.Unmarshal(c.Payload, &id) == nil && id != "" && (s.account.sheet == nil || !s.account.sheet.busy) {
					s.openAccountTab(tabRequests)
				} else {
					s.refreshAccount()
				}
			case source.AccountEvent:
				s.addAccountToast(c.Payload)
			case source.MagpieLiveChanged:
				var values source.MagpieValues
				if json.Unmarshal(c.Payload, &values) == nil {
					if s.modelGuide.live == nil {
						s.modelGuide.live = &source.MagpieLive{}
					}
					s.modelGuide.live.Values = &values
				}
			case source.FirstRunChanged:
				s.applyFirstRun(c.Payload)
			case source.TuningChanged:
				s.applyTuningPush(c.Payload)
			case source.CardRouteChanged:
				s.applyCardRoutePush(c.Payload)
			case source.CableSignalChanged:
				s.heardCableSignal(c.Payload)
			case source.ListenChanged:
				s.onListen(c.Payload)
			case source.SubagentsChanged, source.MonitorsChanged:
				s.applyWatch(c)
			case source.RemoteHostChanged, source.UnlockGrantsChanged:
				s.applyUsePush(c)
			case source.UseSignalChanged:
				s.applyUseSignal(c.Payload, time.Now())
			default:
				s.shellChange(c)
			}
		}, streamWaits(c.Kind))
	})
	// A canvas already read for this store (a room's probe) is shown now and not asked for again.
	needCanvas := true
	if seed := s.firstCanvas; seed != nil {
		s.firstCanvas = nil
		needCanvas = !s.applyWorkspace(seed)
	}
	stateRev, listRev := s.stateRev, s.listRev
	go func() {
		// The workspace and its list, read until they land (first_load.go).
		s.firstLoadOf(ctx, src, update, stateRev, listRev, needCanvas)
		load, cancel := context.WithTimeout(ctx, 15*time.Second)
		defer cancel()
		s.readHereGauges(load, src, update)
		if raw, err := src.Activities(load); err == nil {
			var all []Activity
			if json.Unmarshal(raw, &all) == nil {
				update(func() {
					for _, a := range all {
						if _, known := s.Activity[a.TerminalID]; !known {
							s.putActivity(a)
							// Its round is heard from this first report too, so a restarted app
							// keeps the prompt it is working on.
							s.slipHeardActivity(a)
						}
					}
				})
			}
		}
		if skin, err := src.Skin(load); err == nil && skin != "" {
			update(func() {
				if ctx.Err() == nil && s.Skin == "" {
					s.setSkin(skin)
				}
			})
		}
	}()
}

// switchFront brings a workspace to the front: the desktop's focus, or the
// console's seat (source.SwitchWorkspace), and reads its canvas.
func (s *Store) switchFront(id string) {
	s.switchFrontThen(id, func(bool) {})
}

func (s *Store) switchFrontThen(id string, done func(bool)) {
	if s.pending || s.src == nil {
		done(false)
		return
	}
	if s.List.ActiveID == id && s.Workspace != nil {
		done(true)
		return
	}
	s.pending = true
	s.Err = ""
	s.stateRev++
	s.listRev++
	go func() {
		ctx, cancel := context.WithTimeout(s.ctx, 15*time.Second)
		defer cancel()
		list, err := s.src.SwitchWorkspace(ctx, id)
		var state json.RawMessage
		if err == nil {
			state, err = s.src.Workspace(ctx)
		}
		s.update(func() {
			if s.ctx.Err() != nil {
				return
			}
			s.pending = false
			if list != nil {
				s.applyList(list)
			}
			if err != nil {
				if list != nil {
					s.Workspace = nil
				}
				s.Err = fmt.Sprintf("Cannot open workspace: %v", err)
				done(false)
				return
			}
			loaded := s.applyWorkspace(state)
			if !loaded || s.List.ActiveID != id {
				s.Workspace = nil
			}
			done(loaded && s.List.ActiveID == id)
		})
	}()
}

func (s *Store) applyWorkspace(raw json.RawMessage) bool {
	var w *Workspace
	if err := json.Unmarshal(raw, &w); err != nil || w == nil {
		s.Err = "Cannot read workspace"
		return false
	}
	s.Workspace, s.Err = w, ""
	s.layNotes(true)
	return true
}

func (s *Store) applyList(raw json.RawMessage) {
	var list WorkspaceList
	if err := json.Unmarshal(raw, &list); err != nil {
		s.Err = "Cannot read workspaces"
		return
	}
	s.List = list
	s.applyWorkspaceNames()
}

// Workspace names and icons can change without a new fleet snapshot.
func (s *Store) applyWorkspaceNames() {
	s.nameWorkspaces(s.localWorkspaces())
	// Entered in a window, this machine's rows in the window's dock are the window's own copy,
	// read again only every remoteEvery: they take the names now.
	if h := s.dockHost; h != nil && h.p6.guest != nil && h.p6.guest.st == s {
		for i := range h.Machines {
			if m := &h.Machines[i]; m.ID == h.p6.guest.id && m.Snapshot != nil {
				s.nameWorkspaces(m.Snapshot.Workspaces)
			}
		}
	}
}

// nameWorkspaces gives rows the names and icons this store's list has for them.
func (s *Store) nameWorkspaces(workspaces []FleetWorkspace) {
	for i := range workspaces {
		workspace := &workspaces[i]
		meta := s.wallWorkspace(workspace.ID)
		if meta.ID == "" {
			continue
		}
		workspace.Name = meta.Name
		if meta.Icon != "" {
			workspace.Icon = &meta.Icon
		}
	}
}

// ── the zoom's data and where it stands ─────────────────────────────────

// Stop is a level the zoom rests at (zoom-path.ts · BAR_STOPS).
type Stop int

const (
	StopWorkspaces Stop = iota // the device: this machine's tiles (the app opens here)
	StopDevices                // every machine
	StopAgents                 // the open workspace's crew
	StopArtifacts              // the open workspace's browsers and notes
)

// applyFleet folds one event of this machine's feed in. After a revision gap,
// hold the last view until the replacement snapshot arrives.
func (s *Store) applyFleet(e FleetEvent) {
	if len(s.Machines) == 0 || !s.Machines[0].Local {
		s.Machines = append([]Machine{{ID: "this-desktop", Local: true, Online: true}}, s.Machines...)
	}
	m := &s.Machines[0]
	e, whole := s.fleetInParts(m, e)
	if !whole {
		return
	}
	if e.Type == "resume" {
		if m.Snapshot == nil || s.fleetGap || e.Have == "" || (e.Have != s.fleetMark && e.Have != s.fleetTag) {
			s.resyncFleet()
			return
		}
		m.Snapshot.Rev, m.Snapshot.At = e.Rev, e.At
		s.holdFleet(e.Mark, e.Tag)
		return
	}
	if m.Snapshot == nil {
		if e.Type != "snapshot" {
			return
		}
		m.Snapshot = &FleetSnapshot{}
	}
	// Waiting on a fresh snapshot after a gap: the deltas meanwhile cannot fold.
	if s.fleetGap && e.Type != "snapshot" {
		return
	}
	if !m.Snapshot.Apply(e) {
		// A missed delta (use-zoom-fleet.ts · onEvent): the feed starts over on a
		// snapshot. What was drawn stays meanwhile; it was blanked and never asked
		// for again, so a page sat on it until it was reloaded.
		s.resyncFleet()
		return
	}
	if e.Type == "snapshot" {
		s.fleetGap = false
	}
	s.holdFleet(e.Mark, e.Tag)
	if e.Type == "snapshot" || e.Type == "workspace" {
		s.applyWorkspaceNames()
	}
}

func (s *Store) holdFleet(mark, tag string) {
	s.fleetMark, s.fleetTag = mark, tag
	if r, ok := s.src.(interface{ HoldFleet(string, string) }); ok {
		r.HoldFleet(mark, tag)
	}
}

func (s *Store) resyncFleet() {
	s.fleetGap = true
	s.holdFleet("", "")
	if r, ok := s.src.(source.FleetResync); ok {
		r.ResyncFleet()
	}
}

func (s *Store) localGauges(g *Gauges) {
	if len(s.Machines) == 0 {
		s.Machines = []Machine{{ID: "this-desktop", Local: true, Online: true}}
	}
	s.Machines[0].Gauges = g
}

func (s *Store) localMachine() *Machine {
	for i := range s.Machines {
		if s.Machines[i].Local {
			return &s.Machines[i]
		}
	}
	return nil
}

func (s *Store) machineName() string {
	if m := s.localMachine(); m != nil && m.Snapshot != nil {
		return m.Snapshot.Machine.Name
	}
	return "This Mac"
}

func (s *Store) localWorkspaces() []FleetWorkspace {
	if m := s.localMachine(); m != nil && m.Snapshot != nil {
		return m.Snapshot.Workspaces
	}
	return nil
}

// frontWorkspace is the one the desktop shows (the feed's focused one).
func (s *Store) frontWorkspace() *FleetWorkspace {
	wss := s.localWorkspaces()
	m := s.localMachine()
	// The switch's answer first: on the console it is this page's seat, not the desktop's focus.
	for i := range wss {
		if s.List.ActiveID != "" && wss[i].ID == s.List.ActiveID {
			return &wss[i]
		}
	}
	for i := range wss {
		if m.Snapshot.FocusedWorkspaceID != nil && wss[i].ID == *m.Snapshot.FocusedWorkspaceID || wss[i].State == "focused" {
			return &wss[i]
		}
	}
	if len(wss) > 0 {
		return &wss[0]
	}
	return nil
}

// openWorkspace is the one the crew and the artifacts levels show.
func (s *Store) openWorkspace() *FleetWorkspace {
	wss := s.localWorkspaces()
	for i := range wss {
		if wss[i].ID == s.open {
			return &wss[i]
		}
	}
	return s.frontWorkspace()
}

// tiesOf is the wires between a workspace's agents, from its canvas when it
// is the one in memory (the crew's tree; zoom-layout.ts · crewRows).
func (s *Store) tiesOf(ws *FleetWorkspace) []zoom.Tie {
	front := s.frontWorkspace()
	if s.Workspace == nil || front == nil || ws.ID != front.ID {
		return nil
	}
	var out []zoom.Tie
	for _, c := range s.Workspace.Connections {
		out = append(out, zoom.Tie{A: c.A, B: c.B})
	}
	return out
}

func (s *Store) goStop(stop Stop) {
	if agentsDockOn && (stop == StopDevices || stop == StopWorkspaces) {
		// No devices or workspaces stop any more: their way opens the dock (agents_dock.go).
		stop = StopAgents
		s.dockOpen()
	}
	s.openFull("")
	s.openItem("")
	s.trail = nil // a stop is a new walk, not a full view's way back (full_back.go)
	s.stop = stop
	s.card = ""
	if stop == StopDevices || stop == StopWorkspaces {
		s.focus = ""
	}
	// The zoom walks to the new stop (m15_tween.go), never cutting.
	s.m15Aim()
}

// showShelf is the bar's ARTIFACTS group: the artifacts page is gone (owner 12-15), so
// its door is the Shelf — the Agents page's lower panel, and a phone's own station.
func (s *Store) showShelf() {
	s.goStop(StopAgents)
	if s.agentsChatEnabled() {
		s.chatSheet = "shelf"
	}
}

// zoomOut is the dock's ‹: one stop out (agents/artifacts → workspaces → devices).
func (s *Store) zoomOut() {
	if agentsDockOn {
		if s.stop == StopAgents {
			s.dockToggle()
			return
		}
		s.goStop(StopAgents)
		return
	}
	switch s.stop {
	case StopAgents, StopArtifacts:
		s.goStop(StopWorkspaces)
	default:
		s.goStop(StopDevices)
	}
}

// openCrew and openArtifacts are a tile's two doors. Another workspace is
// switched to first, as the renderer does (ZoomView · switchWorkspace).
func (s *Store) openCrew(id string) {
	s.open = id
	s.switchFront(id)
	s.goStop(StopAgents)
}

func (s *Store) openArtifacts(id string) {
	s.open = id
	s.switchFront(id)
	s.showShelf() // no artifacts page: the workspace's Shelf stands for it (owner 12-15)
}

// focusAgent opens an agent's card where its face is, or closes it (a second press).
func (s *Store) focusAgent(id string) {
	if s.card == id {
		s.card, s.focus = "", ""
		return
	}
	s.card, s.focus = id, id
}

// needsYouHere counts the agents of the workspace in front waiting on the owner (the board badge).
func (s *Store) needsYouHere() int {
	ws := s.frontWorkspace()
	if ws == nil {
		return 0
	}
	n := 0
	for _, a := range ws.Agents {
		if a.Phase == "waiting" {
			n++
		}
	}
	return n
}

func (s *Store) putActivity(a Activity) {
	if s.Activity == nil {
		s.Activity = map[string]Activity{}
	}
	var known *Activity
	if k, ok := s.Activity[a.TerminalID]; ok {
		known = &k
	}
	s.Activity[a.TerminalID] = MergeActivity(known, a)
	s.noteTurn(s.Activity[a.TerminalID])
	s.noteRunState(a.TerminalID, s.phaseOf(a.TerminalID), time.Now())
}

type sentReply struct {
	text string
	at   time.Time
}

// sentShown is how long the card shows what was sent, in place of its turn (quick-reply.tsx · SENT_MS).
const sentShown = 4 * time.Second

func (s *Store) draftOf(id string) *string {
	if s.drafts == nil {
		s.drafts = map[string]*string{}
	}
	if s.drafts[id] == nil {
		s.drafts[id] = new(string)
	}
	return s.drafts[id]
}

// sendReply types the draft into the agent's terminal and presses Enter
// (live-line.ts · submitLine): the card says what was sent for a moment.
func (s *Store) sendReply(id string) {
	d := s.draftOf(id)
	text := strings.TrimSpace(*d)
	if text == "" || s.src == nil {
		return
	}
	*d = ""
	s.noteInput(id)
	s.markSent(id, text)
	s.aheadStart(id, text)
	// The draft is the agent's line (live_line.go): what the box typed there already is not typed again.
	s.submitLine(id, text, func(err error) {
		if err != nil {
			s.update(func() {
				delete(s.sent, id)
				s.aheadOff(id, true)
				s.unsentLine(id)
				*s.draftOf(id) = text // the Enter never went: the words go back in the box
				s.Err = "Could not send: " + err.Error()
			})
		}
	})
}

// Sealer is the app's keychain sealer: Seal answers base64 of the sealed bytes,
// Unseal opens them again, refusing anything else (shell_secrets.go).
type Sealer interface {
	Seal(plain string) (string, error)
	Unseal(sealed string) (string, error)
}

// setSkin wears id and tells whoever keeps the window (main.go · OnSkin): a skin drawn through
// the window's material needs it on, and every other skin needs it off so no wall shows through.
func (s *Store) setSkin(id string) {
	if s.Skin == id {
		return
	}
	s.Skin = id
	if s.OnSkin != nil {
		s.OnSkin(id)
	}
}

// PickedFile is one file chosen on a phone, to be saved on the agents' machine.
type PickedFile struct {
	Name string
	Data []byte
}
