package app

import (
	"strings"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/console"
	"github.com/egoist/mygo/ui"
)

// The console's machine words for a dead sandbox are the Room panel's, not "Open Cookrew on it".
func TestConsoleStandingOfADeadSandbox(t *testing.T) {
	seen := float64(time.Now().Add(-30 * time.Minute).UnixMilli())
	row := console.AccountMachine{ID: "sbx", Name: "Sandbox 1", LastSeenAt: &seen, Sandbox: &console.SandboxMark{By: "anvztor"}}
	standing, say := console.StandingOf(row, true, false, nil)
	if standing != "offline" || !strings.HasPrefix(say, "Not responding since ") {
		t.Fatalf("%s: %q", standing, say)
	}
	if _, say := console.StandingOf(console.AccountMachine{ID: "mac", Name: "Far Mac"}, true, false, nil); say != "Open Cookrew on Far Mac." {
		t.Fatalf("an offline computer says %q", say)
	}
}

// The landing page's card (an account whose only machine is a dead sandbox): its name,
// not responding, since when, and its order's Remove one press away (owner 12-20, L455).
func TestConsoleLandingDeadSandboxRow(t *testing.T) {
	seen := float64(time.Now().Add(-30 * time.Minute).UnixMilli())
	s := &Store{Clouds: stubClouds{}, Machines: []Machine{{ID: "sbx", Name: "Sandbox 1", sandboxDevice: true, lastSeen: seen}}}
	p, _ := s.sandboxes()
	p.watching = true // the orders are laid in by hand
	id := "sbx"
	p.orders = []sandboxOrder{{ID: "o-1", Name: "Sandbox 1", State: "ready", DeviceID: &id}}
	tt := ui.NewTester(func(c *ui.Context) {
		RegisterFonts()
		ui.Column(c).Width(520).Children(func() { s.deadSandboxRows(c, InkOf("", false)) })
	}, 600, 300)
	tt.Frame()
	if !tt.HasText("Sandbox 1") || !tt.HasText("NOT RESPONDING") {
		t.Fatalf("%q", tt.Texts())
	}
	said := false
	for _, x := range tt.Texts() {
		said = said || strings.HasPrefix(x, "Not responding since ")
	}
	if !said {
		t.Fatalf("no since-when: %q", tt.Texts())
	}
	if _, ok := tt.Access("Remove"); !ok {
		t.Fatalf("no Remove: %q", tt.Texts())
	}
}
