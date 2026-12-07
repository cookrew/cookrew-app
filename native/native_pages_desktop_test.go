//go:build !js

package main

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/app"
	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo"
)

func TestACardCookieRoundTripsThroughTheWebViewsSession(t *testing.T) {
	in := source.CardCookie{Name: "sid", Value: "v", Domain: "example.com", Path: "/", Expires: 1893456000, HTTPOnly: true, Secure: true, SameSite: "Lax"}
	m := toMygoCookie(in)
	if m.SameSite != mygo.CookieSameSiteLax || m.Expires.Unix() != 1893456000 || m.Domain != "example.com" {
		t.Fatalf("to the session: %+v", m)
	}
	if out := fromMygoCookie(m); out != in {
		t.Fatalf("back: %+v, want %+v", out, in)
	}
	session := fromMygoCookie(mygo.Cookie{Name: "s", Value: "1", Domain: ".example.com"})
	if session.Expires != 0 || session.Path != "/" || session.SameSite != "" {
		t.Fatalf("a session cookie: %+v", session)
	}
}

// Only what the web view changed goes back: a cookie it holds as Chrome gave
// it never overwrites a newer one Chrome got since.
func TestOnlyTheWebViewsOwnChangesGoBack(t *testing.T) {
	synced := map[string]string{
		cookieKey(source.CardCookie{Name: "sid", Domain: "example.com", Path: "/"}):   "from-chrome",
		cookieKey(source.CardCookie{Name: "pref", Domain: ".example.com", Path: "/"}): "1",
	}
	list := []source.CardCookie{
		{Name: "sid", Value: "from-chrome", Domain: "example.com", Path: "/"},
		{Name: "pref", Value: "2", Domain: ".example.com", Path: "/"},
		{Name: "login", Value: "new", Domain: "example.com", Path: "/", Expires: float64(time.Unix(1893456000, 0).Unix())},
	}
	var names []string
	for _, c := range changedCookies(list, synced) {
		names = append(names, c.Name+"="+c.Value)
	}
	if strings.Join(names, ",") != "pref=2,login=new" {
		t.Fatalf("sent back: %v", names)
	}
}

func TestTheRowsAreReadFromTheMeasurement(t *testing.T) {
	var raw any
	json.Unmarshal([]byte(`{"w":800,"h":600,"rects":{"line:L5":[10,20,300,30,140,35],"bad":[1,2,3,4]}}`), &raw)
	rects, vw, vh := measured(raw)
	if vw != 800 || vh != 600 || len(rects) != 1 || rects["line:L5"] != (app.NativeRect{X: 10, Y: 20, W: 300, H: 30, PX: 140, PY: 35}) {
		t.Fatalf("%v %v %v", rects, vw, vh)
	}
	if r, w, h := measured(nil); len(r) != 0 || w != 0 || h != 0 {
		t.Fatal("no answer, no rows")
	}
	// The labels go into the script as JSON: a quote in a task cannot end the string.
	if s := measureScript([]string{`L2 · Say "hi"</script>`}); !strings.HasPrefix(s, `const want = ["L2 · Say \"hi\"\u003c/script\u003e"];`) || !strings.Contains(s, "data-line") {
		t.Fatalf("script: %s", s)
	}
}

func TestTheWebViewIsOnByDefaultOnAMacAndCanBeTurnedOff(t *testing.T) {
	t.Setenv("COOKREW_NATIVE_BROWSER", "0")
	if nativeEnabled() {
		t.Fatal("=0 is off")
	}
	t.Setenv("COOKREW_NATIVE_BROWSER", "1")
	if !nativeEnabled() {
		t.Fatal("=1 is on")
	}
}

// A card's file is loaded with loadFileURL, by its path on this machine.
func TestACardsFileIsLoadedByItsPath(t *testing.T) {
	for raw, want := range map[string]string{
		"file:///Users/me/work/outputs/report.html": "/Users/me/work/outputs/report.html",
		"file:///tmp/a%20b.html#part":               "/tmp/a b.html",
		"file://localhost/tmp/a.html?x=1":           "/tmp/a.html",
	} {
		if got, ok := localFile(raw); !ok || got != want {
			t.Errorf("%s: %q %v, want %q", raw, got, ok, want)
		}
	}
	for _, raw := range []string{"https://example.com/a.html", "http://127.0.0.1:5410/d/x", "file:///", "file://otherhost/a.html", "about:blank", "%%"} {
		if got, ok := localFile(raw); ok {
			t.Errorf("%s is no file of this machine, got %q", raw, got)
		}
	}
}
