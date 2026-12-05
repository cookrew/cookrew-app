package app

import (
	"context"
	"errors"
	"strings"
	"sync"
	"testing"
)

// The native shell's installer behind the ⋯ menu's update rows (update_install.go):
// a signed bundle downloads the found release, offers the restart, asks first,
// installs and quits; the daemon's update:restart (Electron's) is never used.

type fakeInstaller struct {
	mu        sync.Mutex
	supported bool
	release   chan struct{} // Fetch returns once this is closed
	fetchErr  error
	fetched   []string
	installed int
}

func (f *fakeInstaller) Supported(context.Context) bool { return f.supported }
func (f *fakeInstaller) Fetch(ctx context.Context, v string) (string, error) {
	f.mu.Lock()
	f.fetched = append(f.fetched, v)
	f.mu.Unlock()
	select {
	case <-f.release:
	case <-ctx.Done():
		return "", ctx.Err()
	}
	if f.fetchErr != nil {
		return "", f.fetchErr
	}
	return v, nil
}
func (f *fakeInstaller) Install() error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.installed++
	return nil
}
func (f *fakeInstaller) fetches() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.fetched)
}

func TestUpdateInstalledByTheShell(t *testing.T) {
	s, src, tt, wait := shellTester(t)
	in := &fakeInstaller{supported: true, release: make(chan struct{})}
	quit := 0
	s.Updater, s.Quit = in, func() { quit++ }
	wait(func() bool { return s.shell.update != nil && s.shell.upd.auto && s.shell.upd.fetching == "1.2.3" })
	s.shell.doors, s.shell.session = nil, nil
	must(t, tt.Click("More, Cookrew 1.2.3 is available"))
	for _, want := range []string{"DOWNLOADING COOKREW 1.2.3…", "A restart is offered here when it is done.", "AUTOMATIC UPDATES ON", updateAutoNote} {
		if !tt.HasText(want) {
			t.Fatalf("while downloading, no %q: %q", want, tt.Texts())
		}
	}
	close(in.release)
	wait(func() bool { return s.shell.upd.held == "1.2.3" })
	if !tt.HasText("RESTART TO UPDATE TO 1.2.3") {
		t.Fatalf("ready: %q", tt.Texts())
	}
	// A status the daemon publishes again does not download it twice.
	s.takeUpdate()
	if in.fetches() != 1 {
		t.Fatalf("fetched %d times", in.fetches())
	}
	// The restart asks what it does to agents first; Later leaves it ready.
	must(t, tt.Click("Restart to update to 1.2.3"))
	tt.Frame()
	if !tt.HasText("Restart Cookrew?") || !tt.HasText(agentsStay) {
		t.Fatalf("no question: %q", tt.Texts())
	}
	must(t, tt.Click("Later"))
	tt.Frame()
	if tt.HasText("Restart Cookrew?") || in.installed != 0 {
		t.Fatalf("Later installed or stayed: %q", tt.Texts())
	}
	must(t, tt.Click("More, Cookrew 1.2.3 is available"))
	must(t, tt.Click("Restart to update to 1.2.3"))
	tt.Frame()
	must(t, tt.Click("Restart Cookrew"))
	tt.Frame()
	if in.installed != 1 || quit != 1 {
		t.Fatalf("installed %d, quit %d", in.installed, quit)
	}
	if strings.Contains(strings.Join(src.seen(), "|"), "update:restart") {
		t.Fatal("the daemon's Electron restart was asked")
	}
}

func TestUpdateChannelSwitchAndReinstall(t *testing.T) {
	s, src, tt, wait := shellTester(t)
	wait(func() bool { return s.shell.update != nil })
	s.shell.doors, s.shell.session = nil, nil
	s.shell.update = parseUpdateStatus([]byte(`{"on":false,"updateChannel":"preview","previewBuild":true}`))
	tt.Frame()
	must(t, tt.Click("More, Preview"))
	if !tt.HasText("UPDATE CHANNEL: PREVIEW") {
		t.Fatalf("preview channel: %q", tt.Texts())
	}
	must(t, tt.Click("Update channel: Preview"))
	wait(func() bool { return strings.Contains(strings.Join(src.seen(), "|"), "update:set-channel stable") })

	s.shell.update = parseUpdateStatus([]byte(`{"on":false,"updateChannel":"stable","previewBuild":true,"reinstall":{"version":"1.2.3","url":"https://github.com/cookrew/cookrew-app/releases/tag/v1.2.3"}}`))
	tt.Frame()
	must(t, tt.Click("More, Preview"))
	must(t, tt.Click("Reinstall stable 1.2.3"))
	wait(func() bool {
		return strings.Contains(strings.Join(src.seen(), "|"), "open https://github.com/cookrew/cookrew-app/releases/tag/v1.2.3")
	})
}

func TestStagedPreviewCannotRestartAfterChangingChannels(t *testing.T) {
	in := &fakeInstaller{}
	s := &Store{Updater: in}
	s.shell.upd.held = "1.3.0-preview.2"
	s.shell.update = parseUpdateStatus([]byte(`{"on":true,"updateChannel":"stable"}`))
	s.restartToUpdate()
	if in.installed != 0 {
		t.Fatal("the update belongs to the previous channel")
	}
}

// A download that fails falls back to the release page, and is not tried again for that release.
func TestUpdateDownloadFailsToThePage(t *testing.T) {
	s, src, tt, wait := shellTester(t)
	in := &fakeInstaller{supported: true, release: make(chan struct{}), fetchErr: errors.New("sha512 mismatch")}
	close(in.release)
	s.Updater, s.Quit = in, func() { t.Fatal("quit") }
	wait(func() bool { return s.shell.upd.failed == "1.2.3" })
	s.shell.doors, s.shell.session = nil, nil
	s.takeUpdate()
	if in.fetches() != 1 {
		t.Fatalf("fetched %d times", in.fetches())
	}
	must(t, tt.Click("More, Cookrew 1.2.3 is available"))
	if !tt.HasText("DOWNLOAD COOKREW 1.2.3") || !tt.HasText("AUTOMATIC UPDATES ON") {
		t.Fatalf("after a failed download: %q", tt.Texts())
	}
	must(t, tt.Click("Download Cookrew 1.2.3"))
	wait(func() bool {
		return strings.Contains(strings.Join(src.seen(), "|"), "open https://github.com/cookrew/cookrew-app/releases/tag/v1.2.3")
	})
}

// An ad hoc build (or one it cannot replace) is the page, exactly as without an installer.
func TestUpdateUnsupportedIsThePage(t *testing.T) {
	s, _, tt, wait := shellTester(t)
	in := &fakeInstaller{supported: false, release: make(chan struct{})}
	s.Updater = in
	wait(func() bool { return s.shell.update != nil && s.shell.upd.asked })
	wait(func() bool { return s.updateStatus() != nil && !s.updateStatus().Auto })
	s.shell.doors, s.shell.session = nil, nil
	must(t, tt.Click("More, Cookrew 1.2.3 is available"))
	if !tt.HasText("DOWNLOAD COOKREW 1.2.3") || !tt.HasText("CHECK FOR UPDATES ON") || in.fetches() != 0 {
		t.Fatalf("unsupported: %q, fetched %d", tt.Texts(), in.fetches())
	}
}
