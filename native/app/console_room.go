package app

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/cookrew/cookrew-app/native/core/api"
	"github.com/cookrew/cookrew-app/native/core/console"
	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// AN INVITED MEMBER'S ROOM, ON THE CONSOLE (owner 2026-12-10: the console an
// invited client uses shows the room as the owner's app draws it). The console's
// own Store for the room's workspace, as p6_room_app.go stands one on the
// desktop, but reached from this page itself: the relay with this page's session,
// a guest pass and this page's device key signing each call (console.GuestRelay).
// The member's box asks the room's agent through the room; no key is typed into
// a terminal. A room whose canvas is refused (a relay, registry or sandbox from
// before members read it) is said so on the Devices level, as before.

// consoleRoom is the member's open room on this page.
type consoleRoom struct {
	room p4RoomView
	// fromMachine: opened from a machine's Room panel (openSharedRoom); its way back is the panel's.
	fromMachine bool
	state       string // probing | open | refused
	st          *Store
	stop        context.CancelFunc
	refused     string
}

// consoleRoomRefused is said when the room's canvas cannot be read from here.
const consoleRoomRefused = "This room can’t be opened here yet. Its owner’s Cookrew needs updating; try again later."

// roomGuest is the relay for one room, from this page.
func (a *ConsoleApp) roomGuest(room p4RoomView) *console.GuestRelay {
	return &console.GuestRelay{
		Room:     console.GuestRoom{Owner: room.Account, DeviceID: room.DeviceID},
		Relay:    a.C.Relay,
		Registry: a.C.Registry,
		Session:  a.C.Session.Usable,
		Device:   a.C.DeviceKey,
	}
}

// roomClient is an api.Client on the room's sandbox; the guest relay supplies the credential.
func roomGuestClient(g *console.GuestRelay) *api.Client {
	client := api.NewConsole(func() string { return "" })
	client.HTTP = &http.Client{Transport: g}
	// A member's streams name no route schema: the room's guest routes would refuse them (404).
	client.NoRouteSchema = true
	client.Enter(api.Scope{Base: g.Base()})
	return client
}

// openRoom asks the room's canvas once: answered, the member's app stands up on it.
func (a *ConsoleApp) openRoom(room p4RoomView) {
	if r := a.room; r != nil && r.room.DeviceID == room.DeviceID && r.state != "refused" {
		return
	}
	a.leaveRoom()
	r := &consoleRoom{room: room, state: "probing"}
	a.room = r
	g := a.roomGuest(room)
	client := roomGuestClient(g)
	go func() {
		ctx, cancel := context.WithTimeout(a.ctx, 20*time.Second)
		defer cancel()
		var canvas struct {
			Nodes []json.RawMessage `json:"nodes"`
		}
		err := client.Get(ctx, "/api/workspace", &canvas)
		a.update(func() {
			if a.room != r || r.state != "probing" {
				return
			}
			if err != nil {
				r.state, r.refused = "refused", consoleRoomRefused
				if r.fromMachine && a.machine != nil {
					a.machine.promptError(consoleRoomRefused) // no Devices notice to say it on
				}
				return
			}
			a.standRoom(r, g, client)
		})
	}()
}

// openSharedRoom is the Room panel's Shared with you on a machine (dock_shared.go): the room
// opens as the member's view over it.
func (a *ConsoleApp) openSharedRoom(row source.RoomRow) {
	if row.DeviceID == "" || row.Owner == "" {
		return
	}
	a.openRoom(p4RoomView{ID: row.RoomID, DeviceID: row.DeviceID, Account: row.Owner, Workspace: row.Workspace, State: row.State})
	if r := a.room; r != nil && r.room.DeviceID == row.DeviceID {
		r.fromMachine = true
	}
}

// standRoom is the member's app on the room's workspace.
func (a *ConsoleApp) standRoom(r *consoleRoom, g *console.GuestRelay, client *api.Client) {
	st := a.roomStore(r, client)
	ctx, cancel := context.WithCancel(a.ctx)
	r.st, r.stop, r.state = st, cancel, "open"
	st.Run(ctx, &source.Remote{API: client, RoomLoose: true}, a.update)
}

// roomStore is the member's store on room r as this page wires it, before it reads the room.
// The one place it is wired: a check of what a member sees in a console or on a phone runs on
// the store they get (artifact_sources_test.go).
func (a *ConsoleApp) roomStore(r *consoleRoom, client *api.Client) *Store {
	st := &Store{SchemeAuto: true, Native: a.Native, PickToSend: a.PickToSend, PhoneEar: a.PhoneEar, stop: StopAgents}
	st.PathRelayed, st.PathMachines, st.PathDesktop = true, true, "@"+r.room.Account+"’s sandbox"
	st.member = &roomMember{owner: r.room.Account, reads: newMemberReads(a.keptStore(), r.room.Account, r.room.DeviceID), me: a.signedInAs, say: func(words string, done func(string)) {
		go func() {
			ctx, cancel := context.WithTimeout(a.ctx, 30*time.Second)
			defer cancel()
			said := roomSay(ctx, client, words)
			a.update(func() { done(said) })
		}()
	}}
	if r.fromMachine {
		st.LeaveRoom = a.leaveRoom // the room's panel leads back to this account's machines (dock_shared.go)
	}
	st.WinFull = pageWindowFull(a.Fullscreen)      // an artifact's full screen takes the page's (art_full.go)
	st.KeepPanesIn(a.keptStore(), r.room.DeviceID) // its artifact panes as the member left them (pane_kept.go)
	return st
}

// keptStore is where this page or phone keeps its own things (localStorage, the app's file); nil in tests.
func (a *ConsoleApp) keptStore() keptKV {
	if a.C == nil {
		return nil
	}
	return a.C.Kept
}

// signedInAs is the console's signed-in user id ("" signed out, or in tests).
func (a *ConsoleApp) signedInAs() string {
	if a.C == nil {
		return ""
	}
	if who := a.C.Session.Get(); who.Status == console.StatusIn {
		return who.Username
	}
	return ""
}

// roomSay posts a line in the room (an ask of its agent with @agent); "" when said, else the room's word for why not.
func roomSay(ctx context.Context, client *api.Client, words string) string {
	err := client.Do(ctx, http.MethodPost, "/api/room/messages", map[string]string{"text": words}, nil)
	if err == nil {
		return ""
	}
	var he *api.HTTPError
	if !errors.As(err, &he) {
		return "offline"
	}
	var said struct {
		Error string `json:"error"`
	}
	if json.Unmarshal([]byte(he.Body), &said) == nil && said.Error != "" && !strings.Contains(said.Error, " ") {
		return said.Error
	}
	switch he.Status {
	case http.StatusConflict:
		return "room_ended"
	case http.StatusTooManyRequests:
		return "rate_limited"
	case http.StatusUnauthorized, http.StatusNotFound:
		return "removed"
	}
	return "failed"
}

// leaveRoom lets go of the member's room.
func (a *ConsoleApp) leaveRoom() {
	if r := a.room; r != nil && r.stop != nil {
		r.stop()
	}
	a.room = nil
}

// roomView draws the member's open room over the page; false when none is open.
func (a *ConsoleApp) roomView(c *ui.Context) bool {
	r := a.room
	if r == nil || r.st == nil {
		return false
	}
	// The room is one workspace: its devices stop is this page's Devices level.
	if r.st.stop == StopDevices {
		a.leaveRoom()
		return false
	}
	r.st.View(c)
	return true
}

// p4RoomOpenButton is the notice's OPEN for a room this account is a member of, and why it did not open.
func (a *ConsoleApp) p4RoomOpenButton(c *ui.Context, k Ink, sel p4Selection, username string) {
	if sel.Kind != "found" || sel.Room.Account == username || sel.Room.State == "ended" {
		return
	}
	room := sel.Room
	if r := a.room; r != nil && r.room.DeviceID == room.DeviceID && r.state == "refused" {
		ui.Text(c, r.refused).Font(Sans).FontSize(12).TextColor(k.InkSoft).Wrap().MaxWidth(260)
	}
	busy := a.room != nil && a.room.room.DeviceID == room.DeviceID && a.room.state == "probing"
	word := "OPEN"
	if busy {
		word = "OPENING…"
	}
	cdQuiet(c, k, word, busy, func() { a.openRoom(room) }).Label("Open @" + room.Account + "’s room").Key("cd-open-room")
}
