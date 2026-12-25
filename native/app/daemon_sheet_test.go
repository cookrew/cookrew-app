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

// A start cookrewd declined (exit 78) is no crash, and "Start Cookrew again"
// from the same place is refused again: the sheet says so in the daemon's own
// words, and its way out quits (crash issue #141).
func TestDaemonRefusedSheet(t *testing.T) {
	words := "Refusing to start: this shell is a Cookrew terminal (t-141) hosted by the 'cookrew' session this instance would adopt. Launch it from a terminal outside Cookrew, or from the Dock or Finder, instead."
	fx := loadFixture(t)
	quit := 0
	s := &Store{Machines: fx.Machines, update: func(func()) {}, Quit: func() { quit++ }}
	s.Workspace = &Workspace{Name: "Release Room"}
	s.DaemonRefused(words)
	tt := ui.NewTester(s.View, 1180, 760)
	tt.Frame()
	has := func(want string) bool {
		for _, text := range tt.Texts() {
			if text == want || strings.Contains(text, want) {
				return true
			}
		}
		return false
	}
	if !has("Cookrew didn't start") || !has(words) {
		t.Fatalf("the refusal is not said in its own words: %q", tt.Texts())
	}
	if has("Cookrew stopped") || has("Start Cookrew again") {
		t.Fatalf("a refusal reads as a stop: %q", tt.Texts())
	}
	if err := tt.Click("Quit Cookrew"); err != nil {
		t.Fatal(err)
	}
	if quit != 1 {
		t.Fatalf("Quit ran %d times", quit)
	}
	// No words (it refused before saying why): still a refusal, said plainly.
	s.DaemonRefused("")
	tt.Frame()
	if !has("Cookrew's background process refused to start.") {
		t.Fatalf("no words: %q", tt.Texts())
	}
	// And a later stop of another kind is said as one.
	s.DaemonGone("exited (1)")
	tt.Frame()
	if !has("Cookrew stopped") || has("Cookrew didn't start") {
		t.Fatalf("a stop after a refusal: %q", tt.Texts())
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

// A daemon that stops at every start: the sheet names the version, what it said
// last, and where a newer one is (12-25: a Windows person on a version before
// 0.8.256 read "exit status 1" and could only quit).
func TestDaemonGoneSaysVersionReasonAndWayOut(t *testing.T) {
	fx := loadFixture(t)
	s := &Store{Machines: fx.Machines, update: func(func()) {}}
	s.Workspace = &Workspace{Name: "Release Room"}
	s.DaemonGone("exit status 1")
	s.DaemonLog("0.8.200", "taking the single-instance lock failed: EPERM\n")
	tt := ui.NewTester(s.View, 1180, 760)
	tt.Frame()
	all := strings.Join(tt.Texts(), "\n")
	for _, want := range []string{"exit status 1", "This is Cookrew 0.8.200.", "It said last: taking the single-instance lock failed: EPERM", "cookrew.dev/download"} {
		if !strings.Contains(all, want) {
			t.Fatalf("%q is not said: %q", want, tt.Texts())
		}
	}
}
