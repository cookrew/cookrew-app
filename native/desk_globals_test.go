//go:build !js

package main

import (
	"testing"

	"github.com/cookrew/cookrew-app/native/app"
	"github.com/egoist/mygo"
)

// The desktop startup must keep its app-wide hooks: cookrew:// links and the four power
// events. They were once split out of attachDesk and left uncalled; this counts them.
func TestDeskStartupRegistersLinksAndPower(t *testing.T) {
	oldMenu, oldNotify, oldLinks := setMenuHook, notifyHook, linksHook
	oldOpen, oldSus, oldRes, oldLock, oldUnlock := openURLHook, suspendHook, resumeHook, lockScreenHook, unlockHook
	oldBundle, oldClaims, oldSide := bundleOf, schemeClaims, sideOf
	oldScheme := registerSchemeHook
	defer func() {
		setMenuHook, notifyHook, linksHook = oldMenu, oldNotify, oldLinks
		openURLHook, suspendHook, resumeHook, lockScreenHook, unlockHook = oldOpen, oldSus, oldRes, oldLock, oldUnlock
		bundleOf, schemeClaims, sideOf = oldBundle, oldClaims, oldSide
		registerSchemeHook = oldScheme
	}()

	setMenuHook = func(*mygo.Menu) {}
	notifyHook = func(func(string)) func() { return nil }
	links := 0
	linksHook = func(*app.Store) { links++ }
	attachDeskGlobal(&app.Store{})
	if links != 1 {
		t.Fatalf("attachDeskGlobal did not register the link/power hooks: %d", links)
	}

	// And what that hook registers: one open-url handler and all four power events.
	setMenuHook = func(*mygo.Menu) {}
	notifyHook = func(func(string)) func() { return nil }
	opened, powers := 0, 0
	bundleOf = func() string { return "/Applications/Cookrew.app" }
	schemeClaims = func(string, string, bool) bool { return true }
	sideOf = func() bool { return false }
	registerSchemeHook = func(string) error { return nil }
	openURLHook = func(func(string)) func() { opened++; return nil }
	suspendHook = func(func()) func() { powers++; return nil }
	resumeHook = func(func()) func() { powers++; return nil }
	lockScreenHook = func(func()) func() { powers++; return nil }
	unlockHook = func(func()) func() { powers++; return nil }
	attachDeskGlobalLinks(&app.Store{})
	if opened != 1 || powers != 4 {
		t.Fatalf("links/power registered open=%d power=%d, want 1 and 4", opened, powers)
	}
}
