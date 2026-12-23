package app

import (
	"strings"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

const missingNote = "Magpie is not installed on this computer. Press INSTALL in Routing; this connects by itself within a minute after."

func missingPeers(m AccountMachine) *source.ModelDesktops {
	return &source.ModelDesktops{SignedIn: true, Sealed: true, Desktops: []source.ModelDesktop{{ID: m.ID, Name: m.Name, Online: true, OS: "linux", Arch: "x64", Note: missingNote}}}
}

// After the first run, Launch settings is where the account's computers are listed: it says why one is not connected.
func TestSheetDevicesSayWhyNotConnected(t *testing.T) {
	s, settle := p5Store(t)
	var other AccountMachine
	for _, m := range p5Machines() {
		if !m.Current && m.Online {
			other = m
		}
	}
	if other.ID == "" {
		t.Fatal("the fixture has no other computer online")
	}
	s.modelGuide.live = &source.MagpieLive{Values: &source.MagpieValues{Magpie: true, MagpieRemote: true}}
	s.modelGuide.peers = missingPeers(other)
	s.launch = &launchSheet{details: map[string]bool{}, status: p5LaunchStatus(), devices: sheetDevices{machines: p5Machines(), read: true}}
	settle()
	tt := ui.NewTester(s.View, 1180, 2000)
	tt.Frame()
	if !tt.HasText(missingNote) {
		t.Fatalf("the reason is not shown: %q", tt.Texts())
	}
	s.modelGuide.live.Values.MagpieRemote = false
	tt.Frame()
	if tt.HasText(missingNote) {
		t.Fatal("the reason stays with Magpie remote off")
	}
}

// The guide gives every other computer Magpie's line, and offers Magpie here while it is absent.
func TestDevicesGuideAsksForMagpie(t *testing.T) {
	s, settle := p5Store(t)
	s.src = p5GuideSource{s.src.(p2DeskSource)}
	s.stop = StopWorkspaces
	s.first = &firstRun{stage: "preflight", rows: p5PreflightRows(t)}
	st := p5FreshRoute(t)
	st.Status, st.Setup.InstallLine = "absent", magpieInstallLine
	s.routing = &routing{state: st, read: true, available: true}
	s.modelGuide.live = &source.MagpieLive{Values: &source.MagpieValues{Magpie: true, MagpieRemote: true}}
	s.modelGuide.peers = missingPeers(AccountMachine{ID: "desk-2", Name: "Second"})
	settle()
	tt := ui.NewTester(s.View, 1180, 3000)
	tt.Frame()
	if !tt.HasText(magpieInstallLine) {
		t.Fatalf("no Magpie line for the other computer: %q", tt.Texts())
	}
	if _, ok := tt.Find("Install Magpie to share"); !ok {
		t.Fatal("Magpie is absent here and the guide does not offer it")
	}
	st.Status = "online"
	tt.Frame()
	if _, ok := tt.Find("Install Magpie to share"); ok {
		t.Fatal("Magpie is here and the guide still offers it")
	}
}

// The code's dialog names the button the other computer really shows.
func TestPairComputerNamesTheRealButton(t *testing.T) {
	if !strings.Contains(p5PairWhere["computer"], cp("ACCOUNT_COPY.ASK_HAVE_CODE")) {
		t.Fatalf("%q does not name %q", p5PairWhere["computer"], cp("ACCOUNT_COPY.ASK_HAVE_CODE"))
	}
}
