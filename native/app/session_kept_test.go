package app

import (
	"strings"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/console"
	"github.com/cookrew/cookrew-app/native/core/source"
)

// WHAT A DEVICE HOLDS OF ANOTHER MACHINE TO UNLOCK IT (unlock_kept.go). The phone and the
// console kept a machine's connect code under its id, so the unlock sheet asked for it once.
// A machine entered on the desktop was stood with no id and nothing to keep it in: every
// visit asked again. It is kept there now too, for the run and in memory only.

const sessionCode = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ" // a connect code's shape: 43 of the url alphabet

func deskHost() (*Host, *console.MemKV, *RunMemory) {
	disk, held := &console.MemKV{}, NewRunMemory()
	return &Host{Kept: disk, RunKept: held, KeptOfMachines: held}, disk, held
}

func TestSessionDesktopKeepsAMachinesCodeForTheRun(t *testing.T) {
	host, disk, _ := deskHost()
	window := host.Stand(Door{Kind: DoorOwn})
	visit := func() *Store {
		return window.hostOf().Stand(Door{Kind: DoorMachine, MachineID: "M1", Name: "Studio", Inside: window})
	}
	first := visit()
	if first.heldCode() != "" || first.useReachOf() != "unpaired" {
		t.Fatalf("a machine never visited holds %q", first.heldCode())
	}
	first.keepCode(sessionCode)
	// The next visit is another store: it holds the code the first was told.
	second := visit()
	if second.heldCode() != sessionCode || second.useReachOf() != "ready" {
		t.Fatalf("the next visit holds %q: the code was asked for again", second.heldCode())
	}
	// Another machine holds nothing of this one's.
	if other := window.hostOf().Stand(Door{Kind: DoorMachine, MachineID: "M2", Inside: window}); other.heldCode() != "" {
		t.Fatalf("another machine holds %q", other.heldCode())
	}
	// Nothing of it was written to what lasts on the desktop.
	if keys := disk.Keys(); len(keys) != 0 {
		t.Fatalf("the desktop's lasting storage was written: %v", keys)
	}
	// The window's own machine is not one to unlock from afar: it keeps no code.
	window.keepCode(sessionCode)
	if got, _ := disk.Get(console.CodeKey("")); got != "" || len(disk.Keys()) != 0 {
		t.Fatalf("the window's own store kept a code: %v", disk.Keys())
	}
}

// useReachOf is useReach with no desk to ask: a machine away, as a guest's is.
func (s *Store) useReachOf() string {
	if s.heldCode() != "" {
		return "ready"
	}
	return "unpaired"
}

func TestSessionDesktopForgetsItsMachinesWithTheAccount(t *testing.T) {
	host, _, _ := deskHost()
	window := host.Stand(Door{Kind: DoorOwn})
	guest := host.Stand(Door{Kind: DoorMachine, MachineID: "M1", Inside: window})
	guest.keepCode(sessionCode)
	in := source.AccountStatus{}
	in.Username = "ada"
	window.applyAccountStatus(in) // the first read: nothing to forget
	if host.Stand(Door{Kind: DoorMachine, MachineID: "M1", Inside: window}).heldCode() != sessionCode {
		t.Fatal("reading who is signed in forgot the machine's code")
	}
	window.applyAccountStatus(in) // read again, the same account
	if host.Stand(Door{Kind: DoorMachine, MachineID: "M1", Inside: window}).heldCode() != sessionCode {
		t.Fatal("the same account read again forgot the machine's code")
	}
	window.applyAccountStatus(source.AccountStatus{}) // signed out
	if got := host.Stand(Door{Kind: DoorMachine, MachineID: "M1", Inside: window}).heldCode(); got != "" {
		t.Fatalf("signed out, the machine's code is still held: %q", got)
	}
}

// The phone and the console keep a machine's code where the relay keeps it, as before.
func TestSessionConsoleKeepsAMachinesCodeWhereItLasts(t *testing.T) {
	kept := &console.MemKV{}
	host := &Host{Kept: kept, RunKept: &console.MemKV{}}
	st := host.Stand(Door{Kind: DoorMachine, MachineID: "M1"})
	st.keepCode(sessionCode)
	if got, _ := kept.Get(console.CodeKey("M1")); got != sessionCode {
		t.Fatalf("the console's lasting storage holds %q under %s (keys %s)", got, console.CodeKey("M1"), strings.Join(kept.Keys(), " "))
	}
}
