package app

import (
	"testing"

	"github.com/egoist/mygo/ui"
)

// THE DAEMON DIED AND LEFT A REPORT: two sheets want the window at once — the
// report (crash_sheet.go) and "Cookrew stopped" (daemon_sheet.go), whose only
// way out quits. The report is asked first, or Quit would leave it unanswered
// until the next start; once it is answered, the stopped sheet and its Quit.
func TestTheDaemonsReportComesBeforeCookrewStopped(t *testing.T) {
	fx := loadFixture(t)
	f := &fakeCrashes{pending: []CrashItem{{ID: crashA, Kind: "daemon-exit"}}, canSend: true}
	quit := 0
	s := &Store{Machines: fx.Machines, update: func(func()) {}, Quit: func() { quit++ }, Crashes: f}
	s.Workspace = &Workspace{Name: "Release Room"}
	tt := ui.NewTester(s.View, 1180, 760)
	tt.Frame()

	// As main has it: the daemon's end puts up "stopped", and the report it wrote asks.
	s.DaemonGone("exited (1)")
	s.CheckCrashes()
	tt.Frame()
	if !tt.HasText("Cookrew quit unexpectedly") {
		t.Fatalf("no report sheet: %q", tt.Texts())
	}
	if tt.HasText("Cookrew stopped") {
		t.Fatalf("the stopped sheet is up over the report: %q", tt.Texts())
	}
	if err := tt.Click("Don't send"); err != nil {
		t.Fatal(err)
	}
	tt.Frame()
	if !tt.HasText("Cookrew stopped") {
		t.Fatalf("the report answered, and no stopped sheet: %q", tt.Texts())
	}
	if err := tt.Click("Quit Cookrew"); err != nil {
		t.Fatal(err)
	}
	if quit != 1 {
		t.Fatalf("Quit ran %d times", quit)
	}
	if _, gone, _ := f.calls(); len(gone) != 1 || gone[0] != crashA {
		t.Fatalf("the report was not let go: %q", gone)
	}
}
