package app

import (
	"context"
	"log"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// THE NATIVE SHELL INSTALLS UPDATES (update-check.ts · UpdateInstaller, which
// electron-updater was in the Electron shell). The daemon still asks GitHub
// and publishes update:status, with auto false (it has no installer); with an
// installer here (core/update, on a signed bundle), the status the ⋯ menu
// reads is the installer's: auto, the found release downloaded in the
// background, and a restart offered once it is ready. Nothing restarts on its
// own, and a failed download falls back to the release page, as before.

// AppUpdater is the shell's installer (core/update.Installer).
type AppUpdater interface {
	// Supported says this build can install releases (a signed bundle it can replace).
	Supported(ctx context.Context) bool
	// Fetch downloads, checks and stages version, answering the version staged.
	Fetch(ctx context.Context, version string) (string, error)
	// Install swaps the staged release in; the app quits after (Store.Quit).
	Install() error
}

// shellUpdate is the installer's side of the status.
type shellUpdate struct {
	asked    bool   // Supported has been asked
	auto     bool   // and answered yes
	fetching string // the version on its way
	held     string // the version staged
	failed   string // the last refusal, for the log and the row's fallback
	confirm  bool   // the restart's question is up
}

// updateStatus is what the ⋯ menu draws: the daemon's status, with the
// shell's installer folded in (update-check.ts · status).
func (s *Store) updateStatus() *UpdateStatus {
	st := s.shell.update
	u := &s.shell.upd
	if st == nil || s.Updater == nil || !u.auto {
		return st
	}
	v := *st
	v.Auto = true
	v.Install = "page"
	if r := v.Available; v.On && r != nil {
		switch r.Version {
		case u.held:
			v.Install = "ready"
		case u.fetching:
			v.Install = "downloading"
		}
	}
	return &v
}

// learnUpdates asks the installer once, off the launch path, whether this build installs itself.
func (s *Store) learnUpdates() {
	u := &s.shell.upd
	if s.Updater == nil || u.asked || s.ctx == nil {
		return
	}
	u.asked = true
	in := s.Updater
	go func() {
		ctx, cancel := context.WithTimeout(s.ctx, 30*time.Second)
		defer cancel()
		can := in.Supported(ctx)
		s.update(func() {
			s.shell.upd.auto = can
			s.takeUpdate()
		})
	}()
}

// takeUpdate downloads what the check found, unless it is held or on its way (update-check.ts · take).
func (s *Store) takeUpdate() {
	u := &s.shell.upd
	st := s.shell.update
	if s.Updater == nil || !u.auto || st == nil || !st.On || st.Available == nil || s.ctx == nil {
		return
	}
	version := st.Available.Version
	if u.held == version || u.fetching != "" || u.failed == version {
		return
	}
	u.fetching = version
	in := s.Updater
	go func() {
		ctx, cancel := context.WithTimeout(s.ctx, 45*time.Minute)
		defer cancel()
		got, err := in.Fetch(ctx, version)
		s.update(func() {
			u := &s.shell.upd
			u.fetching = ""
			if err != nil || got != version {
				log.Printf("[cookrew] could not download the update: %v", err)
				// The page, until a newer release is found.
				u.failed = version
			} else {
				u.held = got
			}
			// The daemon may have found a release on another channel while this downloaded.
			s.takeUpdate()
		})
	}()
}

func (s *Store) hasCurrentUpdate() bool {
	st := s.shell.update
	return st != nil && st.On && st.Available != nil && st.Available.Version == s.shell.upd.held
}

// askRestartToUpdate puts the restart's question up (index.ts · update:restart's dialog).
func (s *Store) askRestartToUpdate() {
	if s.hasCurrentUpdate() {
		s.shell.upd.confirm = true
	}
}

// restartToUpdate installs what is held and quits; the installer opens the app again.
func (s *Store) restartToUpdate() {
	u := &s.shell.upd
	u.confirm = false
	if s.Updater == nil || !s.hasCurrentUpdate() {
		return
	}
	if err := s.Updater.Install(); err != nil {
		log.Printf("[cookrew] could not install the update: %v", err)
		u.failed, u.held = u.held, ""
		return
	}
	if s.Quit != nil {
		s.Quit()
	}
}

// updateRestartAsk is the restart's question: what it does to agents (remote-access.ts · restartConfirm).
func (s *Store) updateRestartAsk(c *ui.Context, k Ink, w, h float32) {
	u := &s.shell.upd
	no := func() { u.confirm = false }
	if !s.hasCurrentUpdate() || c.Shortcut(0, ui.KeyEscape) {
		no()
		return
	}
	var build source.RemoteBuild
	if s.remote != nil && s.remote.access != nil {
		build = s.remote.access.State.Build
	}
	ask := restartConfirm(build, "here")
	sw := min(float32(380), w-40)
	ui.Box(c).Absolute().Left(0).Top(0).Size(w, h).ZIndex(107).Background(ui.RGB(0, 0, 0).Alpha(.55)).OnClick(no).Children(func() {
		ui.Column(c).Width(sw).Padding(20, 22).Gap(10).Background(k.Card).Radius(12).Shadow(0, 14, 36, 0, k.Shadow).
			Attach(ui.AnchorCenter, ui.AnchorCenter).OnClick(func() {}).Label(ask.Title).Children(func() {
			ui.Text(c, ask.Title).Font(Serif).FontSize(18).FontWeight(600).TextColor(k.Ink)
			ui.Text(c, ask.Sentence).Font(Sans).FontSize(12.5).LineHeight(1.45).TextColor(k.InkSoft).Wrap().Width(sw - 44)
			ui.Row(c).Gap(8).Justify(ui.End).Width(sw - 44).Children(func() {
				frButton(c, k, "Later", false, false, no)
				frButton(c, k, ask.Yes, true, false, s.restartToUpdate)
			})
		})
	})
}
