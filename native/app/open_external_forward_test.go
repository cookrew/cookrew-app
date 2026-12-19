package app

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// B1 (OPEN-IN-BROWSER.md §5): the far machine's loopback, by name.

func TestPlanForwardOffersTheFarLoopbackByName(t *testing.T) {
	cases := []struct {
		raw  string
		fwd  fwdState
		act  externalAct
		port int
		path string
	}{
		{"http://127.0.0.1:5173/src/App.tsx?x=1#top", fwdTry, extForward, 5173, "/src/App.tsx?x=1"},
		{"http://localhost:3000", fwdTry, extForward, 3000, "/"},
		{"http://[::1]:8080/a", fwdTry, extForward, 8080, "/a"},
		{"http://app.localhost:4321/", fwdTry, extForward, 4321, "/"},
		// Below 1024 (an explicit 80, or none) is never forwarded by the Mac.
		{"http://localhost/", fwdTry, extOff, 0, ""},
		{"http://127.0.0.1:631/", fwdTry, extOff, 0, ""},
		{"https://localhost/", fwdTry, extOff, 0, ""},
		// After a miss, dead with its reason; with no line that mints, as before.
		{"http://127.0.0.1:5173/", fwdMissed, extOff, 0, ""},
		{"http://127.0.0.1:5173/", fwdNoName, extOff, 0, ""},
		{"http://127.0.0.1:5173/", fwdNo, extOff, 0, ""},
		// Nothing else changes: the web as it is, files as before.
		{"https://example.com/", fwdTry, extOpen, 0, ""},
		{"file:///Users/me/a.html", fwdTry, extOff, 0, ""},
	}
	for _, tc := range cases {
		p := planExternalFwd(tc.raw, true, false, "Mac Studio", tc.fwd)
		if p.act != tc.act || p.port != tc.port || p.path != tc.path {
			t.Errorf("%q fwd=%v: got act=%v port=%d path=%q, want %v %d %q", tc.raw, tc.fwd, p.act, p.port, p.path, tc.act, tc.port, tc.path)
		}
		if p.act != extOpen && !strings.Contains(p.why, "Mac Studio") {
			t.Errorf("%q fwd=%v: the tooltip names the machine, got %q", tc.raw, tc.fwd, p.why)
		}
	}
	if p := planExternalFwd("http://127.0.0.1:5173/x#frag", true, false, "M", fwdTry); p.frag != "frag" {
		t.Errorf("fragment kept to land on: %q", p.frag)
	}
	missed := planExternalFwd("http://127.0.0.1:5173/", true, false, "M", fwdMissed)
	noName := planExternalFwd("http://127.0.0.1:5173/", true, false, "M", fwdNoName)
	if !strings.Contains(missed.why, "Wi-Fi or tailnet") || !strings.Contains(noName.why, "sign in") {
		t.Errorf("the two misses say different things: %q / %q", missed.why, noName.why)
	}
	// The desktop: its own loopback opens as it is, whatever the state.
	if p := planExternalFwd("http://127.0.0.1:5173/", false, false, "", fwdTry); p.act != extOpen || p.href != "http://127.0.0.1:5173/" {
		t.Errorf("desktop: %+v", p)
	}
}

func TestForwardReachForgetsAMissAfterAMinute(t *testing.T) {
	now := time.Now()
	if (forwardReach{}).state(now) != fwdTry {
		t.Fatal("fresh: try")
	}
	f := forwardReach{missedAt: now}
	if f.state(now.Add(30*time.Second)) != fwdMissed || f.state(now.Add(forwardMissFor)) != fwdTry {
		t.Fatal("a miss holds a minute, then may be tried again")
	}
	f.noName = true
	if f.state(now) != fwdNoName {
		t.Fatal("the machine's refusal is its own reason")
	}
}

type fakeForward struct {
	source.Source
	claim source.ForwardClaim
	err   error
	asked []string
}

func (f *fakeForward) ForwardClaim(_ context.Context, port int, path string) (source.ForwardClaim, error) {
	f.asked = append(f.asked, path)
	return f.claim, f.err
}

func TestForwardPressOpensTheFirstNameThisDeviceReaches(t *testing.T) {
	var opened []string
	var probed []string
	oldOpen, oldProbe := externalOpener, forwardProbe
	defer func() { externalOpener, forwardProbe = oldOpen, oldProbe }()
	externalOpener = func(h string) { opened = append(opened, h) }
	reach := map[string]bool{}
	probeMu := make(chan struct{}, 1)
	probeMu <- struct{}{}
	forwardProbe = func(_ context.Context, origin string) bool {
		<-probeMu
		probed = append(probed, origin)
		ok := reach[origin]
		probeMu <- struct{}{}
		return ok
	}

	lan := "p5173--192-168-2-40.abcd1234-aaaa.d.cookrew.dev"
	tail := "p5173--100-64-0-7.abcd1234-aaaa.d.cookrew.dev"
	mac := &fakeForward{claim: source.ForwardClaim{Names: []string{lan, tail}, Port: 8643, Claim: "/__cookrew/claim?t=abc.def"}}
	updates := make(chan func(), 4)
	s := &Store{src: mac, ctx: context.Background(), PathDesktop: "Mac Studio", update: func(fn func()) { updates <- fn }}
	page := &Card{ID: "b1", Kind: "browser"}
	press := func(raw string) bool { return s.runExternal(s.externalPlanFor(page, raw), page) }
	settle := func() {
		select {
		case fn := <-updates:
			fn()
		case <-time.After(5 * time.Second):
			t.Fatal("the press never settled")
		}
	}

	// Only the tailnet name answers from here: that is the one opened.
	reach["https://"+tail+":8643"] = true // before any press: no probe is out yet
	if !press("http://127.0.0.1:5173/app?q=1#top") {
		t.Fatal("the press is taken")
	}
	if press("http://127.0.0.1:5173/") {
		t.Fatal("a second press while the first is out is not")
	}
	settle()
	if len(opened) != 1 || opened[0] != "https://"+tail+":8643/__cookrew/claim?t=abc.def#top" {
		t.Fatalf("opened %v", opened)
	}
	if len(mac.asked) != 1 || mac.asked[0] != "/app?q=1" {
		t.Fatalf("the claim lands on the path: %v", mac.asked)
	}
	// The press opened on the first answer; the other ping may still be out.
	// Let it land before counting the next round's.
	for deadline := time.Now().Add(5 * time.Second); ; {
		<-probeMu
		n := len(probed)
		if n >= 2 {
			probed = nil
		}
		probeMu <- struct{}{}
		if n >= 2 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("the first press's pings never all landed: %d", n)
		}
		time.Sleep(5 * time.Millisecond)
	}

	// None answers: nothing opens, and the button goes dead saying why.
	<-probeMu
	reach = map[string]bool{}
	probeMu <- struct{}{}
	if !press("http://127.0.0.1:5173/") {
		t.Fatal("press")
	}
	settle()
	<-probeMu
	if len(probed) != 2 {
		t.Fatalf("every name pinged before giving up: %v", probed)
	}
	probeMu <- struct{}{}
	if len(opened) != 1 {
		t.Fatalf("opened on a miss: %v", opened)
	}
	if p := s.externalPlanFor(page, "http://127.0.0.1:5173/"); p.act != extOff || !strings.Contains(p.why, "Wi-Fi or tailnet") {
		t.Fatalf("after a miss: %+v", p)
	}

	// The machine will not mint (older Cookrew, no account): its own reason.
	s.fwd = forwardReach{}
	mac.err = errors.New("409")
	press("http://127.0.0.1:5173/")
	settle()
	if p := s.externalPlanFor(page, "http://127.0.0.1:5173/"); p.act != extOff || !strings.Contains(p.why, "sign in") {
		t.Fatalf("after a refusal: %+v", p)
	}
	if len(opened) != 1 {
		t.Fatalf("opened on a refusal: %v", opened)
	}
}

func TestForwardHrefRefusesAClaimThatIsNotAPath(t *testing.T) {
	oldProbe := forwardProbe
	defer func() { forwardProbe = oldProbe }()
	forwardProbe = func(context.Context, string) bool { return true }
	for _, claim := range []string{"https://evil.example/x", "", "//evil.example"} {
		mac := &fakeForward{claim: source.ForwardClaim{Names: []string{"p5173--1-2-3-4.abcd1234-aaaa.d.cookrew.dev"}, Port: 8643, Claim: claim}}
		href, err := forwardHref(context.Background(), mac, externalPlan{port: 5173, path: "/"})
		if err == nil && !strings.HasPrefix(strings.TrimPrefix(href, "https://p5173--1-2-3-4.abcd1234-aaaa.d.cookrew.dev:8643"), "/__") {
			t.Errorf("claim %q opened %q", claim, href)
		}
	}
}
