//go:build android || ios

package main

import (
	"context"
	"log"
	"net/http"
	"path/filepath"

	"github.com/cookrew/cookrew-app/native/app"
	"github.com/cookrew/cookrew-app/native/appupdate"
	"github.com/cookrew/cookrew-app/native/core/update"
	"github.com/egoist/mygo"
)

// phoneUpdater is the phone app's own version, its releases (core/update/apk.go) and Android's
// installer (appupdate), as app/phone_update.go asks for them.
type phoneUpdater struct{ client *http.Client }

func newPhoneUpdater() app.PhoneUpdater { return phoneUpdater{client: &http.Client{}} }

func (phoneUpdater) Version() string { return mygo.App.Version() }

func (phoneUpdater) Can(ctx context.Context) app.PhoneInstall {
	if !appupdate.Available() {
		return app.PhoneInstall{}
	}
	st, err := appupdate.Read(ctx)
	if err != nil {
		log.Printf("[cookrew] the phone's installer did not answer: %v", err)
	}
	return app.PhoneInstall{Installs: true, Allowed: st.Allowed, Alone: st.Alone}
}

func (p phoneUpdater) Latest(ctx context.Context) (app.PhoneRelease, bool, error) {
	r, err := update.LatestAPK(ctx, p.client, update.LatestAndroid)
	if err != nil {
		return app.PhoneRelease{}, false, err
	}
	return app.PhoneRelease(r), update.Newer(r.Version, p.Version()), nil
}

func (phoneUpdater) Held(r app.PhoneRelease) string {
	return update.HeldAPK(update.APK(r), apkFolder())
}

func (p phoneUpdater) Fetch(ctx context.Context, r app.PhoneRelease, progress func(int64)) (string, error) {
	return update.FetchAPK(ctx, p.client, update.APK(r), apkFolder(), progress)
}

func (phoneUpdater) Allow(ctx context.Context) (bool, error) {
	st, err := appupdate.Allow(ctx)
	return st.Allowed, err
}

func (phoneUpdater) Install(ctx context.Context, r app.PhoneRelease, path string, alone bool) error {
	return appupdate.Install(ctx, path, r.Version, alone)
}

func (phoneUpdater) InstallQuietly(ctx context.Context, r app.PhoneRelease, path string) error {
	return appupdate.InstallQuietly(ctx, path, r.Version)
}

func (phoneUpdater) Cancel(ctx context.Context) error { return appupdate.Cancel(ctx) }

func (phoneUpdater) Metered() bool { return mygo.Network.Status().Metered }

// apkFolder keeps the downloaded release, the newest alone.
func apkFolder() string { return filepath.Join(filepath.Dir(dataFile("update")), "update") }
