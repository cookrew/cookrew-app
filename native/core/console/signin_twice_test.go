package console

import (
	"context"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/console/consoletest"
)

// A Sign in pressed twice before the browser leaves (the Wasm page shows nothing while it asks the
// registry) starts two round trips; the first one's way back still signs in (console-session.ts,
// f1475bc79), and with the registry's pass the gate asks nothing more (owner 2026-12-04, 2026-12-19).
func TestConsoleSignInPressedTwiceStillComesBack(t *testing.T) {
	reg := consoletest.NewRegistry(t)
	reg.SignInPass = true
	kept, pending, keys := &MemKV{}, &MemKV{}, &MemDevices{}

	p := openPage(t, reg, kept, pending, keys, DevicesRoute)
	waitFor(t, "sign-in", func() bool { return viewOf(p).Kind == "sign-in" })
	if r := p.c.Runtime.SignIn(context.Background()); !r.OK {
		t.Fatalf("first sign-in did not start: %s", r.Message)
	}
	first := p.lastNavigation()
	if r := p.c.Runtime.SignIn(context.Background()); !r.OK {
		t.Fatalf("second sign-in did not start: %s", r.Message)
	}
	if first == p.lastNavigation() {
		t.Fatal("the second press did not start a round trip of its own")
	}

	p = openPage(t, reg, kept, &MemKV{}, keys, backFrom(reg, first))
	waitFor(t, "signed in", func() bool { return p.c.Session.Get().Status == StatusIn })
	if _, notice := p.c.Runtime.State(); notice != "" {
		t.Fatalf("the way back said %q", notice)
	}
	if _, ok := kept.Get(PendingKey); ok {
		t.Fatal("the other round trip outlived the way back")
	}
	if _, ok := kept.Get(GrantKey); !ok {
		t.Fatal("the sign-in's device pass was not kept, so the gate would ask again")
	}
}
