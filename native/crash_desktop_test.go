//go:build !js && !windows

package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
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

// daemonViewTold is the window's side of watchDaemon, as a test hears it.
type daemonViewTold chan string

func (v daemonViewTold) DaemonGone(reason string)   { v <- "gone: " + reason }
func (v daemonViewTold) DaemonLog(_, words string)  { v <- "said: " + words }
func (v daemonViewTold) DaemonRefused(words string) { v <- "refused: " + words }

// Crash issue #141 (2026-12-05): 0.7.7 opened with `open -a` from a Cookrew card
// got that card's environment; cookrewd's self-host guard refused to start, and
// the app filed the refusal as "cookrewd quit unexpectedly (exit code 1)": a
// crash sheet, a report sent, a GitHub issue. A refusal leaves with
// daemon.ExitRefused (src/main/daemon/exit-refused.ts · EXIT_REFUSED): no report
// and no crash sheet; the window says why, in the daemon's own words (its
// stderr's, not its stdout's).
func TestARefusedStartIsNoCrashAndSaysWhy(t *testing.T) {
	words := "Refusing to start: this shell is a Cookrew terminal (t-141) hosted by the 'cookrew' session this instance would adopt."
	dir, told, d := runDyingDaemon(t, fmt.Sprintf("echo 'cookrewd: starting'\necho \"%s\" >&2\nexit %d\n", words, daemon.ExitRefused))
	view := make(daemonViewTold, 2)
	watchDaemon(d, func(fn func()) { fn() }, view)
	select {
	case got := <-view:
		if got != "refused: "+words {
			t.Fatalf("the window was told %q", got)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("the window was never told")
	}
	time.Sleep(300 * time.Millisecond)
	select {
	case <-told:
		t.Fatal("a refusal was reported as a crash")
	default:
	}
	if n := len((&crash.Store{Dir: dir}).Pending()); n != 0 {
		t.Fatalf("pending %d: a refusal left a crash report", n)
	}
	if code, sig := d.ExitStatus(); code != daemon.ExitRefused || sig != "" {
		t.Fatalf("exit %d %q", code, sig)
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

// Crash issue #141 (2026-12-05): a lane's demo copy (cookrew@0.7.10-demo.1205)
// sent a report, and its event reopened a fixed issue. Only a build the release
// pipeline made sends: a tag x.y.z or a preview x.y.z-preview.<UTC minute>.
func TestOnlyAPipelineBuildSends(t *testing.T) {
	saved := crashConfig
	t.Cleanup(func() { crashConfig = saved })
	crashConfig = []byte(`{"dsn":"https://k@crash.example/2"}`)
	os.Unsetenv("COOKREW_CRASH_DSN")
	for packaged, want := range map[string]bool{
		"0.7.10": true, "0.7.10-preview.202612050658": true,
		"0.7.10-demo.1205": false, "0.7.10-dev": false, "0.7.10-preview.1": false, "main": false,
		"": false, // a source build: its version is package.json's, which no pipeline stamped
	} {
		dsn, release := crashSendDSN(packaged)
		if release != want || (dsn != "") != want {
			t.Errorf("%q: dsn %q release %v, want sends=%v", packaged, dsn, release, want)
		}
	}
	// The real-server smoke test (TestSendToARealServer) names its own server: that still goes.
	t.Setenv("COOKREW_CRASH_DSN", "https://x@y/3")
	if dsn, release := crashSendDSN("0.7.10-demo.1205"); dsn != "https://x@y/3" || release {
		t.Errorf("override: %q %v", dsn, release)
	}
}

// One pattern on both sides (the bridge decides by it what may reopen an issue):
// read from registry/src/crash-issue-summary.ts, not copied by hand.
func TestThePipelinePatternIsTheBridges(t *testing.T) {
	src, err := os.ReadFile(filepath.Join("..", "registry", "src", "crash-issue-summary.ts"))
	if err != nil {
		t.Fatal(err)
	}
	m := regexp.MustCompile(`(?m)^export const PIPELINE_VERSION = /(.+)/$`).FindSubmatch(src)
	if m == nil {
		t.Fatal("no PIPELINE_VERSION literal in crash-issue-summary.ts")
	}
	if string(m[1]) != pipelineVersion.String() {
		t.Fatalf("the bridge has\n  %s\nthe app has\n  %s", m[1], pipelineVersion)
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

// trailOf is a report's breadcrumbs as category:message, and each one's data.
func trailOf(t *testing.T, r crash.Report) ([]string, []map[string]any) {
	t.Helper()
	var ev struct {
		Breadcrumbs []struct {
			Category string         `json:"category"`
			Message  string         `json:"message"`
			Data     map[string]any `json:"data"`
		} `json:"breadcrumbs"`
	}
	if err := json.Unmarshal(r.Event, &ev); err != nil {
		t.Fatal(err)
	}
	var steps []string
	var data []map[string]any
	for _, b := range ev.Breadcrumbs {
		steps = append(steps, b.Category+":"+b.Message)
		data = append(data, b.Data)
	}
	return steps, data
}

// The daemon died too hard to write anything (SIGKILL): its last steps were on
// the disk already, and the app's report of its death carries them, with the app's own.
func TestADaemonKilledHardLeavesItsLastStepsInTheReport(t *testing.T) {
	dir, told, _ := runDyingDaemon(t, "mkdir -p \"$COOKREW_HOME/crash-reports/breadcrumbs\"\n"+
		"printf '{\"t\":%s000,\"e\":\"terminal_opened\"}\\n' \"$(date +%s)\" >> \"$COOKREW_HOME/crash-reports/breadcrumbs/daemon.jsonl\"\n"+
		"kill -KILL $$\n")
	waitTold(t, told)
	pending := (&crash.Store{Dir: dir}).Pending()
	if len(pending) != 1 {
		t.Fatalf("pending %d", len(pending))
	}
	steps, data := trailOf(t, pending[0])
	have := strings.Join(steps, " ")
	if !strings.Contains(have, "daemon:terminal_opened") || !strings.Contains(have, "app:app_started") || steps[len(steps)-1] != "app:daemon_exited" {
		t.Fatalf("steps %v", steps)
	}
	if got := data[len(data)-1]["signal"]; got != "killed" {
		t.Errorf("daemon_exited %v", data[len(data)-1])
	}
}

// The app's own steps go on its trail as they happen: a power event by its name,
// a link by its scheme alone, the quit.
func TestTheAppsStepsGoOnItsTrail(t *testing.T) {
	home := filepath.Join(t.TempDir(), "cookrew")
	opts := daemon.Options{Env: []string{"COOKREW_HOME=" + home}}
	armCrashes(&opts)
	t.Cleanup(func() { crashDisarm(); deskCrash = nil })
	power("suspend")
	crashNote("open_url", map[string]any{"scheme": linkScheme("cookrew://pair?code=secret")})
	crashStopping()
	raw, err := os.ReadFile(filepath.Join(home, crash.DirName, crash.TrailDirName, "app.jsonl"))
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(raw), "secret") || strings.Contains(string(raw), "pair") {
		t.Fatalf("the trail holds the link: %s", raw)
	}
	var got []string
	for _, line := range strings.Split(strings.TrimSpace(string(raw)), "\n") {
		var step struct {
			E string            `json:"e"`
			D map[string]string `json:"d"`
		}
		json.Unmarshal([]byte(line), &step)
		got = append(got, strings.TrimSpace(step.E+" "+step.D["state"]+step.D["scheme"]))
	}
	if want := "app_started|power suspend|open_url cookrew|quit"; strings.Join(got, "|") != want {
		t.Errorf("trail %q, want %q", strings.Join(got, "|"), want)
	}
	for link, want := range map[string]string{"cookrew://pair?code=x": "cookrew", "COOKREW-MACHINE://m1": "cookrew-machine", "https://evil.example/cookrew": "other", "": "other"} {
		if got := linkScheme(link); got != want {
			t.Errorf("linkScheme(%q) = %q, want %q", link, got, want)
		}
	}
}

// broken is a stderr that leads nowhere, as a Windows app started from its icon has.
type broken struct{}

func (broken) Write([]byte) (int, error) { return 0, os.ErrInvalid }

// The app's own output failing costs the daemon nothing: it runs on, and what it
// said last still reaches the window with its end.
func TestADaemonOutlivesTheAppsBrokenOutputAndItsLastWordsAreSaid(t *testing.T) {
	base := t.TempDir()
	entry := filepath.Join(base, "daemon.sh")
	// Under a closed pipe the second echo fails (EPIPE), and it would leave with 9.
	os.WriteFile(entry, []byte("trap '' PIPE\necho one >&2\nsleep 1\necho 'the lock is a link: EPERM' >&2 || exit 9\nexit 1\n"), 0o700)
	opts := daemon.Options{Runtime: "/bin/sh", Entry: entry, UserData: filepath.Join(base, "userdata"),
		Env: []string{"COOKREW_HOME=" + filepath.Join(base, "cookrew")}, Stdout: broken{}, Stderr: broken{}}
	armCrashes(&opts)
	t.Cleanup(func() { crashDisarm(); deskCrash = nil })
	d, err := daemon.Launch(opts)
	if err != nil {
		t.Fatal(err)
	}
	view := make(daemonViewTold, 4)
	watchDaemon(d, func(fn func()) { fn() }, view)
	for _, want := range []string{"gone: exit status 1", "said: one\nthe lock is a link: EPERM"} {
		select {
		case got := <-view:
			if got != want {
				t.Fatalf("the window was told %q, not %q", got, want)
			}
		case <-time.After(10 * time.Second):
			t.Fatalf("the window was never told %q", want)
		}
	}
}
