package app

import (
	"context"
	"errors"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/console"
)

// fakePhoneUpdater is a phone with a release out: it records what the app asked of it.
type fakePhoneUpdater struct {
	mu      sync.Mutex
	can     PhoneInstall
	metered bool
	latest  PhoneRelease
	newer   bool
	err     error
	did     []string
}

func (f *fakePhoneUpdater) note(s string) {
	f.mu.Lock()
	f.did = append(f.did, s)
	f.mu.Unlock()
}

func (f *fakePhoneUpdater) said() string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return strings.Join(f.did, " ")
}

func (f *fakePhoneUpdater) Version() string                  { return "1.2.2" }
func (f *fakePhoneUpdater) Can(context.Context) PhoneInstall { return f.can }
func (f *fakePhoneUpdater) Latest(context.Context) (PhoneRelease, bool, error) {
	return f.latest, f.newer, f.err
}
func (f *fakePhoneUpdater) Held(PhoneRelease) string { return "" }
func (f *fakePhoneUpdater) Fetch(_ context.Context, r PhoneRelease, progress func(int64)) (string, error) {
	f.note("fetch")
	progress(r.Size)
	return "/held.apk", nil
}
func (f *fakePhoneUpdater) Allow(context.Context) (bool, error) {
	f.note("allow")
	return f.can.Allowed, nil
}
func (f *fakePhoneUpdater) Install(_ context.Context, _ PhoneRelease, _ string, alone bool) error {
	if alone {
		f.note("alone")
		return nil
	}
	f.note("now")
	return errors.New("Canceled")
}
func (f *fakePhoneUpdater) InstallQuietly(context.Context, PhoneRelease, string) error {
	f.note("quietly")
	return errors.New("Status4")
}
func (f *fakePhoneUpdater) Cancel(context.Context) error {
	f.note("cancel")
	return nil
}
func (f *fakePhoneUpdater) Metered() bool { return f.metered }

func phoneUpdateRig(t *testing.T, f *fakePhoneUpdater) (a *ConsoleApp, on func(func()), wait func(what string, ok func() bool)) {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	var mu sync.Mutex
	on = func(fn func()) {
		mu.Lock()
		defer mu.Unlock()
		fn()
	}
	f.latest = PhoneRelease{Version: "1.2.3", URL: "https://x/a.apk", SHA512: "s", Size: 111_000_000}
	a = &ConsoleApp{C: &console.Console{Kept: &console.MemKV{}}, PhoneUpdater: f, ctx: ctx, update: on}
	wait = func(what string, ok func() bool) {
		t.Helper()
		for end := time.Now().Add(3 * time.Second); ; time.Sleep(2 * time.Millisecond) {
			good := false
			on(func() { good = ok() })
			if good {
				return
			}
			if time.Now().After(end) {
				t.Fatalf("never: %s (asked %q, %+v)", what, f.said(), a.upd)
			}
		}
	}
	return a, on, wait
}

// On Wi-Fi the release is downloaded and handed to Android to install alone, once.
func TestPhoneUpdateGoesInByItself(t *testing.T) {
	f := &fakePhoneUpdater{newer: true, can: PhoneInstall{Installs: true, Allowed: true, Alone: true}}
	a, on, wait := phoneUpdateRig(t, f)
	a.PhoneUpdateWake()
	wait("handed to Android", func() bool { return f.said() == "fetch alone" })
	a.PhoneUpdateWake()
	time.Sleep(30 * time.Millisecond)
	if f.said() != "fetch alone" {
		t.Fatalf("again: %q", f.said())
	}
	// The switch off takes it back.
	on(a.phoneUpdateToggle)
	wait("taken back", func() bool { return f.said() == "fetch alone cancel" })
}

// Mobile data, or the switch off: nothing is downloaded until the row is pressed.
func TestPhoneUpdateWaitsForAPress(t *testing.T) {
	for _, metered := range []bool{true, false} {
		f := &fakePhoneUpdater{newer: true, metered: metered, can: PhoneInstall{Installs: true}}
		a, on, wait := phoneUpdateRig(t, f)
		if !metered {
			on(a.phoneUpdateToggle)
		}
		a.PhoneUpdateWake()
		wait("found", func() bool { return a.upd.found != nil && a.phoneUpdateOut() })
		if f.said() != "" {
			t.Fatalf("metered %v: %q", metered, f.said())
		}
		on(a.phoneUpdatePress)
		wait("held", func() bool { return a.upd.held != "" })
		// Not allowed to install yet: Android is asked, and the row says what is missing.
		on(a.phoneUpdatePress)
		wait("said", func() bool { return a.upd.installing == 0 && strings.Contains(a.upd.line, "Android has to let") })
		if f.said() != "fetch allow" {
			t.Fatalf("metered %v: %q", metered, f.said())
		}
	}
}

func TestPhoneUpdateRows(t *testing.T) {
	r := &PhoneRelease{Version: "1.2.3", URL: "u", Size: 110_776_639}
	droid := PhoneInstall{Installs: true, Allowed: true}
	for _, c := range []struct {
		u             phoneUpdate
		version, note string
		row           string
	}{
		{phoneUpdate{can: droid}, "Version 1.2.2", "Press to look", ""},
		{phoneUpdate{can: droid, checked: time.Now()}, "Version 1.2.2", "Up to date", ""},
		{phoneUpdate{can: droid, line: "Could not reach GitHub."}, "Version 1.2.2", "Could not reach", ""},
		{phoneUpdate{can: droid, found: r}, "Version 1.2.2", "1.2.3 is out", "Download 1.2.3 · 111 MB"},
		{phoneUpdate{can: droid, found: r, fetching: true, percent: 42}, "Version 1.2.2", "", "Downloading 1.2.3… 42%"},
		{phoneUpdate{can: droid, found: r, held: "x"}, "Version 1.2.2", "", "Update to 1.2.3"},
		{phoneUpdate{can: droid, found: &PhoneRelease{Version: "1.2.3"}}, "Version 1.2.2", "on its way", ""},
		{phoneUpdate{found: r}, "Version 1.2.2", "from your Mac", ""}, // an iPhone
	} {
		v := phoneVersionRow("1.2.2", c.u)
		if v.label != c.version || !strings.Contains(v.note, c.note) {
			t.Errorf("version row %q %q, want %q", v.label, v.note, c.note)
		}
		if row, ok := phoneUpdateRow(c.u, true); ok != (c.row != "") || row.label != c.row {
			t.Errorf("update row %q %v, want %q", row.label, ok, c.row)
		}
	}
}
