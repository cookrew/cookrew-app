//go:build !js

package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"runtime"

	"github.com/cookrew/cookrew-app/native/core/daemon"
	"github.com/cookrew/cookrew-app/native/core/source"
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
	flag.Parse()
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
// mygo · PathUserData): a folder of its own inside the Electron app's userData when it
// is the app in use — not beside it, where Electron's window-state.json is, so going
// back to an Electron build finds its files as it left them — else the sandbox's.
func prefsDir() (string, error) {
	if exe, err := os.Executable(); err == nil && *repoFlag == "" && *baseFlag == "" {
		if _, ok := daemon.BundleOf(exe); ok {
			home, err := os.UserHomeDir()
			return filepath.Join(home, "Library", "Application Support", "cookrew", "mygo"), err
		}
	}
	base := *baseFlag
	if base == "" {
		base = "/tmp/cookrew-native"
	}
	return filepath.Join(base, "mygo"), nil
}
