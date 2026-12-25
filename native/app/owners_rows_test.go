package app

import (
	"context"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// "Elsewhere" is what the source is, not what it can do. Launch settings were the machine's own
// window's alone and the app took a source without them for a device elsewhere; they are every
// door's of the owner's now (main/owner-routes.ts), and a phone, the console and a machine
// entered in another's window are still elsewhere: their ⋯ keeps its Connection row, and a link
// to the machine's own loopback is still not this device's to open.
func TestElsewhereIsWhatTheSourceIs(t *testing.T) {
	var away source.Source = &source.Remote{}
	if _, has := away.(source.LaunchSettings); !has {
		t.Fatal("a machine read from elsewhere has no launch settings: the owner opened them to every door")
	}
	for _, tc := range []struct {
		what string
		src  source.Source
		want bool
	}{
		{"a phone, the console, a machine entered in a window", away, true},
		{"the machine's own window", source.NewOwner(), false},
		{"no source yet", nil, false},
	} {
		if got := (&Store{src: tc.src}).isRemote(); got != tc.want {
			t.Errorf("%s: elsewhere %v, want %v", tc.what, got, tc.want)
		}
	}
}

// launchToo is a source with the machine's launch settings, as every door of the owner's has them now.
type launchToo struct{ source.Source }

func (launchToo) LaunchStatus(context.Context) (*source.LaunchStatus, error) { return nil, nil }
func (launchToo) SaveLaunch(context.Context, source.LaunchChoices) (*source.LaunchStatus, error) {
	return nil, nil
}

// What was the machine's own window's alone stands in the ⋯ of every door of the owner's, and
// not in a room read as its member: a member is not the machine's owner.
func TestOwnersLaunchSettingsRowIsNoMembers(t *testing.T) {
	rows := func(member bool) bool {
		t.Helper()
		s, tt := phoneCrew(t, StopAgents)
		s.src = launchToo{s.src}
		if member {
			s.member = &roomMember{owner: "ada"}
		}
		s.moreOpen = true
		tt.Frame()
		_, found := tt.Find("Launch settings")
		return found
	}
	if !rows(false) {
		t.Error("the owner's phone has no Launch settings row")
	}
	if rows(true) {
		t.Error("a room's member is offered the owner's Launch settings")
	}
}

// A row that opens on the owner's routes is offered where the machine answers them to this
// device: at its own window always; from elsewhere once one has answered. An older machine has
// none and a read-only viewer is refused them: the row was there and a press did nothing.
func TestOwnersRowsWaitForTheMachineToAnswerThem(t *testing.T) {
	window := &Store{src: source.NewOwner()}
	if !window.ownersRoutes() {
		t.Error("the machine's own window waits for its own routes")
	}
	phone := &Store{src: &source.Remote{}}
	if phone.ownersRoutes() {
		t.Error("a device is offered the owner's rows before the machine has answered one")
	}
	phone.shell.telemetry = &source.TelemetryStatus{}
	if !phone.ownersRoutes() {
		t.Error("the machine answered its usage switch and the owner's rows are still held back")
	}
	told := &Store{src: &source.Remote{}}
	told.shell.notifyKnown = true
	if !told.ownersRoutes() {
		t.Error("the machine answered its notifications and the owner's rows are still held back")
	}
	member := &Store{src: &source.Remote{RoomLoose: true}, member: &roomMember{owner: "ada"}}
	member.shell.telemetry = &source.TelemetryStatus{}
	if member.ownersRoutes() {
		t.Error("a room's member is offered the owner's rows")
	}
}
