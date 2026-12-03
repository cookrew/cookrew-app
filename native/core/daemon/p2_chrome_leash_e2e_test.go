//go:build !js

package daemon

import (
	"bytes"
	"context"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// WHEN THE LEASH DROPS, THE CARDS' CHROME GOES TOO (coordination, 2026-12-03:
// 30 headless Chromes left at ppid 1 by the real-cookrewd e2e runs, 210
// processes and 2.46 GB, the oldest 12 hours old). The MyGo app quits cookrewd
// by dropping its leash (Daemon.Stop), and a crashed app drops it the same way.
// cookrewd used to answer with a bare process.exit, which skipped the quit's
// drain, the one place a card's Chrome is closed (index.ts · before-quit →
// browserManager.shutdown): every Chrome it had started went on under launchd
// until the next launch reaped it (orphan-chrome.ts). Here a real cookrewd
// starts a card's Chrome, the leash drops, and no Chrome carrying this run's
// directory may outlive the daemon.
func TestRealCookrewdClosesChromeWhenTheLeashDrops(t *testing.T) {
	if os.Getenv("COOKREW_NATIVE_E2E") != "1" {
		t.Skip("set COOKREW_NATIVE_E2E=1")
	}
	if runtime.GOOS != "darwin" {
		t.Skip("darwin only for now")
	}
	if _, err := os.Stat("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"); err != nil {
		t.Skip("no Chrome for the engine")
	}
	repo, _ := filepath.Abs("../../..")
	base, err := os.MkdirTemp("/tmp", "crl-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(base)
	opts, err := Isolated(base, repo, 18689)
	if err != nil {
		t.Fatal(err)
	}
	opts.Env = append(opts.Env, "COOKREW_INTERACTIVE_BROWSER=1")
	opts.Runtime = filepath.Join(repo, "node_modules/electron/dist/Electron.app/Contents/MacOS/Electron")
	var logs bytes.Buffer
	var logMu sync.Mutex
	opts.Stdout, opts.Stderr = leashLog{&logs, &logMu}, leashLog{&logs, &logMu}
	owner := source.NewOwner()
	opts.OnEvent = owner.Dispatch
	d, err := Launch(opts)
	if err != nil {
		t.Fatal(err)
	}
	stopped := false
	defer func() {
		if !stopped {
			d.Stop()
			select {
			case <-d.Exited():
			case <-time.After(30 * time.Second):
				d.cmd.Process.Kill()
			}
		}
		// Whatever this run left is killed here, by pid and only under its own
		// directory, so a failing run leaves nothing behind either.
		for _, p := range chromeUnder(base) {
			syscall.Kill(p.pid, syscall.SIGKILL)
		}
		if t.Failed() {
			logMu.Lock()
			t.Logf("cookrewd log:\n%s", logs.String())
			logMu.Unlock()
		}
	}()
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	owner.Link = d.Link
	if _, err := owner.Workspace(ctx); err != nil {
		t.Fatal(err)
	}

	// A browser card whose page is live: its Chrome is running.
	page := "data:text/html,<body style='margin:0;background:%23fff'><h1>leash</h1></body>"
	tab := map[string]any{"id": "t1", "url": page, "title": ""}
	if _, err := owner.AddNode(ctx, map[string]any{"kind": "browser", "id": "p2-leash", "name": "Leash", "url": page,
		"tabs": []any{tab}, "activeTabId": "t1", "position": map[string]any{"x": 0, "y": 0}, "size": map[string]any{"width": 720, "height": 560}}); err != nil {
		t.Fatal(err)
	}
	opened := make(chan struct{}, 1)
	framed := make(chan struct{}, 1)
	var lineMu sync.Mutex
	var line source.CastLine
	send := func(m map[string]any) {
		lineMu.Lock()
		l := line
		lineMu.Unlock()
		if l != nil {
			l.Send(m)
		}
	}
	opening := owner.OpenCast("p2-leash", source.CastHandlers{
		OnOpen: func() {
			select {
			case opened <- struct{}{}:
			default:
			}
		},
		OnMessage: func(m map[string]any) {
			if m["t"] != "frame" {
				return
			}
			seq, _ := m["seq"].(float64)
			send(map[string]any{"t": "painted", "seq": int(seq)})
			select {
			case framed <- struct{}{}:
			default:
			}
		},
	})
	lineMu.Lock()
	line = opening
	lineMu.Unlock()
	defer opening.Close()
	select {
	case <-opened:
	case <-ctx.Done():
		t.Fatal("the card's cast never opened")
	}
	send(map[string]any{"t": "viewport-offer", "width": 800, "height": 600, "mobile": false})
	select {
	case <-framed:
	case <-ctx.Done():
		t.Fatal("the card's page never sent a frame")
	}
	running := chromeUnder(base)
	if len(running) == 0 {
		t.Fatal("no Chrome under the run's directory while the page is live: nothing to prove")
	}
	t.Logf("the card's Chrome: %d process(es)", len(running))

	// The daemon's HOME is not this account's: no login keychain there, so the
	// card's Chrome must not ask macOS for one ("Keychain Not Found" on the
	// owner's desk, and a cookie store that hangs on the answer).
	for _, p := range running {
		if !strings.Contains(p.args, "--type=") && !strings.Contains(p.args, "--use-mock-keychain") {
			t.Errorf("the card's Chrome would ask macOS for a keychain: %s", p.args)
		}
	}

	// The leash drops, as the app's quit (or its crash) drops it.
	logMu.Lock()
	logAtDrop := logs.Len()
	logMu.Unlock()
	dropped := time.Now()
	d.Stop()
	stopped = true
	select {
	case <-d.Exited():
		t.Logf("cookrewd exited %v after the leash dropped", time.Since(dropped).Round(time.Millisecond))
		logMu.Lock()
		since := logs.String()[min(logs.Len(), logAtDrop):]
		logMu.Unlock()
		// Closed by the quit, not cut off at its bound and left to the kill on the way out.
		if strings.Contains(since, "still stopping after") || strings.Contains(since, "did not hand over its cookies") {
			t.Errorf("the quit's drain ran into its bounds:\n%s", since)
		}
	case <-time.After(30 * time.Second):
		d.cmd.Process.Kill()
		t.Fatal("cookrewd did not exit within 30 s of the leash dropping")
	}
	// A browser's helpers follow it out on their own; they get a moment to.
	left := chromeUnder(base)
	for deadline := time.Now().Add(5 * time.Second); len(left) > 0 && time.Now().Before(deadline); left = chromeUnder(base) {
		time.Sleep(200 * time.Millisecond)
	}
	if len(left) > 0 {
		var lines []string
		for _, p := range left {
			lines = append(lines, strconv.Itoa(p.pid)+" (ppid "+strconv.Itoa(p.ppid)+") "+p.args)
		}
		t.Errorf("%d Chrome process(es) outlived cookrewd:\n%s", len(left), strings.Join(lines, "\n"))
	}
	// And it was closed, not killed: the quit's drain asks Chrome to close
	// (Browser.close), which is what writes its cookies to the profile, and Chrome
	// records the clean shutdown there ("Normal"). A kill — the floor under the
	// drain (headless-chrome.ts · trackChrome) — leaves the "Crashed" it wrote at start.
	prefs, _ := os.ReadFile(filepath.Join(base, "userdata", "interactive-browser", "p2-leash", "Default", "Preferences"))
	var profile struct {
		Profile struct {
			ExitType string `json:"exit_type"`
		} `json:"profile"`
	}
	json.Unmarshal(prefs, &profile)
	if profile.Profile.ExitType != "Normal" {
		t.Errorf("the card's Chrome was not closed by the quit (profile exit_type %q): what it had not written went with it", profile.Profile.ExitType)
	}
}

type chromeProc struct {
	pid, ppid int
	args      string
}

// chromeUnder is every Chrome process (a browser or one of its helpers) whose
// arguments carry dir: a card's profile lives under it (--user-data-dir).
func chromeUnder(dir string) []chromeProc {
	out, err := exec.Command("ps", "-Aww", "-o", "pid=,ppid=,args=").Output()
	if err != nil {
		return nil
	}
	var found []chromeProc
	for _, line := range strings.Split(string(out), "\n") {
		f := strings.Fields(line)
		if len(f) < 3 {
			continue
		}
		args := strings.Join(f[2:], " ")
		if !strings.Contains(args, dir) || !(strings.Contains(args, "Google Chrome") || strings.Contains(args, "Chromium")) {
			continue
		}
		pid, _ := strconv.Atoi(f[0])
		ppid, _ := strconv.Atoi(f[1])
		found = append(found, chromeProc{pid, ppid, args})
	}
	return found
}

type leashLog struct {
	b  *bytes.Buffer
	mu *sync.Mutex
}

func (w leashLog) Write(p []byte) (int, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.b.Write(p)
}
