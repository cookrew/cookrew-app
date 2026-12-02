package console

import (
	"encoding/json"
	"math/rand"
	"strings"
	"testing"
)

// routeJSON is a Route as console-route.ts writes one.
func routeJSON(r Route) json.RawMessage {
	if r.Kind == "auth-complete" {
		m := map[string]any{"kind": r.Kind, "code": nil, "state": nil, "error": nil}
		if r.HasCode {
			m["code"] = r.Code
		}
		if r.HasState {
			m["state"] = r.State
		}
		if r.HasError {
			m["error"] = r.Error
		}
		return asJSON(m)
	}
	if r.Kind == "devices" && r.SelectedSandbox != "" {
		return asJSON(map[string]any{"kind": r.Kind, "selectedSandbox": r.SelectedSandbox})
	}
	if r.Kind != "machine" {
		return asJSON(map[string]any{"kind": r.Kind})
	}
	m := map[string]any{"kind": r.Kind, "machine": r.Machine, "workspace": nil, "agent": nil, "side": r.Side}
	if r.Workspace != "" {
		m["workspace"] = r.Workspace
	}
	if r.Agent != "" {
		m["agent"] = r.Agent
	}
	if r.Full {
		m["full"] = true
	}
	if r.Item != "" {
		m["item"] = r.Item
	}
	return asJSON(m)
}

func randomPath(r *rand.Rand) (string, string) {
	id := pick(r, someIDs...)
	ws, ag := pick(r, "w1", "ab_C-9", rstr(r, 3), ""), pick(r, "x", "agent-1", rstr(r, 2), "")
	path := pick(r,
		"/d/"+id, "/d/"+id+"/", "/d/"+id+"/w/"+ws, "/d/"+id+"/w/"+ws+"/a/"+ag, "/d/"+id+"/x/"+ws,
		"/auth/complete", "/auth/complete/", "//auth//complete", "/", "", "/"+rstr(r, 6),
		"/invite", "/invite/", "/invite/"+rstr(r, 8), "//invite//"+rstr(r, 4), "/invite/a/b", "/INVITE")
	search := pick(r, "", "?full=1", "?full=0", "?side=items", "?side=items&item="+pick(r, "i1", rstr(r, 3)),
		"?code="+rstr(r, 4)+"&state="+rstr(r, 4), "?error=cancelled&state=s", "?code=&state", "?"+rstr(r, 8), rstr(r, 6),
		"?sandbox="+id, "?sandbox="+strings.ToUpper(id), "?sandbox=", "?sandbox="+rstr(r, 5), "?x=1&sandbox="+id, "?sandbox="+id+"&sandbox=x")
	return path, search
}

// asBrowserSays percent-encodes what is not ASCII: location.search is never raw (URL parsing encodes it).
func asBrowserSays(s string) string {
	out := make([]byte, 0, len(s))
	for i := 0; i < len(s); i++ {
		if c := s[i]; c >= 0x80 || c < 0x20 || c == ' ' || c == '"' {
			out = append(out, '%', "0123456789ABCDEF"[c>>4], "0123456789ABCDEF"[c&15])
		} else {
			out = append(out, c)
		}
	}
	return string(out)
}

func TestRouteOracle(t *testing.T) {
	o := newOracle(t)
	r := rand.New(rand.NewSource(3))
	diffs := 0
	for i := 0; i < 4000 && diffs < 10; i++ {
		path, search := randomPath(r)
		path, search = asBrowserSays(path), asBrowserSays(search)
		got := ParseRoute(path, search)
		want := o.ask("parseRoute", path, search)
		if !same(routeJSON(got), want) {
			diffs++
			t.Errorf("ParseRoute(%q, %q) = %s, TS %s", path, search, routeJSON(got), want)
			continue
		}
		if got.Kind == "auth-complete" {
			continue
		}
		if p := o.ask("routePath", json.RawMessage(want)); !same(asJSON(got.Path()), p) {
			diffs++
			t.Errorf("Path(%s) = %q, TS %s", want, got.Path(), p)
		}
		if p := o.ask("routeOut", json.RawMessage(want)); !same(routeJSON(got.Out()), p) {
			diffs++
			t.Errorf("Out(%s) = %s, TS %s", want, routeJSON(got.Out()), p)
		}
	}
}

func TestStringsOracle(t *testing.T) {
	o := newOracle(t)
	r := rand.New(rand.NewSource(5))
	uas := []string{"Mozilla/5.0 (iPad; CPU OS 17_0) Safari/604.1", "Mozilla/5.0 (iPhone) Safari/", "Mozilla/5.0 (Linux; Android 14) Chrome/131",
		"Mozilla/5.0 (Windows NT 10.0) Chrome/131 Edg/131", "Mozilla/5.0 (X11; Linux x86_64; rv:133) Firefox/133", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) Safari/605"}
	diffs := 0
	check := func(what string, got any, want json.RawMessage) {
		if !same(asJSON(got), want) && diffs < 15 {
			diffs++
			t.Errorf("%s = %s, TS %s", what, asJSON(got), want)
		}
	}
	for i := 0; i < 2500; i++ {
		p := pick(r, "/", "/d/x", "//evil", "/auth/complete", "/"+rstr(r, 5), rstr(r, 5), "/a b", "/a\\b")
		check("SafeReturn("+p+")", SafeReturn(p), o.ask("safeReturn", p))
		ua := pick(r, append(uas, rstr(r, 6))...)
		check("DeviceNameOf("+ua+")", DeviceNameOf(ua), o.ask("deviceName", ua))
		check("DeviceKindOf("+ua+")", DeviceKindOf(ua), o.ask("deviceKind", ua))
		route := pick(r, "api/fleet", "api/fleet/gauges?x=1", "~seal/up?s=1", "api/../x", "api/%2e%2e", "API/x", "api/./x", "other", rstr(r, 5), "api/"+rstr(r, 4))
		check("IsRelayedRoute("+route+")", IsRelayedRoute(route), o.ask("relayed", route))
		id := pick(r, someIDs...)
		want := o.ask("fromHeaders", id, route)
		got := any(RelayPathFromHeaders(id, route))
		if got == "" {
			got = nil
		}
		check("RelayPathFromHeaders("+id+", "+route+")", got, want)
		ver := pick(r, "0.6.0", "0.5.99", "0.6.0-beta.1", "1.0.0", "0.10.2", "v0.6.0", "0.6", rstr(r, 3))
		check("MachineOutdated("+ver+")", MachineOutdated(&ver), o.ask("outdated", ver))
		name, os := rstr(r, 4), pick(r, "darwin", "win32", "linux", "")
		check("SignedOutWords", SignedOutWords(name, os), o.ask("signedOut", name, os))
		u, d, n := rstr(r, 3), pick(r, someIDs...), rstr(r, 3)
		check("RenewMessage", RenewMessage(u, d, n), o.ask("renew", u, d, n))
		check("PairTranscript", PairTranscript(d, u, n, name), o.ask("pair", d, u, n, name))
		req, aud := pick(r, "req-1", rstr(r, 2)), pick(r, "", "https://auth.cookrew.dev")
		tr := pick(r, AuthTranscriptContext+"\npurpose:"+AuthTranscriptPurpose+"\ntransaction:"+req+"\naudience:https://auth.cookrew.dev\ndevice:"+d,
			AuthTranscriptContext+"\npurpose:x\ntransaction:"+req, rstr(r, 5), AuthTranscriptContext+"\npurpose:"+AuthTranscriptPurpose+"\ntransaction:"+req)
		check("IsAuthTranscript", IsAuthTranscript(tr, req, aud, d), o.ask("transcript", tr, req, aud, d))
	}
}

func TestConfigOracle(t *testing.T) {
	o := newOracle(t)
	r := rand.New(rand.NewSource(7))
	origins := []string{"https://api.cookrew.dev", "https://api.cookrew.dev/", "https://API.cookrew.dev:443", "http://127.0.0.1:8787", "http://localhost:3000",
		"http://x.localhost", "http://example.com", "https://a.b/path", "https://a.b?q", "https://u@a.b", "https://a.b#f", "ftp://a.b", "", "https://[::1]:8443", "https://中文.dev"}
	for i := 0; i < 1500; i++ {
		metas := map[string]string{"cookrew-mode": pick(r, "console", "console", "app")}
		metas["cookrew-api"] = pick(r, origins...)
		metas["cookrew-auth"] = pick(r, origins...)
		if r.Intn(2) == 0 {
			metas["cookrew-relays"] = pick(r, origins...) + "," + pick(r, origins...) + " , " + pick(r, origins...)
		}
		c := ReadConfig(func(n string) string { return metas[n] })
		var got any
		if c != nil {
			relays := c.RelayOrigins
			if relays == nil {
				relays = []string{}
			}
			got = map[string]any{"api": c.APIOrigin, "auth": c.AuthOrigin, "relays": relays}
		}
		if want := o.ask("config", metas); !same(asJSON(got), want) {
			t.Fatalf("ReadConfig(%v) = %s, TS %s", metas, asJSON(got), want)
		}
	}
}
