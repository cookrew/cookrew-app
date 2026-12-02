//go:build !js

package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"os/signal"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"time"

	"github.com/cookrew/cookrew-app/native/core/daemon"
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
	repoFlag = flag.String("repo", "", "Cookrew repository root (default: the parent of this module)")
	baseFlag = flag.String("sandbox", "", "the isolated daemon's folder (default: /tmp/cookrew-native)")
	portFlag = flag.Int("port", 18649, "the isolated daemon's phone port")
)

func connect(ctx context.Context) (source.Source, func(), error) {
	parseFlags()
	opts, err := daemonOptions()
	if err != nil {
		return nil, nil, err
	}
	owner := source.NewOwner()
	opts.OnEvent = owner.Dispatch
	d, err := daemon.Launch(opts)
	if err != nil {
		return nil, nil, err
	}
	owner.Link = d.Link
	return owner, d.Stop, nil
}

// daemonOptions is which cookrewd to run: the bundle's when this app is one
// (live, or isolated under -sandbox), else the checkout's, isolated.
func daemonOptions() (daemon.Options, error) {
	if exe, err := os.Executable(); err == nil && *repoFlag == "" {
		if b, ok := daemon.BundleOf(exe); ok {
			if *baseFlag != "" {
				return b.Isolated(*baseFlag, *portFlag)
			}
			return b.Live()
		}
	}
	repo, err := repository(*repoFlag)
	if err != nil {
		return daemon.Options{}, err
	}
	base := *baseFlag
	if base == "" {
		base = "/tmp/cookrew-native"
	}
	opts, err := daemon.Isolated(base, repo, *portFlag)
	if err != nil {
		return opts, err
	}
	opts.Runtime = electronBinary(repo)
	if _, err := os.Stat(opts.Runtime); err != nil {
		return opts, fmt.Errorf("electron is not installed in %s: run `npm ci`", repo)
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
			home, err := os.UserHomeDir()
			return filepath.Join(home, "Library", "Application Support", "cookrew", "mygo"), err
		}
	}
	dir, err := os.UserConfigDir()
	return filepath.Join(dir, "Cookrew"), err
}

// sandboxHooks: under -sandbox only, how a trial build is looked at and driven
// from outside, without a screen grant and without taking the owner's keyboard:
// each SIGUSR1 writes what the window shows (Window.CapturePage) to
// <sandbox>/shots/<n>.png; each SIGUSR2 runs <sandbox>/drive.txt a line at a time
// (app · Store.Drive; "sleep <seconds>" waits), noting each in drive.log.
// The app in use installs none of it.
func sandboxHooks(win *mygo.Window, drive func(string) string) {
	if *baseFlag == "" {
		return
	}
	driveOnSignal(win, drive)
	dir := filepath.Join(*baseFlag, "shots")
	sig := make(chan os.Signal, 1)
	signal.Notify(sig, syscall.SIGUSR1)
	go func() {
		for n := 1; ; n++ {
			<-sig
			png, err := win.CapturePage()
			if err == nil && os.MkdirAll(dir, 0o700) == nil {
				err = os.WriteFile(filepath.Join(dir, fmt.Sprintf("%02d.png", n)), png, 0o600)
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

func driveOnSignal(win *mygo.Window, drive func(string) string) {
	sig := make(chan os.Signal, 1)
	signal.Notify(sig, syscall.SIGUSR2)
	go func() {
		for range sig {
			script, err := os.ReadFile(filepath.Join(*baseFlag, "drive.txt"))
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
				done := make(chan string, 1)
				win.Update(func() { done <- drive(line) })
				fmt.Fprintf(&log, "%s\t%s\n", line, <-done)
			}
			os.WriteFile(filepath.Join(*baseFlag, "drive.log"), []byte(log.String()), 0o600)
		}
	}()
}
