package console

import (
	"context"
	"testing"
)

func TestSessionRenewsWithTheDeviceKey(t *testing.T) {
	reg := newFakeRegistry(t)
	// Two minutes: inside RENEW_BEFORE, so the page renews at once.
	reg.sessionMs = 2 * 60 * 1000
	kept, pending, keys := &MemKV{}, &MemKV{}, &MemDevices{}
	p := openPage(t, reg, kept, pending, keys, DevicesRoute)
	waitFor(t, "sign-in", func() bool { return viewOf(p).Kind == "sign-in" })
	p.c.Runtime.SignIn(context.Background())
	p = openPage(t, reg, kept, pending, keys, backFrom(reg, p.lastNavigation()))
	waitFor(t, "signed in", func() bool { return p.c.Session.Get().Status == StatusIn })
	first := "sess-"
	waitFor(t, "a renewal", func() bool {
		tok := p.c.Session.Token()
		reg.mu.Lock()
		defer reg.mu.Unlock()
		return tok != "" && reg.sessions[tok].username == "drej" && len(reg.sessions) >= 2
	})
	tok := p.c.Session.Token()
	if raw, _ := kept.Get(SessionKey); readHeld([]byte(raw)) == nil || readHeld([]byte(raw)).Token != tok {
		t.Fatalf("the renewed token %q was not kept (%s)", tok, first)
	}

	// The registry ended the sign-in (the device taken back): a page that boots is signed out.
	reg.mu.Lock()
	for k, s := range reg.sessions {
		s.dead = true
		reg.sessions[k] = s
	}
	reg.nonces = map[string]bool{}
	reg.mu.Unlock()
	// Old enough to need renewing at boot.
	raw, _ := kept.Get(SessionKey)
	h := readHeld([]byte(raw))
	h.Exp = 1
	kept.Set(SessionKey, `{"token":"`+h.Token+`","exp":1,"username":"drej","deviceId":"`+h.DeviceID+`"}`)
	q := openPage(t, reg, kept, pending, keys, DevicesRoute)
	waitFor(t, "signed out", func() bool { return viewOf(q).Kind == "sign-in" })
	if _, ok := kept.Get(SessionKey); ok {
		t.Fatal("an ended sign-in was kept")
	}
}

func TestCompleteRefusesAWayBackItDidNotStart(t *testing.T) {
	reg := newFakeRegistry(t)
	kept, pending, keys := &MemKV{}, &MemKV{}, &MemDevices{}
	p := openPage(t, reg, kept, pending, keys, ParseRoute("/auth/complete", "?code=x&state=y"))
	waitFor(t, "sign-in", func() bool { return viewOf(p).Kind == "sign-in" })
	if _, n := p.c.Runtime.State(); n != copyNotThisTab {
		t.Fatalf("notice %q", n)
	}
	// Cancelled on the auth host says nothing.
	p.c.Runtime.SignIn(context.Background())
	_, state := reg.approve(p.lastNavigation())
	q := openPage(t, reg, kept, pending, keys, ParseRoute("/auth/complete", "?error=cancelled&state="+state))
	waitFor(t, "sign-in", func() bool { return viewOf(q).Kind == "sign-in" })
	if _, n := q.c.Runtime.State(); n != "" {
		t.Fatalf("notice %q", n)
	}
}
