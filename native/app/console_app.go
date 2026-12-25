package app

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/cookrew/cookrew-app/native/core/api"
	"github.com/cookrew/cookrew-app/native/core/console"
	"github.com/cookrew/cookrew-app/native/core/ftps"
	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// ConsoleApp is console.cookrew.dev (console-main.tsx · ConsoleShell): the way
// in, the account's machines with the gate over them, or one machine, which is
// the whole app (a Store) reaching that machine through the relay.
type ConsoleApp struct {
	C *console.Console
	// Native shows a machine's browser cards in this device's own web view,
	// signed in with the Mac's cookies (a phone: native_pages_phone.go); nil in
	// a browser, whose cards stay on the cast.
	Native NativePages

	ctx    context.Context
	update Updater

	// Pairing is console.cookrew.dev/pair (console-main.tsx): a phone typing the
	// code a computer showed. A page of its own, which moves the address itself —
	// the console's levels would take /pair for the machines and replace it.
	Pairing bool
	// Invite is the invite link's token for this tab, held by the wiring
	// (console-invite-token.ts · inviteTokenHold): the Join page reads it from
	// here (console/ConsoleInvite.tsx).
	Invite   *console.InviteHold
	p5Invite p5InvitePage
	// p5Pair is console.cookrew.dev/pair's state (p5_console_pair_page.go).
	p5Pair p5PairPage
	// ConsoleOrigin is the console's origin where there is no page to read it from (the
	// phone app): a Mac's pairing answer names it (https://console.cookrew.dev/d/<id>#code=…).
	ConsoleOrigin string
	// PickToSend is the phone's paperclip, handed to each machine's store (Store.PickToSend).
	PickToSend func(ctx context.Context) ([]PickedFile, error)
	// PhoneEar is the phone's own recognizer, handed to each machine's store (Store.PhoneEar).
	PhoneEar PhoneEar
	// autoTried is when the phone app last opened each machine by itself.
	autoTried map[string]time.Time
	// Fragment is the code the pair page was handed in its address (/pair#ABCD-EFGH),
	// taken off it the first time the page draws (ConsolePairPage's effect).
	Fragment string
	// pairInApp: the pair page was opened from Devices (Pair this device), over a console
	// that is running: it has a way back, and a pairing that ends goes to its machine here.
	pairInApp bool

	// p4Sel is the address's shared sandbox as last read (p4_selected_sandbox.go).
	p4Sel struct {
		key string
		sel p4Selection
		// enter: the sandbox an invite's Open just joined; its room opens once the account's rooms say it.
		enter string
	}

	// Read on the UI thread only.
	devices Store // the Devices level's canvas: every machine of the account, none local
	machine *Store
	// room is an invited member's open room, drawn as the owner's app draws it (console_room.go).
	room    *consoleRoom
	inScope string
	stopIn  context.CancelFunc
	// Fullscreen is the page's full screen for the machine's menu (fullscreen.ts); nil where there is none.
	Fullscreen PageFullscreen
	// run holds what lasts this run of the app and is never written anywhere (Store.RunKept).
	run *console.MemKV

	// unwatch ends the Devices level's reads when it leaves the screen (ConsoleDevicesView · devices.watch()).
	unwatch func()
	busy    bool
	line    string
	// newer is the console page's build watch (m17_newer.go): a newer build out there.
	newer m17Newer
	// push is the account menu's notifications (m17_push.go).
	push m17Push
	// PhoneNotes is the phone app's own notification centre (phone_notes.go); nil in a browser.
	PhoneNotes PhoneNotes
	notes      phoneNotesState
	// PhoneUpdater is the phone app's own version and installer (phone_update.go); nil in a browser.
	PhoneUpdater PhoneUpdater
	upd          phoneUpdate
	// PhoneLive keeps the phone app running out of sight (phone_live.go); nil where the system does not.
	PhoneLive PhoneLive
	live      phoneLiveState

	// wrote is the address the view last wrote (followZoom): written once per change.
	wrote console.Route

	// Skin is the page's skin (cookrew.theme); KeepSkin keeps a machine's for the next load (p8_console_skin.go).
	Skin     string
	KeepSkin func(string)

	mu sync.Mutex
	// gauges: a live machine's last reading; present and nil, asked and no reading.
	gauges    map[string]*Gauges
	gaugeBusy bool
}

// NewConsoleApp wraps the console's parts.
func NewConsoleApp(c *console.Console) *ConsoleApp {
	a := &ConsoleApp{C: c, gauges: map[string]*Gauges{}, Fullscreen: consolePageFullscreen()}
	a.host().Wire(&a.devices, Door{Kind: DoorDevices})
	// ⋯ · Skin on the Devices level is this browser's (no machine here keeps the account's): worn and kept.
	a.devices.OnSkin = func(id string) {
		a.Skin = id
		if a.KeepSkin != nil {
			a.KeepSkin(id)
		}
	}
	return a
}

// host is this console (a browser's page, the phone app) as every machine it shows has it
// (session.go): its picker, its ear, its web views, what it keeps, its account and the ways
// to the account's other machines. Made when a store is stood, so what the shell handed in
// since (Native, PickToSend, PhoneEar) is in it.
func (a *ConsoleApp) host() *Host {
	h := &Host{
		SchemeAuto: true,
		Native:     a.Native,
		PickToSend: a.PickToSend,
		Ear:        a.PhoneEar,
		Fullscreen: a.Fullscreen,
	}
	if a.C == nil {
		return h // a test's app, with no console behind it
	}
	h.Kept, h.RunKept = a.C.Kept, a.runKept()
	h.OpenMachine = func(id string) { a.C.Runtime.Open(id, "", "", "") }
	h.OpenMachineAt = func(id, workspace string) { a.C.Runtime.Open(id, workspace, "", "") }
	h.MoreMachines = a.phoneMoreMachines
	// A room shared with this account opens as its member's view, over the machine (console_room.go).
	h.OpenRoom = a.openSharedRoom
	h.Account = a.phoneAccount()
	// ＋ Room orders cloud sandboxes for this account; its Share sheet and rooms are the owner's
	// own sandboxes', over the console's own lines (phone_rooms.go).
	h.Clouds, h.Rooms = a.C.Sandboxes(), a.phoneRooms()
	return h
}

// Run boots the console and follows it until ctx ends. Call it on the UI thread.
func (a *ConsoleApp) Run(ctx context.Context, update Updater) {
	a.ctx, a.update = ctx, update
	if a.Pairing {
		a.C.Session.Subscribe(func() { update(func() {}) })
		go a.C.Session.Boot(ctx)
		return
	}
	// The Devices level's own store: its sandbox panel reads and acts through the console's
	// session, and a failed sandbox's Dismiss lasts (sandbox_dismiss.go).
	a.devices.ctx, a.devices.update = ctx, update
	a.host().Wire(&a.devices, Door{Kind: DoorDevices})
	repaint := func() { update(func() { a.sync() }) }
	a.C.Session.Subscribe(repaint)
	a.C.Gate.Subscribe(repaint)
	a.C.Devices.Subscribe(repaint)
	a.C.Runtime.Subscribe(repaint)
	a.C.OnScope(func(id string) { update(func() { a.enter(id) }) })
	go func() {
		a.C.Runtime.Boot(ctx)
		repaint()
	}()
	go a.followGauges(ctx)
	go a.followPhoneUpdate(ctx)
	go a.followPhoneLive(ctx)
	a.phoneNotesTapLine() // a tap that started the app
	// A notification pressed: where it goes (console-wiring.ts · land).
	a.watchLanding()
	// The page left its own full screen (Esc in the browser's): an artifact's ends with it.
	if w, ok := a.Fullscreen.(PageFullWatch); ok {
		w.Watch(func(on bool) { update(func() { a.pageFullChanged(on) }) })
	}
}

// pageFullChanged tells the machine or the room shown that the page entered or left its own
// full screen (art_full.go · WindowFullChanged).
func (a *ConsoleApp) pageFullChanged(on bool) {
	if a.machine != nil {
		a.machine.WindowFullChanged(on)
	}
	if r := a.room; r != nil && r.st != nil {
		r.st.WindowFullChanged(on)
	}
}

// sync lays what the console knows over the Devices level's canvas.
func (a *ConsoleApp) sync() {
	a.liveSync()
	view, _ := a.C.Runtime.State()
	onDevices := view.Kind == "devices" || view.Kind == "entering"
	if onDevices && a.unwatch == nil {
		a.unwatch = a.C.Devices.Watch()
	} else if !onDevices && a.unwatch != nil {
		a.unwatch()
		a.unwatch = nil
	}
	st := a.C.Devices.Get()
	a.mu.Lock()
	defer a.mu.Unlock()
	out := make([]Machine, 0, len(st.Machines))
	for _, m := range st.Machines {
		out = append(out, a.machineOf(m))
	}
	a.devices.Machines = out
	// Who is signed in: the sandbox panel asks nothing for nobody (NewDeviceSheet · options.username).
	who := a.C.Session.Get()
	if who.Status == console.StatusIn {
		a.devices.account.status.Username = who.Username
	} else {
		a.devices.account.status.Username = ""
	}
	// Signed out: what this run held for the account's machines goes with their keys and codes.
	if who.Status == console.StatusOut {
		a.run = nil
	}
}

// machineOf is one machine as the canvas draws it (ConsoleDevicesView.tsx · canvasMachineOf).
func (a *ConsoleApp) machineOf(m console.ConsoleMachine) Machine {
	row := m.Row
	out := Machine{ID: row.ID, Name: row.Name, Online: row.Online, SignedIn: row.SignedIn, sandboxDevice: row.Sandbox != nil}
	if row.LastSeenAt != nil {
		out.lastSeen = *row.LastSeenAt
	}
	if row.Profile != nil {
		out.OS = row.Profile.OS
	}
	for _, w := range row.Workspaces {
		out.Listed = append(out.Listed, struct {
			ID   string `json:"id"`
			Name string `json:"name"`
		}{w.ID, w.Name})
	}
	// sayOf: the machine's word, else nothing when live, else what to do.
	switch {
	case m.Say != "":
		out.Said = m.Say
	case m.Standing == "live":
	case m.Standing == "locked":
		out.Said = "Prove it’s you to see inside."
	default:
		out.Said = "…"
	}
	if out.Said == "" && len(m.Snapshot) > 0 {
		var snap FleetSnapshot
		if json.Unmarshal(m.Snapshot, &snap) == nil {
			if snap.Machine.Name == "" {
				snap.Machine.Name = row.Name
			}
			out.Snapshot = &snap
		}
	}
	// Under its name (captionOf): what it holds once read, else its platform and line.
	read := out.Said == "" && out.Snapshot != nil
	ws, agents := 0, 0
	if read {
		ws = len(out.Snapshot.Workspaces)
		for _, w := range out.Snapshot.Workspaces {
			agents += w.Counts.Agents
		}
	}
	out.Caption = deviceCaption(ws, &agents, row.Online, out.OS, m.SandboxOn, m.SandboxCloud, read)
	if row.Online {
		g, asked := a.gauges[row.ID]
		out.Gauges, out.NoReading, out.GaugesWaiting = g, asked && g == nil, !asked
	}
	return out
}

var devicePlatform = map[string]string{"darwin": "Mac", "linux": "Linux", "win32": "Windows"}

// deviceCaption is machine-view.ts · deviceCaption: read, what it holds
// ("2 workspaces · 8 agents"); not read, its platform and whether it holds its
// line. A sandbox says whose it is first. agents nil: not every workspace said.
func deviceCaption(workspaces int, agents *int, online bool, os, sandboxOn, sandboxCloud string, read bool) string {
	whose := ""
	switch {
	case sandboxCloud != "":
		whose = "Cloud sandbox · " + sandboxCloud
	case sandboxOn != "":
		whose = "Sandbox on " + sandboxOn
	}
	var parts []string
	add := func(s string) {
		if s != "" {
			parts = append(parts, s)
		}
	}
	add(whose)
	if read {
		add(plural(workspaces, "workspace"))
		if agents != nil {
			add(plural(*agents, "agent"))
		}
	} else {
		if whose == "" {
			add(devicePlatform[os])
		}
		add(map[bool]string{true: "online", false: "offline"}[online])
	}
	return strings.Join(parts, " · ")
}

// followGauges reads each live machine's load under its name (RelayGaugeLine.tsx).
func (a *ConsoleApp) followGauges(ctx context.Context) {
	read := func() {
		for _, m := range a.C.Devices.Get().Machines {
			if m.Standing != "live" {
				continue
			}
			// Anything that is not a reading is no reading (shared/machine-gauges.ts · parseMachineGauges).
			raw := a.C.Calls.GaugesOf(ctx, m.Row.ID)
			g := p2ParseGauges(raw)
			a.mu.Lock()
			a.gauges[m.Row.ID] = g
			a.mu.Unlock()
		}
		a.update(func() { a.sync() })
	}
	// Asked as soon as a machine is live, then on the clock (RelayGaugeLine.tsx · ask, RELAY_GAUGE_POLL_MS).
	a.C.Devices.Subscribe(func() {
		a.mu.Lock()
		fresh := false
		for _, m := range a.C.Devices.Get().Machines {
			if _, asked := a.gauges[m.Row.ID]; m.Standing == "live" && !asked {
				fresh = true
			}
		}
		if fresh && !a.gaugeBusy {
			a.gaugeBusy = true
			go func() {
				read()
				a.mu.Lock()
				a.gaugeBusy = false
				a.mu.Unlock()
			}()
		}
		a.mu.Unlock()
	})
	t := time.NewTicker(remoteEvery)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			read()
		}
	}
}

// enter makes (or lets go of) the machine in scope: a whole app on its relay address.
func (a *ConsoleApp) enter(id string) {
	if id == a.inScope {
		return
	}
	if a.stopIn != nil {
		a.stopIn()
		a.stopIn, a.machine = nil, nil
	}
	a.inScope = id
	if id == "" {
		return
	}
	client := api.NewConsole(func() string { return a.C.MachineToken(id) })
	client.HTTP = &http.Client{Transport: keyWatch{a.C.Relay, func() { a.C.Runtime.KeyRefused(id) }}}
	client.Enter(api.Scope{Base: a.C.Relay.Base(id)})
	door := a.machineDoor(id)
	// Entered at an agent or an artifact (a notification pressed, a face pressed twice): the
	// list's read can be older than what the address names, and a crew that lacks it closes its
	// full view before the machine's own feed lands. Only a plain entry stands on the list's read.
	if route := a.C.Router.Get(); route.Kind == "machine" && route.Machine == id && (route.Agent != "" || route.Item != "") {
		door.FirstFleet = nil
	}
	st := a.standMachine(door)
	_ = a.C.Kept.Set(phoneLastMachineKey, id)
	ctx, cancel := context.WithCancel(a.ctx)
	a.machine, a.stopIn = st, cancel
	remote := &source.Remote{API: client, Account: a.C.ReachFrom(id)}
	// A file of its Shelf comes from the machine's FTP door, over the same sealed link (core/ftps).
	remote.FTP = func(ctx context.Context, fields [][2]string) (ftps.Line, error) {
		stream, err := a.C.Relay.OpenSealed(ctx, id, ftps.Kind, fields)
		if err != nil {
			return nil, err // never a nil *Stream in the interface
		}
		return stream, nil
	}
	remote.FTPToken = func() string { return a.C.MachineToken(id) }
	// Entered at a workspace: seated there before the app first reads (console-runtime.ts · takeSeat).
	if route := a.C.Router.Get(); route.Kind == "machine" && route.Machine == id && route.Workspace != "" {
		remote.TakeSeat(route.Workspace)
	}
	st.Run(ctx, remote, a.phoneNotesUpdater(st))
	// Before the app's first frame: the view starts on the level the address names (ConsoleMachine.tsx).
	a.applyRoute(id, a.C.Router.Get())
	a.wrote = console.Route{}
	if a.phoneNotesOn() {
		a.liveStart()
	}
	a.liveAskOnce()
}

// machineStore is the app a console shows of machine id, before it reads anything: a store of
// its own, the whole page's, wired with what this page or this phone has. A browser's page has
// no web view (its cards' pages are the cast's, a file keeps its face) and takes its own full
// screen for an artifact's; the phone app has its web view and is the whole screen already.
// Neither has a prefs file. The tests of what a person sees draw this store for those two ways
// in (artifact_sources_test.go).
func (a *ConsoleApp) machineStore(id string) *Store { return a.standMachine(a.machineDoor(id)) }

// standMachine stands the app of the machine behind d.
func (a *ConsoleApp) standMachine(d Door) *Store {
	// Its connect code and unlock key are kept beside the relay's, under its id (unlock_kept.go).
	st := a.host().Stand(d)
	st.KeepPanesIn(a.C.Kept, d.MachineID)     // its artifact panes as the person left them (pane_kept.go)
	st.WinFull = pageWindowFull(a.Fullscreen) // an artifact's full screen takes the page's (art_full.go)
	return st
}

// machineDoor is the way into a machine of the account from this console. Its path badge
// names it as the Devices list does (a machine here is reached through the relay, path-link.ts ·
// relayed), and it stands on the fleet that list already read of it: its crew is drawn at
// once, as a machine entered on the desktop's is, and not after its own feed crossed the relay.
func (a *ConsoleApp) machineDoor(id string) Door {
	d := Door{Kind: DoorMachine, MachineID: id}
	a.mu.Lock()
	defer a.mu.Unlock()
	for _, m := range a.C.Devices.Get().Machines {
		if row := a.machineOf(m); row.ID == id {
			d.Name, d.FirstFleet = row.Name, row.Snapshot
		}
	}
	return d
}

// phoneRooms is the owner's room calls on the phone: the registry with this session, each
// sandbox over the console's own line to it (sealed, relay.go).
func (a *ConsoleApp) phoneRooms() *phoneRooms {
	return newPhoneRooms(phoneRoomsDeps{
		Registry: func(ctx context.Context, method, path string, body any) (int, json.RawMessage) {
			token := a.C.Session.Usable(ctx)
			if token == "" {
				return 401, nil
			}
			answer := a.C.Registry(ctx, method, path, body, map[string]string{"authorization": "Bearer " + token})
			if answer.Status == 401 {
				a.C.Session.Refused()
			}
			return answer.Status, answer.Body
		},
		Machine: func(ctx context.Context, deviceID, method, route string, body []byte) (int, json.RawMessage) {
			answer := a.C.Calls.Send(ctx, deviceID, method, route, body)
			return answer.Status, answer.Body
		},
		Username: func() string {
			if who := a.C.Session.Get(); who.Status == console.StatusIn {
				return who.Username
			}
			return ""
		},
	})
}

// keyWatch tells the runtime when the machine in scope refuses this browser's key
// (ConsoleMachine.tsx · authStore → keyRefused); the relay's own refusal of the session is not that.
type keyWatch struct {
	next    http.RoundTripper
	refused func()
}

// ViaOf passes on the relay's word for the line a machine's session rides (console · Relay.ViaOf).
func (k keyWatch) ViaOf(u string) string {
	if teller, ok := k.next.(interface{ ViaOf(string) string }); ok {
		return teller.ViaOf(u)
	}
	return ""
}

func (k keyWatch) RoundTrip(req *http.Request) (*http.Response, error) {
	res, err := k.next.RoundTrip(req)
	if err != nil || res.StatusCode != http.StatusUnauthorized {
		return res, err
	}
	raw, _ := io.ReadAll(io.LimitReader(res.Body, 64<<10))
	res.Body.Close()
	res.Body = io.NopCloser(bytes.NewReader(raw))
	var said struct {
		Error any `json:"error"`
	}
	if json.Unmarshal(raw, &said) != nil || said.Error != console.RelayUnauth {
		go k.refused()
	}
	return res, nil
}

// consoleInitials is ConsoleDevicesView.tsx · initialsOf (not account-store's: it slices the first word).
func consoleInitials(username string) string {
	var words []string
	for _, w := range initialsSplit.Split(strings.TrimSpace(username), -1) {
		if w != "" {
			words = append(words, w)
		}
	}
	if len(words) == 0 {
		return "?"
	}
	if len(words) > 1 {
		return strings.ToUpper(string([]rune(words[0])[0]) + string([]rune(words[1])[0]))
	}
	r := []rune(words[0])
	return strings.ToUpper(string(r[:min(2, len(r))]))
}

// PairView is the pair page (console/console-pair.ts → ConsolePairPage.tsx).
func (a *ConsoleApp) PairView(c *ui.Context) {
	RegisterFonts()
	k := a.consoleInk(c.Theme().Dark)
	wearInk(c, k)
	if !a.pairInApp {
		a.consolePairPage(c, k)
		return
	}
	// Opened in the app: the page, and the way back to the machine (a phone has no address bar).
	ui.Box(c).Fill().Children(func() {
		a.consolePairPage(c, k)
		ui.Box(c).Absolute().Left(12).Top(12).Children(func() {
			cdQuiet(c, k, "‹ Back", a.p5Pair.busy, a.closePair).Key("cd-pair-back")
		})
	})
}

// openPair is Pair this device (PairAction.tsx · PairLink): the pair page, in the app.
func (a *ConsoleApp) openPair() {
	a.p5Pair = p5PairPage{}
	a.Pairing, a.pairInApp = true, true
}

// closePair leaves the pair page opened from Devices.
func (a *ConsoleApp) closePair() {
	if a.pairInApp {
		a.Pairing, a.pairInApp = false, false
	}
}

// View is the page.
func (a *ConsoleApp) View(c *ui.Context) {
	// /pair is a page of its own (console-main.tsx renders ConsolePairPage and nothing
	// else): its Run boots only the session, so the runtime never leaves "starting".
	if a.Pairing {
		a.PairView(c)
		return
	}
	view, notice := a.C.Runtime.State()
	// The landing page's Shared with you (console_shared_rooms.go), read once the session is in: a read
	// before it has no token and waited out the next minute (QA 0.8.214).
	a.consoleSharedRoomsShow(view.Kind == "devices" && a.C.Session.Get().Status == console.StatusIn)
	// An invited member's room stands over the Devices level, or the machine whose Room panel opened it.
	if view.Kind != "devices" && view.Kind != "machine" {
		a.leaveRoom()
	} else if a.roomView(c) {
		a.m17NewerCheck()
		a.m17NewerView(c)
		return
	}
	if view.Kind != "invite" && a.p5Invite.active {
		a.p5Invite.active = false
		a.p5Invite.turn++
	}
	if view.Kind == "machine" && a.machine != nil {
		a.machine.View(c)
		a.takeMachineSkin()
		// The address follows the view (zoom-sync.ts · followZoom), written after the frame.
		if next, ok := a.routeOfView(); ok {
			a.wrote = next
			go a.update(func() { a.C.Router.Go(next) })
		}
		// The line stands over a machine too (console-main.tsx mounts it above every page).
		a.m17NewerCheck()
		a.m17NewerView(c)
		return
	}
	RegisterFonts()
	k := a.consoleInk(c.Theme().Dark)
	wearInk(c, k)
	switch view.Kind {
	case "starting":
		a.startingPage(c, k)
	case "sign-in":
		a.signInPage(c, k, notice)
	case "invite":
		// A room's invite link, signed in or not (ConsoleShell.tsx · ConsoleInvite).
		a.consoleInvitePage(c, k, notice)
	default:
		if !a.phoneHome(c, k, view, notice) {
			a.devicesPage(c, k, view, notice)
		}
	}
	a.m17NewerCheck()
	a.m17NewerView(c)
}
