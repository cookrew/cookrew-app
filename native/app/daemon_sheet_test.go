package app

import (
	"strings"
	"testing"

	"github.com/egoist/mygo/ui"
)

// THE DAEMON WENT AWAY: the window says so, in the box's own words, and the one
// way out quits (daemon_sheet.go · shell/index.ts's daemonGone). It is a sheet,
// not a log line: the app has nothing to drive, and it must not look alive.
func TestDaemonGoneSheet(t *testing.T) {
	fx := loadFixture(t)
	quit := 0
	s := &Store{Machines: fx.Machines, update: func(func()) {}, Quit: func() { quit++ }}
	s.Workspace = &Workspace{Name: "Release Room"}
	tt := ui.NewTester(s.View, 1180, 760)

	// Nothing wrong: no sheet.
	tt.Frame()
	if tt.HasText("Cookrew stopped") {
		t.Fatalf("a sheet with no reason: %q", tt.Texts())
	}

	s.DaemonGone("exited (1)")
	tt.Frame()
	if !tt.HasText("Cookrew stopped") {
		t.Fatalf("no sheet: %q", tt.Texts())
	}
	want := "Cookrew's background process exited (1). Start Cookrew again."
	found := false
	for _, text := range tt.Texts() {
		if strings.Contains(text, want) || text == want {
			found = true
		}
	}
	if !found {
		t.Fatalf("the sentence is not the box's: %q", tt.Texts())
	}
	if err := tt.Click("Quit Cookrew"); err != nil {
		t.Fatal(err)
	}
	if quit != 1 {
		t.Fatalf("Quit ran %d times", quit)
	}
}

// The reason reaches the sentence as the daemon gave it: a refused start says
// why, a closed line says that.
func TestDaemonGoneReasons(t *testing.T) {
	for _, reason := range []string{
		"exited (1)",
		"closed its line to the app",
		"cookrewd refused to start (exit 78: see its log)",
	} {
		fx := loadFixture(t)
		s := &Store{Machines: fx.Machines, update: func(func()) {}}
		s.Workspace = &Workspace{Name: "Release Room"}
		s.DaemonGone(reason)
		tt := ui.NewTester(s.View, 1180, 760)
		tt.Frame()
		want := "Cookrew's background process " + reason + ". Start Cookrew again."
		ok := false
		for _, text := range tt.Texts() {
			if strings.Contains(text, want) || text == want {
				ok = true
			}
		}
		if !ok {
			t.Fatalf("%q: %q", want, tt.Texts())
		}
	}
}
