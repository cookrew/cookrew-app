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
	"github.com/cookrew/cookrew-app/native/core/update"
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
	opts.OnEvent = owner.Dispatch
	d, err := daemon.Launch(opts)
	if err != nil {
		return nil, nil, err
	}
	owner.Link = d.Link
	return owner, d.Stop, nil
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
