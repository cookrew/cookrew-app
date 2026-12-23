package app

import (
	"context"
	"errors"
	"fmt"
	"log"
	"time"

	"github.com/egoist/mygo/ui"
)

// THE PHONE APP SAYS ITS VERSION AND UPDATES ITSELF (owner 2026-12-23). The desktop's updates come
// through its daemon (update_install.go); a phone has none, so the app asks GitHub itself, downloads
// the release's APK on a network that is not metered, and hands it to Android. The first time a
// person presses Update and allows Cookrew to install; from then on Android puts each release in by
// itself once the app has not been in use for a while, most often as the phone lies idle (Android 14
// and later), and the press stays for sooner. An
// iPhone lets no app install itself: there the version is shown, and a newer one is told.

// PhoneRelease is the newest release as the phone takes it. URL is "" while it has no build for this phone.
type PhoneRelease struct {
	Version, URL, SHA512 string
	Size                 int64
}

// PhoneInstall is what the phone lets the app do.
type PhoneInstall struct {
	Installs bool // it can install its own update at all (Android)
	Allowed  bool // the person has let Cookrew install apps
	Alone    bool // Android installs it by itself while the app is not in use
}

// PhoneUpdater is the phone's side (console_mobile.go hands it in).
type PhoneUpdater interface {
	Version() string
	Can(ctx context.Context) PhoneInstall
	// Latest is the newest release, and whether it is newer than this app.
	Latest(ctx context.Context) (r PhoneRelease, newer bool, err error)
	// Held is r's file, downloaded before; "" when there is none.
	Held(r PhoneRelease) string
	Fetch(ctx context.Context, r PhoneRelease, progress func(int64)) (string, error)
	// Allow opens Android's own page for letting Cookrew install, and answers what was chosen.
	Allow(ctx context.Context) (bool, error)
	// Install puts path in: now, which ends the app, or alone, when the app is next not in use.
	// Now, it returns only when nothing was installed.
	Install(ctx context.Context, r PhoneRelease, path string, alone bool) error
	// InstallQuietly puts path in now, asking nothing: the app ends, and its service starts the new
	// one. It returns only when nothing was installed.
	InstallQuietly(ctx context.Context, r PhoneRelease, path string) error
	// Cancel takes back what was handed over to install alone.
	Cancel(ctx context.Context) error
	Metered() bool
}

const (
	phoneUpdateKept      = "cr_phone_update"
	phoneUpdateEvery     = 6 * time.Hour
	phoneUpdateMenuEvery = 10 * time.Minute
	phoneUpdateTick      = 30 * time.Minute
	// phoneUpdateLive is how old the last look may be for an app that lives out of sight, and
	// phoneUpdateAway how long it must be out of sight before it puts a release in.
	phoneUpdateLive = time.Hour
	phoneUpdateAway = time.Minute
)

// phoneUpdate is what the app knows of its update, on the UI thread.
type phoneUpdate struct {
	can        PhoneInstall
	metered    bool // the network costs by the byte, at the last look
	checking   bool
	tried      time.Time // the last look, whatever came of it
	checked    time.Time // the last look GitHub answered
	line       string    // what went wrong last, for the row's note
	found      *PhoneRelease
	fetching   bool
	percent    int
	held       string // found's file
	scheduled  string // the version Android was handed to install alone
	installing int    // the press being installed; 0 for none
	quiet      string // the version the app tried to put in by itself, out of sight
	presses    int
}

// followPhoneUpdate looks at start and as time passes; a phone coming back to the app looks too (PhoneUpdateWake).
func (a *ConsoleApp) followPhoneUpdate(ctx context.Context) {
	if a.PhoneUpdater == nil {
		return
	}
	for {
		a.PhoneUpdateWake()
		select {
		case <-ctx.Done():
			return
		case <-time.After(phoneUpdateTick):
		}
	}
}

// PhoneUpdateWake is the app coming to the front: it looks when the last look is old, and goes on with a download cut short.
func (a *ConsoleApp) PhoneUpdateWake() {
	if a.PhoneUpdater == nil || a.update == nil {
		return
	}
	go func() {
		metered := a.PhoneUpdater.Metered()
		a.update(func() {
			a.upd.metered = metered
			age := phoneUpdateEvery
			if a.live.on {
				age = phoneUpdateLive
			}
			a.phoneUpdateLook(age)
			a.phoneUpdateTake(false)
		})
	}()
}

func (a *ConsoleApp) phoneUpdateAuto() bool {
	v, ok := a.C.Kept.Get(phoneUpdateKept)
	return !ok || v != "off"
}

// phoneUpdateLook asks for the newest release, unless the last look is younger than age. On the UI thread.
func (a *ConsoleApp) phoneUpdateLook(age time.Duration) {
	u := &a.upd
	if a.PhoneUpdater == nil || a.ctx == nil || u.checking || u.fetching || u.installing != 0 || liveWall().Sub(u.tried) < age {
		return
	}
	u.checking, u.tried = true, liveWall()
	in := a.PhoneUpdater
	go func() {
		ctx, cancel := context.WithTimeout(a.ctx, 30*time.Second)
		defer cancel()
		can, metered := in.Can(ctx), in.Metered()
		r, newer, err := in.Latest(ctx)
		held := ""
		if err == nil && newer {
			held = in.Held(r)
		}
		a.update(func() {
			u := &a.upd
			u.checking, u.can, u.metered = false, can, metered
			if err != nil {
				log.Printf("[cookrew] could not look for an update: %v", err)
				u.line = "Could not reach GitHub. Press to try again."
				return
			}
			u.checked, u.line = time.Now(), ""
			u.found, u.held = nil, ""
			if newer {
				u.found, u.held = &r, held
			}
			a.phoneUpdateTake(false)
		})
	}()
}

// phoneUpdateTake downloads what was found, by itself only with automatic updates on and off a
// metered network; what is held already goes on to Android.
func (a *ConsoleApp) phoneUpdateTake(pressed bool) {
	u := &a.upd
	if a.PhoneUpdater == nil || a.ctx == nil || u.found == nil || !u.can.Installs || u.fetching {
		return
	}
	if u.held != "" {
		a.phoneUpdateSchedule()
		return
	}
	in, r := a.PhoneUpdater, *u.found
	if r.URL == "" || (!pressed && (!a.phoneUpdateAuto() || u.metered)) {
		return
	}
	u.fetching, u.percent, u.line = true, 0, ""
	go func() {
		ctx, cancel := context.WithTimeout(a.ctx, 45*time.Minute)
		defer cancel()
		last := 0
		path, err := in.Fetch(ctx, r, func(n int64) {
			if at := int(n * 100 / max(1, r.Size)); at != last {
				last = at
				a.update(func() { a.upd.percent = at })
			}
		})
		a.update(func() {
			u := &a.upd
			u.fetching = false
			if err != nil {
				log.Printf("[cookrew] could not download the update: %v", err)
				u.line = "The download stopped. Press to go on."
				return
			}
			u.held = path
			a.phoneUpdateSchedule()
		})
	}()
}

// phoneUpdateSchedule hands the held release to Android to install while the app is not in use, once a version.
func (a *ConsoleApp) phoneUpdateSchedule() {
	u := &a.upd
	if u.found == nil || u.held == "" || !u.can.Alone || !a.phoneUpdateAuto() || u.scheduled == u.found.Version || u.installing != 0 {
		return
	}
	if a.live.on {
		// An app that is always running is never "not in use" to Android: it puts the release in itself.
		a.phoneUpdateQuietly()
		return
	}
	in, r, path := a.PhoneUpdater, *u.found, u.held
	u.scheduled = r.Version
	go func() {
		if err := in.Install(a.ctx, r, path, true); err != nil {
			log.Printf("[cookrew] Android will not install the update alone: %v", err)
			a.update(func() { a.upd.can.Alone = false })
		}
	}()
}

// phoneUpdateQuietly puts the held release in while the app lives out of sight and nobody looks at
// it, once a version. The service starts the new one, and its lines tell what came meanwhile.
func (a *ConsoleApp) phoneUpdateQuietly() {
	u := &a.upd
	if a.PhoneUpdater == nil || !a.live.on || !a.live.away || liveWall().Sub(a.live.awayAt) < phoneUpdateAway ||
		u.found == nil || u.held == "" || !u.can.Alone || !a.phoneUpdateAuto() || u.installing != 0 || u.quiet == u.found.Version {
		return
	}
	in, r, path := a.PhoneUpdater, *u.found, u.held
	u.quiet = r.Version
	go func() {
		if err := in.InstallQuietly(a.ctx, r, path); err != nil {
			log.Printf("[cookrew] the update did not go in by itself: %v", err)
		}
	}()
}

// phoneUpdatePress is the update's row: download it, or install what is held (asking Android's leave the first time).
func (a *ConsoleApp) phoneUpdatePress() {
	u := &a.upd
	if u.found == nil {
		return
	}
	if u.held == "" {
		a.phoneUpdateTake(true)
		return
	}
	u.presses++
	press := u.presses
	u.installing, u.line = press, ""
	in, r, path := a.PhoneUpdater, *u.found, u.held
	go func() {
		ok, err := in.Allow(a.ctx)
		if err == nil && !ok {
			err = errPhoneNotAllowed
		}
		if err == nil {
			err = in.Install(a.ctx, r, path, false)
		}
		can := in.Can(a.ctx)
		a.update(func() {
			u := &a.upd
			if u.installing != press {
				return
			}
			// Still here: it was not installed. What Android was to do alone went with the press.
			u.installing, u.scheduled, u.can = 0, "", can
			switch {
			case errors.Is(err, errPhoneNotAllowed):
				u.line = "Android has to let Cookrew install its updates. Press to choose it."
			case err != nil:
				log.Printf("[cookrew] could not install the update: %v", err)
				u.line = "It was not installed. Press to try again."
			}
		})
	}()
}

var errPhoneNotAllowed = errors.New("the phone does not let Cookrew install")

func (a *ConsoleApp) phoneUpdateToggle() {
	next := "off"
	if !a.phoneUpdateAuto() {
		next = "on"
	}
	_ = a.C.Kept.Set(phoneUpdateKept, next)
	if next == "off" && a.upd.scheduled != "" {
		a.upd.scheduled = ""
		in := a.PhoneUpdater
		go func() {
			if err := in.Cancel(a.ctx); err != nil {
				log.Printf("[cookrew] could not take the update back from Android: %v", err)
			}
		}()
	}
	a.phoneUpdateTake(false)
}

// phoneUpdateOut says a newer app is out and can be had.
func (a *ConsoleApp) phoneUpdateOut() bool {
	return a.upd.found != nil && (a.upd.found.URL != "" || !a.upd.can.Installs)
}

// phoneVersionRow is the version, always there, and what is known of a newer one.
func phoneVersionRow(version string, u phoneUpdate) moreRow {
	row := moreRow{label: "Version " + shownOr(version, "unknown"), enabled: !u.checking, tall: true}
	switch {
	case u.checking:
		row.note = "Looking for a newer version…"
	case u.found != nil && !u.can.Installs:
		row.note = "Version " + u.found.Version + " is out. An iPhone gets it from your Mac."
	case u.found != nil && u.found.URL == "":
		row.note = "Version " + u.found.Version + " is out; its Android build is on its way."
	case u.found == nil && u.line != "":
		row.note = u.line
	case u.found != nil:
		row.note = "Version " + u.found.Version + " is out."
	case !u.checked.IsZero():
		row.note = "Up to date, checked " + u.checked.Local().Format("Jan 2, 3:04 PM") + "."
	default:
		row.note = "Press to look for a newer version."
	}
	return row
}

// phoneUpdateRow is the found release's row; ok is false when there is nothing to press for.
func phoneUpdateRow(u phoneUpdate, auto bool) (row moreRow, ok bool) {
	if u.found == nil || u.found.URL == "" || !u.can.Installs {
		return moreRow{}, false
	}
	r := u.found
	row = moreRow{on: true, enabled: true, tall: true}
	switch {
	case u.installing != 0:
		row.label, row.note = "Updating to "+r.Version+"…", "Cookrew closes when it is done; open it again."
	case u.fetching:
		row.label, row.note, row.enabled = fmt.Sprintf("Downloading %s… %d%%", r.Version, u.percent), "It goes on when you come back to the app.", false
	case u.held == "":
		row.label = fmt.Sprintf("Download %s · %d MB", r.Version, (r.Size+500_000)/1_000_000)
		row.note = "Automatic downloads wait for Wi-Fi. Press to download it now."
		if !auto {
			row.note = "Press to download it."
		}
	default:
		row.label, row.note = "Update to "+r.Version, "Cookrew closes to update; open it again."
		switch {
		case !u.can.Allowed:
			row.note = "The first time, Android asks you to let Cookrew install its updates."
		case u.can.Alone && auto:
			row.note = "It goes in by itself while you are not using Cookrew. Press to update now."
		}
	}
	if u.line != "" && u.installing == 0 && !u.fetching {
		row.note = u.line
	}
	return row, true
}

// phoneUpdateMenu draws the rows in the avatar's menu: the version, a newer one, the switch.
func (a *ConsoleApp) phoneUpdateMenu(c *ui.Context, k Ink, s *Store) {
	auto := a.phoneUpdateAuto()
	s.moreTall(c, k, "mobile", phoneVersionRow(a.PhoneUpdater.Version(), a.upd), func() { a.phoneUpdateLook(0) })
	if row, ok := phoneUpdateRow(a.upd, auto); ok {
		s.moreTall(c, k, "arrow-down", row, a.phoneUpdatePress)
	}
	if !a.upd.can.Installs {
		return
	}
	row := moreRow{label: "Automatic updates off", note: "Looks for a new version, and downloads when you press.", enabled: true, tall: true}
	if auto {
		row.label, row.on = "Automatic updates on", true
		row.note = "Downloads on Wi-Fi, and goes in while you are not using Cookrew."
	}
	s.moreTall(c, k, "arrow-up", row, a.phoneUpdateToggle)
}
