//go:build !js

package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"sync/atomic"
	"time"

	"github.com/cookrew/cookrew-app/native/core/console"
	"github.com/cookrew/cookrew-app/native/core/daemon"
	"github.com/cookrew/cookrew-app/native/core/rtcplane"
	"github.com/cookrew/cookrew-app/native/core/shell"
	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo"
)

// The desktop's data is its own cookrewd, over the owner link.
//
// Shipped (Cookrew.app, P8: core/daemon · Bundle) it runs the bundle's daemon as
// the app in use, on the userData the Electron app kept; -sandbox runs that same
// daemon ISOLATED instead, for trying a build without touching the Cookrew in use.
//
// From a checkout it runs the repository's build, always ISOLATED: its own HOME,
// ports and userData, herdr off its PATH, no registry (core/daemon · Isolated).
//
//	npm run daemon:build                 # out/daemon/index.js
//	go tool mygo dev                     # from native/
var (
	repoFlag          = flag.String("repo", "", "Cookrew repository root (default: the parent of this module)")
	baseFlag          = flag.String("sandbox", "", "the isolated daemon's folder (default: /tmp/cookrew-native)")
	portFlag          = flag.Int("port", 18649, "the isolated daemon's phone port")
	phoneViewportFlag = flag.Bool("sandbox-phone", false, "run the isolated window at a phone viewport")
)

func sandboxPhoneViewport() bool { return *baseFlag != "" && *phoneViewportFlag }

func connect(ctx context.Context) (source.Source, func(), error) {
	parseFlags()
	opts, err := daemonOptions()
	if err != nil {
		return nil, nil, err
	}
	// This daemon's crash folder, watched from here on; its log's last lines kept (crash_desktop.go).
	armCrashes(&opts)
	// Where its sealed secrets lie: a key is never made over them (keychain_linux.go).
	sealedHome.Store(cookrewHomeOf(opts))
	// The Electron build's sealed secrets, sealed again with this app's key (secrets_legacy.go).
	// Off the launch path: the keychain may stop at a prompt, and the daemon must not wait on it.
	if liveBundle() {
		go recoverLegacySecretsIn(cookrewHomeOf(opts))
	}
	owner := source.NewOwner()
	// The shell's own services (notifications, tray, focus, relaunch) cross as $shell:* (core/shell).
	bridge := &shell.Bridge{Native: deskShell}
	opts.OnEvent = func(channel string, args []any) {
		if bridge.Event(channel, args) {
			return
		}
		owner.Dispatch(channel, args)
	}
	d, err := daemon.Launch(opts)
	if err != nil {
		return nil, nil, err
	}
	owner.Link = d.Link
	bridge.Send, bridge.Window = d.Link.Send, d.Link.Window
	// The daemon's own asks (a screen frame, the window's picture): the app's hands (core/shell · Ask).
	// The CLI's pipe on Windows is narrowed to this user by the app (core/daemon · PipeAsk).
	d.Link.SetAsk(d.PipeAsk(bridge.Ask))
	carryPeerLines(owner)
	bridge.Power("resume") // the app has just started: the screen's state is read again, as powerMonitor's resume did
	daemonBridge, deskDaemon = bridge, d
	crashNote("daemon_started", nil)
	// A daemon that ends on its own leaves a report, and the sheet asks then (app/crash_sheet.go).
	watchDaemonDeath(d, bridge.Relaunching)
	// What it asked to keep the computer awake ends with it (shell_open.go: Windows).
	go func() {
		<-d.Exited()
		releaseAwake()
	}()
	// The app goes only after the daemon's own drain (quitsWithTheDaemon).
	return owner, quitsWithTheDaemon, nil
}

// carryPeerLines makes this app the wire of the daemon's sessions to the account's other
// computers: on the same network they leave the relay (core/console · PeerLines).
func carryPeerLines(owner *source.Owner) {
	var send func(map[string]any)
	opened := make(chan struct{})
	lines := console.NewPeerLines(func(m map[string]any) {
		<-opened
		send(m)
	})
	lines.Direct, lines.Network = console.RTCDirect, rtcplane.LocalNetwork
	owner.PeerVia = lines.Via // before a window can ask
	go func() {
		say, err := owner.PeerLinesPort(context.Background(), lines.Handle, lines.Close)
		if err != nil {
			return // the daemon went, or has no such lines: its sessions stay on the relay
		}
		send = say
		close(opened)
	}()
}

// The daemon and the shell's words to it: the window's focus, links, second launches, power.
var (
	deskDaemon   *daemon.Daemon
	daemonBridge *shell.Bridge
)

/**
 * ONE COOKREW AT A TIME (app.requestSingleInstanceLock). The lock is the app's name: an
 * installed bundle is Cookrew; a sandbox run (connect's -sandbox) is its own, so several
 * can run side by side. A second launch of the same one hands its command line over and
 * goes (mygo's single-instance lock), and its cookrew:// link with it.
 */

// instanceName is the single-instance lock's name: the app in use is "Cookrew";
// the side copy "Cookrew MyGo"; and ANY run under -sandbox is its own, whatever
// it was built from — a sandbox copy of a bundle used to take "Cookrew" and
// exit silently beside the app in use (measured on the packaged QA, 0.7.0).
func instanceName() string {
	if base := *baseFlag; base != "" {
		return "Cookrew sandbox " + filepath.Base(base)
	}
	if *repoFlag == "" && sideBundle() {
		return "Cookrew MyGo"
	}
	return "Cookrew"
}

// lockName is instanceName with this run's flags read: main asks before connect
// parses them, and unparsed, -sandbox reads "" — the run took the app in use's
// lock and went without a word (0.7.5's -sandbox QA runs).
func lockName() string {
	parseFlags()
	return instanceName()
}

func oneInstance() bool {
	if os.Getenv("MYGO_SINGLE_INSTANCE") == "1" || strings.HasPrefix(flag.Arg(0), "-test.") {
		return true
	}
	name := lockName()
	mygo.App.SetName(name)
	if !mygo.App.RequestSingleInstanceLock() {
		return false
	}
	// The one listener for a second launch (url_schemes.go · secondInstanceArgs: its
	// link, if any, comes through OnOpenURL in an installed app).
	mygo.App.OnSecondInstance(func(args []string, _ string) {
		crashNote("second_instance", nil)
		if daemonBridge != nil {
			daemonBridge.SecondInstance(secondInstanceArgs(args, installedApp() != ""))
			daemonBridge.Focused(true)
		}
		deskShell.Focus()
	})
	return true
}

// daemonGone says the daemon ended on its own (its line closed, it crashed or refused to
// start), as the Electron shell's daemonGone did; nil Daemon: none to lose.
func daemonGone() bool {
	if deskDaemon == nil {
		return false
	}
	select {
	case <-deskDaemon.Exited():
		return true
	default:
		return false
	}
}

// daemonView is what watchDaemon tells of the daemon's end: app.Store's sheet.
type daemonView interface {
	DaemonGone(reason string)
	DaemonLog(version, words string)
	DaemonRefused(words string)
}

// watchDaemon says so in the window when the daemon goes while the app runs
// (shell/index.ts · daemonGone, app/daemon_sheet.go): the line closing, or the
// process ending, or declining to start, said in its own words (refusalOf).
// A quit of ours is not that: quitting is set first.
func watchDaemon(d *daemon.Daemon, update func(func()), view daemonView) {
	c := deskCrash
	gone := func(reason string) {
		if quitting.Load() {
			return
		}
		said := ""
		if c != nil && c.errTail != nil {
			said = lastWords(c.errTail.String())
		}
		update(func() {
			view.DaemonGone(reason)
			view.DaemonLog(appVersion(), said)
		})
	}
	ended := func() {
		words, refused := refusalOf(c, d)
		if !refused {
			gone(reasonOf(d))
			return
		}
		if !quitting.Load() {
			update(func() { view.DaemonRefused(words) })
		}
	}
	go func() {
		select {
		case <-d.Exited():
			ended()
		case <-d.Link.Done():
			// The line went: the process may still be exiting, or hang behind a
			// closed link — either way the app has nothing left to drive.
			select {
			case <-d.Exited():
				ended()
			case <-time.After(5 * time.Second):
				gone("closed its line to the app")
			}
		}
	}()
}

// reasonOf is the daemon's end in the words the box used: "exited (1)".
func reasonOf(d *daemon.Daemon) string {
	if err := d.Err(); err != nil {
		return err.Error()
	}
	return "exited"
}

// quitting marks a quit of ours: the daemon going then is expected, and no sheet.
var quitting atomic.Bool

// quitsWithTheDaemon is stop: the leash drops, and the app waits for the daemon's own
// drain before it goes (the Electron shell's afterDaemon, DAEMON_DRAIN_MS).
func quitsWithTheDaemon() {
	if deskDaemon == nil {
		return
	}
	quitting.Store(true)
	crashStopping()
	deskDaemon.Stop()
	select {
	case <-deskDaemon.Exited():
	case <-time.After(15 * time.Second):
		// The shell's 15 s (DAEMON_DRAIN_MS): the daemon goes on its own, and this app with it.
		log.Print("cookrew: the daemon did not finish within 15 s")
	}
}

// daemonDrained stops the daemon and waits at most d for its own drain: the
// session end's bound (quit_session.go).
func daemonDrained(d time.Duration) {
	if deskDaemon == nil {
		return
	}
	deskDaemon.Stop()
	select {
	case <-deskDaemon.Exited():
	case <-time.After(d):
		log.Printf("cookrew: the daemon did not finish within %s", d)
	}
}

// sideBundle says this app is the side copy ("Cookrew MyGo", identifier
// dev.cookrew.app.side), which runs beside the app in use: its own account,
// its own userData, its own single-instance name. The identifier is where it
// says so, so a plain bundle (the app in use) is never mistaken for one.
func sideBundle() bool {
	exe, err := os.Executable()
	if err != nil {
		return false
	}
	b, ok := daemon.BundleOf(exe)
	if !ok {
		return false
	}
	return strings.HasSuffix(plistIdentifier(filepath.Join(b.Resources, "..", "Info.plist")), ".side")
}

var plistID = regexp.MustCompile(`<key>CFBundleIdentifier</key>\s*<string>([^<]+)</string>`)

func plistIdentifier(path string) string {
	b, err := os.ReadFile(path)
	if err != nil {
		return ""
	}
	if strings.HasPrefix(string(b), "bplist") {
		out, err := exec.Command("/usr/bin/plutil", "-extract", "CFBundleIdentifier", "raw", "-o", "-", path).Output()
		if err != nil {
			return ""
		}
		return strings.TrimSpace(string(out))
	}
	if m := plistID.FindSubmatch(b); m != nil {
		return strings.TrimSpace(string(m[1]))
	}
	return ""
}

// liveBundle is the installed app in use: a bundle, not -sandbox, not -repo, not the side copy.
// Only its home ever held what the Electron build sealed.
func liveBundle() bool {
	if *repoFlag != "" || *baseFlag != "" || sideBundle() {
		return false
	}
	exe, err := os.Executable()
	if err != nil {
		return false
	}
	_, ok := daemon.BundleOf(exe)
	return ok
}

// daemonOptions is which cookrewd to run: the bundle's when this app is one
// (live, or isolated under -sandbox), else the checkout's, isolated.
func daemonOptions() (daemon.Options, error) {
	opts, err := daemonOptions0()
	// Which desktop app counted a usage day or wrote a crash report (shared/usage-events.ts ·
	// usageShellOf: mygo). Not the shim's switch: daemon.Launch says that (COOKREWD_SHELL),
	// and the shim takes every COOKREWD_* out of the environment before main reads it.
	opts.Env = append(opts.Env, "COOKREW_SHELL=native")
	return opts, err
}

func daemonOptions0() (daemon.Options, error) {
	if exe, err := os.Executable(); err == nil && *repoFlag == "" {
		if b, ok := daemon.BundleOf(exe); ok {
			if *baseFlag != "" {
				opts, err := b.Isolated(*baseFlag, *portFlag)
				opts.Env = p2SandboxBrowserEnv(opts.Env)
				return opts, err
			}
			if sideBundle() {
				// The side copy: a release-shaped app with its own account, keys, workspaces
				// and ports, and its terminals on the direct backend — no herdr server
				// (core/daemon · Bundle.Side) — beside the app in use.
				live, _ := daemon.LiveUserData()
				return b.Side(filepath.Join(filepath.Dir(live), "cookrew-side"))
			}
			// Live, this app installs releases itself (core/update): the daemon looks for them.
			opts, err := b.Live()
			opts.Env = append(opts.Env, "COOKREWD_UPDATES=1")
			return opts, err
		}
	}
	repo, err := repository(*repoFlag)
	if err != nil {
		return daemon.Options{}, err
	}
	base := *baseFlag
	if base == "" {
		base = "/tmp/cookrew-native"
		if runtime.GOOS == "windows" {
			base = filepath.Join(os.TempDir(), "cookrew-native")
		}
	}
	opts, err := daemon.Isolated(base, repo, *portFlag)
	if err != nil {
		return opts, err
	}
	opts.Env = p2SandboxBrowserEnv(opts.Env)
	// The checkout's Electron in node mode, or the runtime COOKREW_E2E_RUNTIME names
	// (the Windows runners give it Node 24.19.0, as the shipped app will carry).
	opts.Runtime = daemon.CheckoutRuntime(repo)
	if _, err := os.Stat(opts.Runtime); err != nil {
		return opts, fmt.Errorf("the daemon's runtime %s is not there: run `npm ci` in %s, or set %s", opts.Runtime, repo, daemon.RuntimeEnv)
	}
	return opts, nil
}

func repository(explicit string) (string, error) {
	if explicit != "" {
		root, err := filepath.Abs(explicit)
		if err != nil {
			return "", err
		}
		if daemonBuilt(root) {
			return root, nil
		}
		return "", fmt.Errorf("cookrewd is not built: run `npm run daemon:build` in %s", root)
	}
	wd, _ := os.Getwd()
	exe, _ := os.Executable()
	for _, start := range []string{filepath.Dir(exe), wd} {
		for root := start; filepath.IsAbs(root); root = filepath.Dir(root) {
			if daemonBuilt(root) {
				return root, nil
			}
			if filepath.Dir(root) == root {
				break
			}
		}
	}
	return "", errors.New("cookrewd is not built: run `npm run daemon:build` in the Cookrew repository, then pass -repo with its path")
}

func daemonBuilt(root string) bool {
	_, err := os.Stat(filepath.Join(root, "out", "daemon", "index.js"))
	return err == nil
}

// prefsDir is where this app keeps its own files (its switches, its windows' places:
// mygo · PathUserData): under -sandbox, the sandbox's; shipped, a folder of its own
// inside the Electron app's userData — not beside it, where Electron's window-state.json
// is, so going back to an Electron build finds its files as it left them; from a checkout,
// where every dev build of this app has kept them.
func prefsDir() (string, error) {
	if *baseFlag != "" {
		return filepath.Join(*baseFlag, "mygo"), nil
	}
	if exe, err := os.Executable(); err == nil && *repoFlag == "" {
		if _, ok := daemon.BundleOf(exe); ok {
			live, err := daemon.LiveUserData()
			if sideBundle() {
				live = filepath.Join(filepath.Dir(live), "cookrew-side")
			}
			return filepath.Join(live, "mygo"), err
		}
	}
	dir, err := os.UserConfigDir()
	return filepath.Join(dir, "Cookrew"), err
}

// sandboxHooks: how a trial build is looked at and driven from outside, without a
// screen grant and without taking the owner's keyboard: each SIGUSR1 writes what the
// window shows (Window.CapturePage) to <dir>/shots/<n>.png; each SIGUSR2 runs
// <dir>/drive.txt a line at a time (app · Store.Drive; "sleep <seconds>" waits),
// noting each in drive.log. Windows has neither signal: there the two are named
// events, Local\cookrew-shot-<pid> and Local\cookrew-drive-<pid> (hooks_windows.go).
//
// <dir> is the sandbox's folder for -sandbox, or COOKREW_TEST_HOOKS when a QA run of
// a bundle that must stay "live" (the side copy beside the app in use) needs them.
// A release installs none of it: no flag, no variable, no handlers.
func sandboxHooks(getWin func() *mygo.Window, drive func(string) string) {
	base := *baseFlag
	if base == "" {
		base = os.Getenv(hooksEnv)
	}
	if base == "" {
		return
	}
	hookedAt = base
	driveOnSignal(getWin, drive)
	dir := filepath.Join(base, "shots")
	shots := hookTrigger(hookShot)
	go func() {
		for n := 1; ; n++ {
			<-shots
			png, err := getWin().CapturePage()
			if err == nil && os.MkdirAll(dir, 0o700) == nil {
				err = os.WriteFile(filepath.Join(dir, fmt.Sprintf("%02d.png", n)), png, 0o600)
				// The grants and the name Settings lists, beside the picture: a
				// trial run's answer to "did the switch take" (remote desk · D1).
				if me := deskShell.Identity(); me.Name != "" {
					line := fmt.Sprintf("accessibility=%v screen=%v name=%q bundle=%q\n", deskShell.Accessibility(), deskShell.ScreenRecording(), me.Name, me.Bundle)
					_ = os.WriteFile(filepath.Join(dir, "trust.txt"), []byte(line), 0o600)
				}
			}
			if err != nil {
				fmt.Fprintln(os.Stderr, "capture:", err)
			}
		}
	}()
}

// parseFlags reads this app's flags and lets the rest be: a shipped app is also
// handed AppKit's own (-ApplePersistenceIgnoreState YES, -NSDocumentRevisionsDebugMode
// YES, …), which flag.Parse would end the app over.
func parseFlags() {
	flag.CommandLine.Init(os.Args[0], flag.ContinueOnError)
	flag.CommandLine.SetOutput(io.Discard)
	args := os.Args[1:]
	for len(args) > 0 {
		if err := flag.CommandLine.Parse(args); err == nil {
			return
		}
		// Past the flag it stopped at (and its value, an AppKit default's), go on.
		rest := flag.CommandLine.Args()
		if len(rest) == len(args) || len(rest) == 0 {
			return
		}
		args = rest
		if len(args) > 0 && !strings.HasPrefix(args[0], "-") {
			args = args[1:]
		}
	}
}

func driveOnSignal(getWin func() *mygo.Window, drive func(string) string) {
	drives := hookTrigger(hookDrive)
	go func() {
		for range drives {
			script, err := os.ReadFile(filepath.Join(hookedAt, "drive.txt"))
			if err != nil {
				continue
			}
			var log strings.Builder
			for _, line := range strings.Split(string(script), "\n") {
				line = strings.TrimSpace(line)
				if line == "" {
					continue
				}
				if s, ok := strings.CutPrefix(line, "sleep "); ok {
					var secs float64
					fmt.Sscan(s, &secs)
					time.Sleep(time.Duration(secs * float64(time.Second)))
					continue
				}
				if want, ok := strings.CutPrefix(line, "wait "); ok {
					// wait <text>: until the open terminal shows text (the screen line), 30 s at most.
					fmt.Fprintf(&log, "%s\t%s\n", line, waitForScreen(getWin(), drive, want, 30*time.Second))
					continue
				}
				done := make(chan string, 1)
				getWin().Update(func() { done <- drive(line) })
				fmt.Fprintf(&log, "%s\t%s\n", line, <-done)
			}
			os.WriteFile(filepath.Join(hookedAt, "drive.log"), []byte(log.String()), 0o600)
		}
	}()
}

// hooksEnv names the folder COOKREW_TEST_HOOKS gives a live bundle's capture and drive
// hooks (sandboxHooks); hookedAt is where they were armed, "" when they were not.
const hooksEnv = "COOKREW_TEST_HOOKS"

var hookedAt string

// waitForScreen asks the open terminal what it shows (drive's "screen") until it
// shows want, or for as long as limit: "seen", or "not seen" with the last screen.
func waitForScreen(win *mygo.Window, drive func(string) string, want string, limit time.Duration) string {
	last := ""
	for until := time.Now().Add(limit); ; time.Sleep(250 * time.Millisecond) {
		done := make(chan string, 1)
		win.Update(func() { done <- drive("screen") })
		if last = <-done; strings.Contains(last, want) {
			return "seen"
		}
		if time.Now().After(until) {
			return "not seen: " + last
		}
	}
}
