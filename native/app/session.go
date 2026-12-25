package app

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// ONE WAY INTO A MACHINE (owner 2026-12-25: this machine, another machine and a sandbox, from
// the desktop, a phone and the console, are to be one experience).
//
// A machine's app is a Store. It used to be made in six places (the desktop's
// window, a machine entered in that window, a machine on the phone or the
// console, a machine's own page, a member's room on either), each setting the
// hooks it remembered: a hook added for one was missing from the others, and
// the same machine felt different from each device.
//
// Now there is one, Host.Stand (Host.Wire for the window's own store, which is
// made before its window). Everything that may differ between two sessions is
// said by two values, and nothing else may:
//
//	Host  the app in the person's hands: what this device gives every machine it
//	      shows (its file picker, its ear, what it keeps, its web views, how it
//	      goes to another machine). One per shell, the same for every machine.
//	Door  how this device reaches that one machine: which it is, whether it is
//	      this device itself, whether it is drawn inside another machine's
//	      window, whether the person is only a member there.
//
// A new hook goes on Host or Door and is handed out in Wire, so every way in
// has it. Where one cannot, sessionGaps says which and why, and
// session_test.go holds the whole table: a cell that changes shows there.

// Host is the app in the person's hands, for every machine it shows.
type Host struct {
	// SchemeAuto: this device's pages follow the system's dark appearance (a
	// browser's page, a phone); the desktop's window is always light.
	SchemeAuto bool
	// Skin is the skin this device wore last; KeepSkin keeps a machine's for the
	// next time (a page's cookrew.theme). Nil where the device keeps none.
	Skin     func() string
	KeepSkin func(string)
	// Native shows a machine's browser cards in this device's own web views; nil
	// where it has none (a browser's page): the cast shows them.
	Native NativePages
	// PickFiles and PickFolder are this device's own dialogs. The paths they
	// answer are this device's, so they go into a draft as they are only where
	// the machine is this device (DoorOwn).
	PickFiles  func() ([]string, error)
	PickFolder func() (string, error)
	// PickToSend picks on this device and reads the picks here (a phone's photos,
	// a page's file input): the bytes are saved on the machine, whose paths go
	// into the draft. Where a device has only its dialog, a machine that is not
	// this device gets the dialog's picks read here the same way (pickToSend).
	PickToSend func(ctx context.Context) ([]PickedFile, error)
	// Ear is this device's own recognizer (a phone's); nil where the machine's ear hears.
	Ear PhoneEar
	// Kept is this device's lasting storage, RunKept its memory for this run only.
	Kept    keptKV
	RunKept keptKV
	// KeptOfMachines is where this device keeps what it holds of another machine to unlock
	// it (its connect code, its unlock key as checked; unlock_kept.go). Nil is Kept: a
	// phone's and a page's storage is the app's alone. The desktop gives its run's memory,
	// so a machine entered there is asked for its code once a run and not at every visit,
	// and nothing of another machine is written where every process of the person's reads.
	KeptOfMachines keptKV
	// OpenMachine and OpenMachineAt go into another machine of the account where
	// the app has a router for it (the console's, the phone app's); nil where a
	// machine is entered inside this window (the desktop's).
	OpenMachine   func(id string)
	OpenMachineAt func(id, workspace string)
	// MoreMachines are the account's machines this device's console knows.
	MoreMachines func() []Machine
	// OpenRoom opens a room shared with this account as its member, where the app
	// has its own view for it (the console's); nil: the desktop's.
	OpenRoom func(room source.RoomRow)
	// Account is the console's own account, worn as the bar's avatar; Fullscreen
	// its page's full screen. Nil on the desktop, whose window has its own.
	Account    *ConsoleAccount
	Fullscreen PageFullscreen
	// Clouds and Rooms are the account's sandboxes and rooms where they are this
	// device's own calls (the console's, with its session) and not the machine's.
	Clouds source.CloudSandboxes
	Rooms  interface {
		source.RoomChat
		source.RoomInvites
	}
}

// DoorKind is which machine a session is of, as far as the app around it cares.
type DoorKind int

const (
	// DoorOwn: the machine is this device (the desktop's window beside its own cookrewd).
	DoorOwn DoorKind = iota
	// DoorPage: a machine's own served page: this page is that machine's.
	DoorPage
	// DoorMachine: another machine of the account, or a sandbox of it.
	DoorMachine
	// DoorRoom: another account's room, read as one of its members.
	DoorRoom
	// DoorDevices: no machine at all: the console's Devices level, over every machine.
	DoorDevices
)

// Door is how this device reaches one machine.
type Door struct {
	Kind DoorKind
	// MachineID is the machine reached; "" where the app stands on the machine
	// itself, in a member's room, and on the Devices level.
	MachineID string
	// Name is the machine as the path badge names it ("" while not known).
	Name string
	// Inside is the window's own store when the machine is drawn inside it (the
	// desktop's guest and its member room): that window keeps the bar, the dock,
	// the account and the ways to other machines.
	Inside *Store
	// Scope is the name this device keeps the machine's things under (its panes as the person
	// left them; inside a window, its web views too): a room's sandbox, by its device; "" is MachineID.
	Scope string
	// Member makes it a room member's app (DoorRoom).
	Member *roomMember
	// Stop is where it opens: a room on its crew.
	Stop Stop
	// FirstFleet and FirstCanvas are what was already read of the machine: drawn
	// at once, and the canvas not asked for a second time.
	FirstFleet  *FleetSnapshot
	FirstCanvas json.RawMessage
	// LeaveRoom: a member's room opened from a machine's Room panel goes back there.
	LeaveRoom func()
}

// scope is the name this device keeps the machine behind d under.
func (d Door) scope() string {
	if d.Scope != "" {
		return d.Scope
	}
	return d.MachineID
}

// Stand makes the app of the machine behind d: every hook it has comes from here.
func (h *Host) Stand(d Door) *Store {
	st := &Store{stop: d.Stop, firstFleet: d.FirstFleet, firstCanvas: d.FirstCanvas}
	h.Wire(st, d)
	return st
}

// Wire hands st what this device gives the machine behind d, and what d says of
// it. Stand calls it; the window's own store, which stands before its window
// does, is wired with it once its parts are there. Wiring again is harmless.
func (h *Host) Wire(st *Store, d Door) {
	if h == nil {
		h = &Host{}
	}
	st.host, st.doorKind = h, d.Kind
	st.member = d.Member
	st.LeaveRoom = d.LeaveRoom
	if d.Kind != DoorDevices {
		st.SchemeAuto = h.SchemeAuto
	}
	switch d.Kind {
	case DoorOwn, DoorPage:
		// The machine is this device, or this page is the machine's own.
		st.PhonePage = d.Kind == DoorPage
		st.Native = h.Native
		st.PickFiles, st.PickWorkspaceFolder, st.PickToSend = h.PickFiles, h.PickFolder, h.PickToSend
		st.PhoneEar = h.Ear
		st.Kept, st.RunKept = h.Kept, h.RunKept
		if h.Skin != nil {
			st.KeptSkin = h.Skin()
		}
		st.KeepSkin = h.KeepSkin
		h.wireAccount(st)
	case DoorMachine, DoorRoom:
		// A machine away from this device: named, and reached over a relay.
		st.MachineID = d.MachineID
		st.PathRelayed, st.PathMachines, st.PathDesktop = true, true, d.Name
		if d.Kind == DoorMachine {
			// The paperclip: this device's picks, read here and saved there. A member's
			// room takes words only (its door carries no attachment; pickFiles says so).
			st.PickToSend = h.pickToSend()
			// What this device holds of that machine to unlock it, under its id.
			st.Kept, st.RunKept = h.keptOfMachines(), h.RunKept
		}
		if d.Inside != nil {
			h.wireInside(st, d)
			return
		}
		st.Native, st.PhoneEar = h.Native, h.Ear
		// It has no prefs file and no window of its own: its artifact panes are kept with what
		// this page or this phone keeps, under its name (pane_kept.go), and an artifact's full
		// screen takes the page's (art_full.go · pageWindowFull; none on a phone, the whole screen already).
		st.KeepPanesIn(h.Kept, d.scope())
		st.WinFull = pageWindowFull(h.Fullscreen)
		if d.Kind == DoorRoom {
			// The person's own face on the bar and the page's full screen in its menu, as in a
			// machine of theirs; nothing of their account is ordered or opened from inside
			// another account's room (sessionGaps: gapRoom).
			st.ConsoleAccount, st.PageFullscreen = h.Account, h.Fullscreen
			return
		}
		h.wireAccount(st)
	case DoorDevices:
		// The console's Devices level: every machine of the account, none of them local.
		st.OnConsole = true
		st.OpenMachine = h.OpenMachine
		st.Clouds, st.Kept = h.Clouds, h.Kept
		// Its bar wears the account's face, and its landing card lists the rooms shared with it.
		st.ConsoleAccount, st.Rooms = h.Account, h.Rooms
	}
}

// wireAccount hands st the account's side of this device: the ways to its other
// machines, its rooms and sandboxes, its face on the bar.
func (h *Host) wireAccount(st *Store) {
	st.OpenMachine, st.OpenMachineAt, st.MoreMachines = h.OpenMachine, h.OpenMachineAt, h.MoreMachines
	st.OpenRoom = h.OpenRoom
	st.Clouds, st.Rooms = h.Clouds, h.Rooms
	st.ConsoleAccount, st.PageFullscreen = h.Account, h.Fullscreen
}

// wireInside is a machine drawn inside the window of another (the desktop's
// guest, its member room): no title line of its own, and the window's dock.
// What the window's store holds for the account (sandboxes, rooms, the ways to
// other machines) stays the window's: sessionGaps says what else is not here yet.
func (h *Host) wireInside(st *Store, d Door) {
	st.dockHost = d.Inside
	st.p6.guestIn = true
	scope := d.scope()
	st.pane.scope = scope // its panes are kept in the window's prefs, under the machine (artifact_pane.go)
	// Its file artifacts show their page in the window's web views; a machine of the person's own
	// account shows its coboard there too, a room's sandbox keeps to its files (native_away.go).
	if d.Kind == DoorMachine {
		st.Native = d.Inside.awayNativeOwn(scope)
	} else {
		st.Native = d.Inside.awayNative(scope)
	}
	st.PhoneEar = lentEar{d.Inside} // its box hears with the window's ear: the microphone of this desk (prompt_voice.go)
}

// keptOfMachines is where what this device holds of another machine is kept.
func (h *Host) keptOfMachines() keptKV {
	if h.KeptOfMachines != nil {
		return h.KeptOfMachines
	}
	return h.Kept
}

// forgetMachines lets go of what this run held of the account's other machines: the
// account that reached them is no longer the one signed in.
func (h *Host) forgetMachines() {
	for _, kv := range []keptKV{h.RunKept, h.KeptOfMachines} {
		if f, ok := kv.(interface{ Forget() }); ok {
			f.Forget()
		}
	}
}

// pickToSend is the paperclip of a machine that is not this device: the device's own
// reader of its picks where it has one, else its file dialog with the picks read here.
func (h *Host) pickToSend() func(context.Context) ([]PickedFile, error) {
	if h.PickToSend != nil {
		return h.PickToSend
	}
	if h.PickFiles != nil {
		return pickedFromDisk(h.PickFiles)
	}
	return nil
}

// pickedFromDisk reads what this device's file dialog picked, for a machine whose disk is
// not this device's: the bytes are saved there, as a phone's picks are. A file the machine
// would not save anyway (maxAttachmentBytes) is refused in the file's words before it is read.
func pickedFromDisk(pick func() ([]string, error)) func(context.Context) ([]PickedFile, error) {
	return func(ctx context.Context) ([]PickedFile, error) {
		paths, err := pick()
		if err != nil {
			return nil, err
		}
		out := make([]PickedFile, 0, len(paths))
		for _, path := range paths {
			if err := ctx.Err(); err != nil {
				return nil, err
			}
			info, err := os.Stat(path)
			if err != nil {
				return nil, err
			}
			name := filepath.Base(path)
			if info.IsDir() {
				return nil, fmt.Errorf("%s is a folder; only files are attached", name)
			}
			if info.Size() > maxAttachmentBytes {
				return nil, fmt.Errorf("%s is %s; attachments stop at %s", name, megabytes(int(info.Size())), megabytes(maxAttachmentBytes))
			}
			data, err := os.ReadFile(path)
			if err != nil {
				return nil, err
			}
			out = append(out, PickedFile{Name: name, Data: data})
		}
		return out, nil
	}
}

// hostOf is the host a store was wired by; a store made by hand (a test's) has
// none, and gives a machine entered from it nothing, as before there was one.
func (s *Store) hostOf() *Host {
	if s.host != nil {
		return s.host
	}
	return &Host{}
}
