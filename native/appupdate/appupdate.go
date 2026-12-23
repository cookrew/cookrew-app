// Package appupdate hands an Android phone its own app's next APK, through the
// system's PackageInstaller. It is a MyGo plugin (mygo-plugin.json) with its
// own Kotlin. Android takes an APK only when it is signed with the installed
// app's key, and only once the person has let the app install. On an iPhone,
// and off a phone, nothing here is available.
package appupdate

import (
	"context"
	"errors"

	"github.com/egoist/mygo"
)

const pluginID = "appupdate"

// State is what the phone lets the app do.
type State struct {
	// Allowed: the person has let the app install ("Install unknown apps").
	Allowed bool `json:"allowed"`
	// Alone: Android can install an update by itself while the app is not in use
	// (Android 14, and the installed app was put there by the app itself).
	Alone bool `json:"alone"`
}

// Available is whether the app can install its own update here at all.
func Available() bool { return mygo.Native(pluginID).Available() }

// Read answers the phone's state.
func Read(ctx context.Context) (State, error) { return call(ctx, "state", nil) }

// Allow opens the system's page for letting the app install, when it is not
// allowed yet, and answers the state the person left it in.
func Allow(ctx context.Context) (State, error) { return call(ctx, "allow", nil) }

// Install puts the APK at path in. Now, the app ends as it is replaced, and an
// answer means it was not. Alone, it returns once Android has it, to install
// while the app is not in use.
func Install(ctx context.Context, path, version string, alone bool) error {
	_, err := call(ctx, "install", map[string]any{"path": path, "version": version, "alone": alone})
	return err
}

// InstallQuietly puts the APK at path in now, asking the person nothing: when Android would ask, it is
// not installed. The app ends as it is replaced, and an answer means it was not.
func InstallQuietly(ctx context.Context, path, version string) error {
	_, err := call(ctx, "install", map[string]any{"path": path, "version": version, "quiet": true})
	return err
}

// Cancel takes back what Android waits to install alone.
func Cancel(ctx context.Context) error {
	_, err := call(ctx, "cancel", nil)
	return err
}

func call(ctx context.Context, method string, args any) (State, error) {
	p := mygo.Native(pluginID)
	if !p.Available() {
		return State{}, errors.ErrUnsupported
	}
	var out State
	err := p.Call(ctx, method, args, &out)
	return out, err
}
