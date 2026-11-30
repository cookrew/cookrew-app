//go:build !js

package main

import (
	"context"
	"errors"
	"flag"
	"os"
	"path/filepath"
	"runtime"

	"github.com/cookrew/cookrew-app/native/core/daemon"
	"github.com/cookrew/cookrew-app/native/core/source"
)

// The desktop's data is its own cookrewd, over the owner link. Until the
// app ships its own daemon (P8), it runs the repository's build:
//
//	npm run daemon:build                 # out/daemon/index.js
//	go run . -repo ..                    # from native/
//
// The daemon gets its own userData (cookrewd refuses the live app's), so
// this never touches the Cookrew you are using.
var (
	repoFlag     = flag.String("repo", "", "Cookrew repository root (default: the parent of this module)")
	userDataFlag = flag.String("user-data", "", "the daemon's userData (default: <user config>/cookrew-native/daemon)")
)

func connect(ctx context.Context) (source.Source, func(), error) {
	flag.Parse()
	repo := *repoFlag
	if repo == "" {
		wd, _ := os.Getwd()
		repo = filepath.Dir(wd)
	}
	entry := filepath.Join(repo, "out", "daemon", "index.js")
	if _, err := os.Stat(entry); err != nil {
		return nil, nil, errors.New("cookrewd is not built: run `npm run daemon:build` in " + repo)
	}
	userData := *userDataFlag
	if userData == "" {
		cfg, _ := os.UserConfigDir()
		userData = filepath.Join(cfg, "cookrew-native", "daemon")
	}
	owner := source.NewOwner()
	d, err := daemon.Launch(daemon.Options{
		Runtime:  electronBinary(repo),
		Entry:    entry,
		UserData: userData,
		OnEvent:  owner.Dispatch,
	})
	if err != nil {
		return nil, nil, err
	}
	owner.Link = d.Link
	return owner, d.Stop, nil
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
