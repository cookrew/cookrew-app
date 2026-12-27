// Package source is where the UI's data comes from.
//
// A machine is read and driven through one surface, its HTTP API, by one
// implementation, Remote. Every way into a machine is a Remote on a door:
//
//   - a phone and the console: the relay, sealed where the machine has a code
//     (core/console);
//   - a machine entered on the desktop: main's guest door (guest.go);
//   - a member's room: the room's door (guest.go · RoomMember);
//   - the desktop's own machine: main's own door (own.go).
//
// Owner is the desktop's own machine. The operations named in Shared
// (shared.go) it has from a Remote on its own door, like every other device,
// so they are written once. What is still its own rides the owner link itself:
// the daemon's events, a terminal's frames, the app's own hands, the account
// the daemon holds. ledger_test.go accounts for each of those, and fails on an
// operation written for one side and not the others.
package source

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/cookrew/cookrew-app/native/core/api"
	"github.com/cookrew/cookrew-app/native/core/ftps"
	"github.com/cookrew/cookrew-app/native/core/ownerlink"
)

// Kind names a change the UI follows.
type Kind string

const (
	// WorkspaceChanged carries the focused workspace's state.
	WorkspaceChanged Kind = "workspace"
	// WorkspacesChanged carries the list of workspaces.
	WorkspacesChanged Kind = "workspaces"
	// LinkChanged carries an api.StreamState (Remote) or "live"/"failed" (Owner).
	LinkChanged Kind = "link"
	SkinChanged Kind = "skin"
	// FleetChanged carries one FleetEvent of this machine's feed (shared/fleet.ts).
	FleetChanged Kind = "fleet"
	// ActivityChanged carries one terminal's TerminalActivity (shared/turn.ts).
	ActivityChanged Kind = "activity"
	// CableSignalChanged carries one CableSignal: an agent asked another, or answered (shared/cable-signal.ts).
	CableSignalChanged Kind = "cable-signal"
	// FirstRunChanged carries the first run's {stage, task} (first-run:changed).
	FirstRunChanged Kind = "first-run"
	// RouteChanged carries the whole RouteState (route).
	RouteChanged           Kind = "route"
	AccountChanged         Kind = "account"
	AccountRequestsChanged Kind = "account-requests"
	AccountEvent           Kind = "account-event"
	MagpieLiveChanged      Kind = "launch-live"
	// BuildChanged carries the build the machine serves, {id} (mobile-api.ts · send("build")).
	BuildChanged Kind = "build"
	// HandoffsChanged carries the owner's open browser handoffs, the whole list
	// on every change (mobile-api.ts · send("handoffs"); shared/browser-handoff.ts):
	// [{cardId, reason, agentName, ...}]. A phone shows such a card on the cast.
	HandoffsChanged Kind = "handoffs"
)

// Change is one update from the source. Payload is raw JSON (Link: a JSON string).
type Change struct {
	Kind    Kind
	Payload json.RawMessage
}

// Source is the UI's data.
type Source interface {
	// Workspace is the focused workspace's state.
	Workspace(ctx context.Context) (json.RawMessage, error)
	Desk
	// AccountMachines is the account's desktops (shared/zoom-fleet.ts · AccountMachines).
	AccountMachines(ctx context.Context) (json.RawMessage, error)
	// FleetOf and GaugesOf read another machine of the account: its FleetSnapshot and its load, or null.
	FleetOf(ctx context.Context, machineID string) (json.RawMessage, error)
	GaugesOf(ctx context.Context, machineID string) (json.RawMessage, error)
	// Input types data into an agent's terminal, as keys (pty:input; /api/terminal/:id/raw).
	Input(ctx context.Context, terminalID, data string) error
	// Follow delivers changes until ctx ends. It runs on its own goroutine.
	Follow(ctx context.Context, fn func(Change))
	Terminals
	Transcripts
	Casts
}

// Desk is the machine's desk as every door reads and moves it the same way (Shared): its
// workspaces and the one in front, its skin, its load, each terminal's turn, a card closed.
type Desk interface {
	// Workspaces is the list of workspaces.
	Workspaces(ctx context.Context) (json.RawMessage, error)
	// SwitchWorkspace brings a workspace in front: the machine's own focus from its own
	// window, this device's seat from any other (mobile-api.ts · ownerWindow).
	SwitchWorkspace(ctx context.Context, id string) (json.RawMessage, error)
	Skin(ctx context.Context) (string, error)
	// Gauges is this machine's load (CPU, memory, disk, GPU), or null.
	Gauges(ctx context.Context) (json.RawMessage, error)
	// Activities is every terminal's turn (an array of TerminalActivity).
	Activities(ctx context.Context) (json.RawMessage, error)
	// RemoveNode closes a card: an agent ends its session, a browser closes, a note is deleted.
	RemoveNode(ctx context.Context, id string) error
}

func raw(v any) (json.RawMessage, error) { return json.Marshal(v) }

// Owner reads the desktop's own daemon over the owner link.
type Owner struct {
	Link *ownerlink.Link
	// PeerVia names the direct line the daemon's session to another computer of the account rides,
	// "" on the relay: the app carries those lines (core/console · PeerLines.Via). Nil: it carries none.
	PeerVia func(machine string) string
	// Shared is every operation this machine serves all doors the same way, run on own: this
	// machine through its own door (own.go, shared.go).
	Shared
	own *Remote
	// ownUp: main said its own door stands (ownReady).
	ownUp atomic.Bool

	mu        sync.Mutex
	listeners []func(Change)
	ptys      map[string]*ptyTap
	// The browser casts' relayed ports (cast.go): asked for, by nonce, and open, by id.
	portWaiters map[string]*ownerPort
	portsOpen   map[float64]*ownerPort
	// The followers of each terminal's trace:latest-changed (latest_watch.go).
	latestNudge map[string]map[chan struct{}]bool
}

// NewOwner wraps a link. Pass Owner.Dispatch as the link's event function.
func NewOwner() *Owner {
	o := &Owner{}
	o.own = ownMachine(o)
	o.Shared = o.own
	return o
}

// Dispatch routes the daemon's owner-window events to followers
// (ownerlink.EventFunc).
func (o *Owner) Dispatch(channel string, args []any) {
	if o.dispatchPty(channel, args) || o.dispatchPort(channel, args) || o.dispatchLatest(channel, args) {
		return
	}
	kind, ok := linkKind(channel)
	if !ok {
		return
	}
	var payload any
	if len(args) > 0 {
		payload = args[0]
	}
	b, err := raw(payload)
	if err != nil {
		return
	}
	o.mu.Lock()
	ls := append([]func(Change){}, o.listeners...)
	o.mu.Unlock()
	for _, fn := range ls {
		fn(Change{Kind: kind, Payload: b})
	}
}

func (o *Owner) invoke(ctx context.Context, channel string, args ...any) (json.RawMessage, error) {
	v, err := o.Link.Invoke(ctx, channel, args...)
	if err != nil {
		return nil, err
	}
	return raw(v)
}

func (o *Owner) Workspace(ctx context.Context) (json.RawMessage, error) {
	// The application can open before cookrewd has registered its handlers.
	for {
		state, err := o.invoke(ctx, "workspace:get")
		var remote *ownerlink.RemoteError
		if !errors.As(err, &remote) || remote.Message != "no handler for workspace:get" {
			return state, err
		}
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-time.After(100 * time.Millisecond):
		}
	}
}

func (o *Owner) AccountMachines(ctx context.Context) (json.RawMessage, error) {
	return o.invoke(ctx, "zoom-fleet:machines")
}

func (o *Owner) FleetOf(ctx context.Context, id string) (json.RawMessage, error) {
	return o.invoke(ctx, "zoom-fleet:fleet-of", id)
}

func (o *Owner) GaugesOf(ctx context.Context, id string) (json.RawMessage, error) {
	return o.invoke(ctx, "zoom-fleet:gauges-of", id)
}

func (o *Owner) Input(_ context.Context, id, data string) error {
	return o.Link.Send("pty:input", id, data)
}

func (o *Owner) Follow(ctx context.Context, fn func(Change)) {
	o.mu.Lock()
	o.listeners = append(o.listeners, fn)
	idx := len(o.listeners) - 1
	o.mu.Unlock()
	link, _ := raw(string(api.Live))
	fn(Change{Kind: LinkChanged, Payload: link})
	// The fleet feed is held per window (main/zoom-fleet.ts · holds): a snapshot, then deltas.
	go o.Link.Invoke(ctx, "zoom-fleet:subscribe")
	select {
	case <-ctx.Done():
	case <-o.Link.Done():
		failed, _ := raw(string(api.Failed))
		fn(Change{Kind: LinkChanged, Payload: failed})
	}
	o.mu.Lock()
	o.listeners[idx] = func(Change) {}
	o.mu.Unlock()
}

// Remote reads a machine over HTTP and its shared event stream.
type Remote struct {
	API *api.Client
	// Account reaches the account's other machines (the console signed in); nil on a machine's own page.
	Account AccountReach
	// FTP opens a sealed stream of kind "ftp" to the machine (its FTP door,
	// file_fetch.go); nil where there is no sealed link (a machine's own page).
	FTP ftps.Opener
	// FTPToken is the credential the door asks a connect-code session for (the pairing).
	FTPToken func() string
	// RoomLoose: a room member's app on the room's sandbox. Its Active-board words go through the
	// room's message routes, the only ones a member's pass opens (loose.go · roomLoose*).
	RoomLoose bool
	// BodyMax is the most one request's body may be on this road, 0 where the road carries what
	// the machine saves (the desktop's guest door takes GuestBodyMax): an attachment over it is
	// refused in the file's words before it leaves (AttachLimit).
	BodyMax int

	fleetMark, fleetTag string     // set only after the app applies an event
	canvas              heldCanvas // the document this device holds, and its tag (canvas_held.go)

	mu         sync.Mutex
	seat       string
	stopStream context.CancelFunc
}

func (r *Remote) get(ctx context.Context, path string) (json.RawMessage, error) {
	var out json.RawMessage
	err := r.API.Get(ctx, r.seatedPath(path), &out)
	return out, err
}

func (r *Remote) Workspace(ctx context.Context) (json.RawMessage, error) {
	return r.readWorkspace(func() (json.RawMessage, error) { return r.get(ctx, r.canvasPath()) })
}

// FirstWorkspace reads a canvas that is still arriving past the usual request deadline.
func (r *Remote) FirstWorkspace(ctx context.Context) (json.RawMessage, error) {
	return r.readWorkspace(func() (json.RawMessage, error) {
		answer, err := r.API.GetTaggedGrowing(ctx, r.seatedPath(r.canvasPath()), "")
		return answer.Body, err
	})
}

func (r *Remote) readWorkspace(read func() (json.RawMessage, error)) (json.RawMessage, error) {
	keep := r.canvas.reading()
	raw, err := read()
	if err != nil {
		return raw, err
	}
	// What the app is shown is the read with the changes that came meanwhile laid on it.
	shown, again := keep(raw)
	if again {
		r.redial()
	}
	return shown, nil
}

// redial ends the event stream; Follow dials it again at once, saying the document that is held.
func (r *Remote) redial() {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.stopStream != nil {
		r.stopStream()
	}
}

func (r *Remote) Workspaces(ctx context.Context) (json.RawMessage, error) {
	return r.get(ctx, "/api/workspaces")
}

func (r *Remote) Skin(ctx context.Context) (string, error) {
	var skin struct{ Skin string }
	err := r.API.Get(ctx, "/api/skin", &skin)
	return skin.Skin, err
}

// ErrNotSignedIn is a Remote with no account to reach the other machines
// through: a machine's own page, or the console before its sign-in.
var ErrNotSignedIn = errors.New("source: the console is not signed in")

func (r *Remote) AccountMachines(ctx context.Context) (json.RawMessage, error) {
	if r.Account == nil {
		return nil, ErrNotSignedIn
	}
	return r.Account.AccountMachines(ctx)
}

func (r *Remote) FleetOf(ctx context.Context, id string) (json.RawMessage, error) {
	if r.Account == nil {
		return nil, ErrNotSignedIn
	}
	return r.Account.FleetOf(ctx, id)
}

func (r *Remote) GaugesOf(ctx context.Context, id string) (json.RawMessage, error) {
	if r.Account == nil {
		return nil, ErrNotSignedIn
	}
	return r.Account.GaugesOf(ctx, id)
}

// inputNonce names this client's keystroke batches, so the Mac types a batch
// sent twice once (raw-input-queue.ts: nonce.serial).
var (
	inputNonce  = fmt.Sprintf("%x", time.Now().UnixNano())[:13]
	inputSerial atomic.Int64
)

func (r *Remote) Input(ctx context.Context, id, data string) error {
	batch := fmt.Sprintf("%s.%s", inputNonce, strconv.FormatInt(inputSerial.Add(1), 36))
	return r.API.Do(ctx, http.MethodPost, "/api/terminal/"+url.PathEscape(id)+"/raw", map[string]string{"data": data, "id": batch}, nil)
}

func (r *Remote) RemoveNode(ctx context.Context, id string) error {
	return r.API.Do(ctx, http.MethodDelete, "/api/nodes/"+url.PathEscape(id), nil, nil)
}

func (r *Remote) Activities(ctx context.Context) (json.RawMessage, error) {
	return r.get(ctx, "/api/activity")
}

func (r *Remote) Gauges(ctx context.Context) (json.RawMessage, error) {
	return r.get(ctx, "/api/fleet/gauges")
}

// FleetResync is a source that can start its fleet feed over from a snapshot,
// for a feed that missed a delta (a rev gap): the renderer reopens its feed
// then (use-zoom-fleet.ts · onEvent), and a missed delta cannot be rebuilt
// from the ones after it.
type FleetResync interface {
	ResyncFleet()
}

// Reviver is a source whose live streams can be started over at once: a page
// brought back to the front cannot trust that they heard everything meanwhile.
type Reviver interface {
	Revive()
}

// ResyncFleet ends the fleet stream; it reconnects at once, on a snapshot.
func (r *Remote) ResyncFleet() {
	r.HoldFleet("", "")
	r.API.Revive("/api/fleet/stream")
}

// HoldFleet records the last fleet event the app successfully applied.
func (r *Remote) HoldFleet(mark, tag string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.fleetMark, r.fleetTag = mark, tag
}

func (r *Remote) fleetQuery(bool) string {
	if r.API.NoRouteSchema {
		return ""
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	have := r.fleetTag
	if have == "" {
		have = r.fleetMark
	}
	// parts: the first fleet may come as two events (app/fleet_parts.go).
	return "fleet=1&parts=1&have=" + url.QueryEscape(have)
}

// Revive ends every stream this page holds; each reconnects at once, on a snapshot.
func (r *Remote) Revive() { r.API.Revive("") }

// ResyncFleet asks the window's hold again: every subscribe reopens the service
// stream with a snapshot first (main/zoom-fleet.ts). The hold is released
// first so its count stays one.
func (o *Owner) ResyncFleet() {
	if o.Link == nil {
		return
	}
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		o.Link.Invoke(ctx, "zoom-fleet:unsubscribe")
		o.Link.Invoke(ctx, "zoom-fleet:subscribe")
	}()
}

// followFleet holds the machine's fleet feed: unnamed events, each a
// FleetEvent, the first a snapshot (remote-api.ts · subscribeZoomFleet).
func (r *Remote) followFleet(ctx context.Context, fn func(Change)) {
	r.API.Events(ctx, api.StreamOptions{
		Path:                "/api/fleet/stream",
		Query:               r.fleetQuery,
		Opening:             api.OpeningFleet,
		KeepInitialSnapshot: true,
		MaxDelay:            8 * time.Second,
		OnEvent: func(e api.Event) {
			if e.Name == "message" && json.Valid(e.Data) {
				fn(Change{Kind: FleetChanged, Payload: e.Data})
			}
		},
	})
}

func seated(path, seat string) string {
	if seat == "" {
		return path
	}
	sep := "?"
	if strings.Contains(path, "?") {
		sep = "&"
	}
	return path + sep + "seat=" + url.QueryEscape(seat)
}

func (r *Remote) SwitchWorkspace(ctx context.Context, id string) (json.RawMessage, error) {
	var answer json.RawMessage
	err := r.API.Do(ctx, http.MethodPost, "/api/workspaces/switch", map[string]string{"id": id}, &answer)
	if err != nil {
		return nil, err
	}
	var scope struct{ Seat string }
	if err := json.Unmarshal(answer, &scope); err != nil {
		return nil, err
	}
	r.mu.Lock()
	r.setSeat(scope.Seat)
	r.mu.Unlock()
	return answer, nil
}

// setSeat invalidates the old stream under mu. Its replacement takes a snapshot.
func (r *Remote) setSeat(seat string) {
	if r.seat == seat {
		return
	}
	r.seat = seat
	if r.stopStream != nil {
		r.stopStream()
	}
}

func (r *Remote) streamList(raw json.RawMessage, seat string) json.RawMessage {
	if seat == "" {
		return raw
	}
	var list struct {
		Workspaces []struct{ ID string }
	}
	if json.Unmarshal(raw, &list) != nil {
		return raw
	}
	for _, ws := range list.Workspaces {
		if ws.ID == seat {
			var fields map[string]json.RawMessage
			if json.Unmarshal(raw, &fields) == nil {
				fields["activeId"], _ = json.Marshal(seat)
				data, _ := json.Marshal(fields)
				return data
			}
			return raw
		}
	}
	// The seated workspace was removed. Go back to following desktop focus.
	r.mu.Lock()
	if r.seat == seat {
		r.setSeat("")
	}
	r.mu.Unlock()
	return raw
}

// THE TWO FEEDS. What a machine tells as it happens reaches its own window on the owner
// link (main · webContents.send) and every other device on its stream (/api/events). The
// two are named apart in the daemon and here, so a change told to one is easily not told
// to the other: until 2026-12-26 a device was never told a new row of the event log, and
// its bar read the log once and did not follow it, where the window's did. linkKind and
// streamKind are the two readings; feed_test.go holds every change one of them carries
// and the other does not to a reason.

// linkKind is the change one of the daemon's events to its own window carries, if it is one.
func linkKind(channel string) (Kind, bool) {
	switch channel {
	case "workspace:state":
		return WorkspaceChanged, true
	case "workspace:list":
		return WorkspacesChanged, true
	case "skin:changed":
		return SkinChanged, true
	case "zoom-fleet:event":
		return FleetChanged, true
	case "terminal:activity":
		return ActivityChanged, true
	case "cable:signal":
		return CableSignalChanged, true
	case "first-run:changed":
		return FirstRunChanged, true
	case "route":
		return RouteChanged, true
	case "account:changed", "account:locked":
		return AccountChanged, true
	case "account:requests":
		return AccountRequestsChanged, true
	case "account:event":
		return AccountEvent, true
	case "launch-live":
		return MagpieLiveChanged, true
	case "card-route":
		return CardRouteChanged, true
	case "terminal:tuning":
		return TuningChanged, true
	case "chat:event":
		return ChatEventChanged, true // room.go
	case "browser:step-frame":
		return BrowserStepFrame, true
	case "browser:handoffs":
		return HandoffsChanged, true
	}
	return watchKind(channel)
}

// streamKind is the change an event of a machine's stream carries, if it is one.
func streamKind(name string) (Kind, bool) {
	switch name {
	case "workspace":
		return WorkspaceChanged, true
	case "workspaces":
		return WorkspacesChanged, true
	case "activity":
		return ActivityChanged, true
	case "signal":
		return CableSignalChanged, true
	case "route":
		return RouteChanged, true
	case "card-route":
		return CardRouteChanged, true
	case "tuning":
		return TuningChanged, true
	case "build":
		return BuildChanged, true
	case "handoffs":
		return HandoffsChanged, true
	case "skin":
		return SkinChanged, true
	case "event":
		return EventLogged, true
	case "launch-live":
		return MagpieLiveChanged, true
	case "serving-moved":
		return DoorMoved, true
	case "opened":
		return StreamOpened, true
	}
	return watchKind(name)
}

func (r *Remote) Follow(ctx context.Context, fn func(Change)) {
	go r.followFleet(ctx, fn)
	first := true
	// Whole activities alone, after a part that did not fit (activity_parts.go). A room's member asks for
	// no parts: the address of their stream is held to its boot nonce (shared/room-guest-routes.ts).
	plain := r.RoomLoose
	for ctx.Err() == nil {
		r.mu.Lock()
		streamCtx, stop := context.WithCancel(ctx)
		r.stopStream = stop
		seat := r.seat
		r.mu.Unlock()
		path := "/api/events"
		if !plain {
			path += "?keep=1"
		}
		plain = r.RoomLoose
		parts := activityParts{}
		r.API.Events(streamCtx, api.StreamOptions{
			Path:                seated(path, seat),
			KeepInitialSnapshot: !first,
			Query:               r.canvasQuery,
			Opening:             api.OpeningWorkspace,
			OnEvent: func(e api.Event) {
				if streamCtx.Err() != nil {
					return
				}
				if e.Name == "activity-part" {
					whole, ok := parts.laid(e.Data)
					if !ok {
						plain = true
						stop() // dial again, for whole ones
						return
					}
					fn(Change{Kind: ActivityChanged, Payload: whole})
					return
				}
				// What changed in the document (canvas_doc.go): laid on the one held, and the app is handed the whole.
				if e.Name == "workspace-patch" {
					whole, again := r.canvas.patched(e.Data)
					if again {
						r.redial()
					}
					if whole != nil {
						fn(Change{Kind: WorkspaceChanged, Payload: whole})
					}
					return
				}
				kind, ok := streamKind(e.Name)
				if !ok {
					return
				}
				payload := e.Data
				switch kind {
				case ActivityChanged:
					parts.whole(e.Data)
				case WorkspaceChanged:
					r.canvas.streamed(payload)
				case WorkspacesChanged:
					payload = r.streamList(e.Data, seat)
				case SkinChanged:
					// The stream says {skin}; the change carries the skin itself, as the link's does.
					var said struct{ Skin json.RawMessage }
					if json.Unmarshal(e.Data, &said) != nil || len(said.Skin) == 0 {
						return
					}
					payload = said.Skin
				}
				fn(Change{Kind: kind, Payload: payload})
			},
			OnState: func(s api.StreamState) {
				if streamCtx.Err() == nil {
					b, _ := raw(string(s))
					fn(Change{Kind: LinkChanged, Payload: b})
					if held := r.canvas.spared(s); held != nil {
						fn(Change{Kind: WorkspaceChanged, Payload: held})
					}
				}
			},
		})
		r.mu.Lock()
		reopen := streamCtx.Err() != nil && ctx.Err() == nil
		r.stopStream = nil
		r.mu.Unlock()
		stop()
		first = false
		if !reopen {
			return
		}
	}
}

// Seat is the workspace this client sits at, "" while it follows the machine's own focus (the
// machine's own window always does).
func (r *Remote) Seat() string {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.seat
}

// TakeSeat sits this page at a workspace of the machine before anything is read
// (device-seat.ts · takeSeat): the console's address named it.
func (r *Remote) TakeSeat(id string) {
	r.mu.Lock()
	r.setSeat(id)
	r.mu.Unlock()
}

// Beacon posts the phone page's vitals to its machine (phone-beacon.ts → /api/beacon, appended
// to the machine's black-box log).
func (r *Remote) Beacon(ctx context.Context, vitals any) error {
	return r.API.Do(ctx, http.MethodPost, "/api/beacon", vitals, nil)
}
