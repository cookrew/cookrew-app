//go:build !js && !windows

package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/crash"
	"github.com/cookrew/cookrew-app/native/core/daemon"
)

// A real child, launched the way cookrewd is (owner link on fd 3, the leash on
// stdin), that logs and then dies — by a signal, or after writing its own report
// as the daemon's uncaughtException does. The app's watch writes (or joins) the
// report, with the log's last lines, and tells the view.
func runDyingDaemon(t *testing.T, script string) (string, chan struct{}, *daemon.Daemon) {
	t.Helper()
	base := t.TempDir()
	home := filepath.Join(base, "cookrew")
	entry := filepath.Join(base, "daemon.sh")
	os.WriteFile(entry, []byte(script), 0o700)
	opts := daemon.Options{Runtime: "/bin/sh", Entry: entry, UserData: filepath.Join(base, "userdata"), Env: []string{"COOKREW_HOME=" + home}}
	armCrashes(&opts)
	t.Cleanup(func() { crashDisarm(); deskCrash = nil })
	told := make(chan struct{}, 1)
	onCrashFound(func() { told <- struct{}{} })
	d, err := daemon.Launch(opts)
	if err != nil {
		t.Fatal(err)
	}
	watchDaemonDeath(d, func() bool { return false })
	return filepath.Join(home, crash.DirName), told, d
}

func waitTold(t *testing.T, told chan struct{}) {
	t.Helper()
	select {
	case <-told:
	case <-time.After(10 * time.Second):
		t.Fatal("the view was never told")
	}
}

func TestDaemonKilledBySignalLeavesAReport(t *testing.T) {
	dir, told, _ := runDyingDaemon(t, "echo 'cookrewd: listening at '\"$HOME\"'/x?token=abc'\necho 'second line' >&2\nkill -SEGV $$\n")
	waitTold(t, told)
	pending := (&crash.Store{Dir: dir}).Pending()
	if len(pending) != 1 {
		t.Fatalf("pending %d", len(pending))
	}
	r := pending[0]
	if r.Kind != crash.KindDaemonExit || !strings.Contains(string(r.Event), "cookrewd quit unexpectedly (signal segmentation fault)") {
		t.Fatalf("%s %s", r.Kind, r.Event)
	}
	if len(r.Attachments) != 1 || !strings.Contains(r.Attachments[0].Text, "[log line omitted]") || strings.Contains(r.Attachments[0].Text, "token=abc") {
		t.Fatalf("log %+v", r.Attachments)
	}
	if home, _ := os.UserHomeDir(); strings.Contains(r.Attachments[0].Text, home) {
		t.Fatal("the home folder is in the log")
	}
}

func TestDaemonsOwnReportIsJoinedToItsExit(t *testing.T) {
	// The daemon writes its uncaughtException report (src/main/crash-report.ts) with its pid, then exits 1.
	script := `id=cccccccccccccccccccccccccccccccc
mkdir -p "$COOKREW_HOME/crash-reports"
now=$(date -u +%Y-%m-%dT%H:%M:%S.000Z)
printf '{"schema":1,"id":"%s","kind":"js-exception","createdAt":"%s","pid":%d,"event":{"event_id":"%s","tags":{"kind":"js-exception"}},"attachments":[]}' $id $now $$ $id > "$COOKREW_HOME/crash-reports/$id.json"
echo '[cookrewd] the owner stopped reading: closing the owner link' >&2
exit 1
`
	dir, told, _ := runDyingDaemon(t, script)
	waitTold(t, told)
	pending := (&crash.Store{Dir: dir}).Pending()
	if len(pending) != 1 || pending[0].ID != strings.Repeat("c", 32) {
		t.Fatalf("not joined: %+v", pending)
	}
	var ev struct {
		Tags map[string]string `json:"tags"`
	}
	json.Unmarshal(pending[0].Event, &ev)
	if ev.Tags["exit"] != "exit code 1" || len(pending[0].Attachments) != 1 || !strings.Contains(pending[0].Attachments[0].Text, "the owner stopped reading") {
		t.Fatalf("%+v %+v", ev, pending[0].Attachments)
	}
}

func TestAQuitIsNoCrash(t *testing.T) {
	// It ends badly (exit 3) when its leash drops: the app quitting is still no crash.
	dir, told, d := runDyingDaemon(t, "read line\nexit 3\n")
	crashStopping()
	d.Stop()
	<-d.Exited()
	if code, _ := d.ExitStatus(); code != 3 {
		t.Fatalf("exit %d", code)
	}
	time.Sleep(300 * time.Millisecond)
	select {
	case <-told:
		t.Fatal("a quit was reported")
	default:
	}
	if n := len((&crash.Store{Dir: dir}).Pending()); n != 0 {
		t.Fatalf("pending %d", n)
	}
}

func TestCrashDSNFromBuildAndEnvironment(t *testing.T) {
	saved := crashConfig
	t.Cleanup(func() { crashConfig = saved })
	crashConfig = []byte(`{"dsn":" https://k@crash.example/2 "}`)
	os.Unsetenv("COOKREW_CRASH_DSN")
	if got := crashDSN(); got != "https://k@crash.example/2" {
		t.Errorf("build %q", got)
	}
	t.Setenv("COOKREW_CRASH_DSN", "")
	if got := crashDSN(); got != "" {
		t.Errorf("an empty override is local only: %q", got)
	}
	t.Setenv("COOKREW_CRASH_DSN", "https://x@y/3")
	if got := crashDSN(); got != "https://x@y/3" {
		t.Errorf("override %q", got)
	}
}

func TestCookrewHomeOfTheLaunchedDaemon(t *testing.T) {
	if got := cookrewHomeOf(daemon.Options{Env: []string{"COOKREW_HOME=/side/cookrew"}}); got != "/side/cookrew" {
		t.Errorf("side %q", got)
	}
	if got := cookrewHomeOf(daemon.Options{Clean: true, Env: []string{"HOME=/tmp/box/home"}}); got != "/tmp/box/home/.cookrew" {
		t.Errorf("isolated %q", got)
	}
	home, _ := os.UserHomeDir()
	if got := cookrewHomeOf(daemon.Options{Env: []string{"HOME=/elsewhere"}}); got != filepath.Join(home, ".cookrew") {
		t.Errorf("live %q", got)
	}
}
