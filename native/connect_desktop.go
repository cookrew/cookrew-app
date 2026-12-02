//go:build !js

package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"github.com/cookrew/cookrew-app/native/core/daemon"
	"github.com/cookrew/cookrew-app/native/core/shell"
	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/cookrew/cookrew-app/native/core/update"
	"github.com/egoist/mygo"
)

// The desktop's data is its own cookrewd, over the owner link. Until this
// app replaces the Electron one (P8) it runs the repository's build,
// ISOLATED: its own HOME, ports and userData, herdr off its PATH, no
// registry (core/daemon · Isolated). It never touches the Cookrew in use.
//
//	npm run daemon:build                 # out/daemon/index.js
//	go tool mygo dev                     # from native/
var (
	repoFlag = flag.String("repo", "", "Cookrew repository root (default: the parent of this module)")
	baseFlag = flag.String("sandbox", "", "the isolated daemon's folder (default: /tmp/cookrew-native)")
	portFlag = flag.Int("port", 18649, "the isolated daemon's phone port")
)

func connect(ctx context.Context) (source.Source, func(), error) {
	flag.Parse()
	repo, err := repository(*repoFlag)
	if err != nil {
		return nil, nil, err
	}
	base := *baseFlag
	if base == "" {
		base = "/tmp/cookrew-native"
	}
	opts, err := daemon.Isolated(base, repo, *portFlag)
	if err != nil {
		return nil, nil, err
	}
	opts.Runtime = electronBinary(repo)
	// Run from a bundle, this app installs releases itself (core/update): the daemon looks for them.
	if exe, err := os.Executable(); err == nil && update.BundleOf(exe) != "" {
		opts.Env = append(opts.Env, "COOKREWD_UPDATES=1")
	}
	if _, err := os.Stat(opts.Runtime); err != nil {
		return nil, nil, fmt.Errorf("electron is not installed in %s: run `npm ci`", repo)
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
	bridge.Power("resume") // the app has just started: the screen's state is read again, as powerMonitor's resume did
	daemonBridge, deskDaemon = bridge, d
	// The app goes only after the daemon's own drain (quitsWithTheDaemon).
	return owner, quitsWithTheDaemon, nil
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
func oneInstance() bool {
	if os.Getenv("MYGO_SINGLE_INSTANCE") == "1" || strings.HasPrefix(flag.Arg(0), "-test.") {
		return true
	}
	name := "Cookrew"
	if base := *baseFlag; base != "" && *repoFlag != "" {
		name = "Cookrew sandbox " + filepath.Base(base)
	}
	mygo.App.SetName(name)
	if !mygo.App.RequestSingleInstanceLock() {
		return false
	}
	mygo.App.OnSecondInstance(func(args []string, _ string) {
		if daemonBridge != nil {
			daemonBridge.SecondInstance(args)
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

// quitsWithTheDaemon is stop: the leash drops, and the app waits for the daemon's own
// drain before it goes (the Electron shell's afterDaemon, DAEMON_DRAIN_MS).
func quitsWithTheDaemon() {
	if deskDaemon == nil {
		return
	}
	deskDaemon.Stop()
	select {
	case <-deskDaemon.Exited():
	case <-time.After(15 * time.Second):
		// The shell's 15 s (DAEMON_DRAIN_MS): the daemon goes on its own, and this app with it.
		log.Print("cookrew: the daemon did not finish within 15 s")
	}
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

// electronBinary runs the daemon's JavaScript: node-pty in node_modules is
// built for Electron's ABI (postinstall: electron-rebuild).
func electronBinary(repo string) string {
	dist := filepath.Join(repo, "node_modules", "electron", "dist")
	switch runtime.GOOS {
	case "darwin":
		return filepath.Join(dist, "Electron.app", "Contents", "MacOS", "Electron")
	case "windows":
		return filepath.Join(dist, "electron.exe")
	default:
		return filepath.Join(dist, "electron")
	}
}
