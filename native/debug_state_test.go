//go:build !js

package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/app"
)

// /debug/state answers the release smoke and nothing else: GET only, the
// loopback Host it listens on, no browser page (Origin), one path.
func TestDebugStateOnlyAnswersTheSmoke(t *testing.T) {
	answered := 0
	h := debugHandler(9333, "0.7.0", func(time.Duration) (app.DebugState, *debugWindow, bool) {
		answered++
		return app.DebugState{Screen: "app", Machines: 2}, &debugWindow{Visible: true}, true
	})
	ask := func(method, host, path, origin string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, "http://"+host+path, nil)
		r.Host = host
		if origin != "" {
			r.Header.Set("Origin", origin)
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w
	}
	for _, c := range []struct {
		method, host, path, origin string
		code                       int
	}{
		{"GET", "127.0.0.1:9333", "/debug/state", "", 200},
		{"GET", "localhost:9333", "/debug/state", "", 200},
		{"GET", "evil.example:9333", "/debug/state", "", 403},
		{"GET", "127.0.0.1:9333", "/debug/state", "https://evil.example", 403},
		{"POST", "127.0.0.1:9333", "/debug/state", "", 405},
		{"GET", "127.0.0.1:9333", "/json/version", "", 404},
	} {
		if got := ask(c.method, c.host, c.path, c.origin).Code; got != c.code {
			t.Errorf("%s %s%s origin %q: %d, want %d", c.method, c.host, c.path, c.origin, got, c.code)
		}
	}
	if answered != 2 {
		t.Fatalf("the window was asked %d times, want only for the two allowed reads", answered)
	}
	var a map[string]any
	if err := json.Unmarshal(ask("GET", "127.0.0.1:9333", "/debug/state", "").Body.Bytes(), &a); err != nil {
		t.Fatal(err)
	}
	if a["shell"] != "mygo" || a["version"] != "0.7.0" || a["ui"] != "ok" || a["screen"] != "app" || a["window"].(map[string]any)["visible"] != true {
		t.Fatalf("answer %v", a)
	}
}

// /debug/memory and /debug/pprof/heap say where the app's memory went (12-07: the
// app sat at a 2.0-2.4 GB footprint, 1.7 GB of it untagged, and nothing could say
// what it was). Same guards as /debug/state; the window is never asked.
func TestDebugMemoryAndHeapProfile(t *testing.T) {
	asked := 0
	h := debugHandler(9333, "0.7.0", func(time.Duration) (app.DebugState, *debugWindow, bool) { asked++; return app.DebugState{}, nil, true })
	get := func(path, origin string) *httptest.ResponseRecorder {
		r := httptest.NewRequest("GET", "http://127.0.0.1:9333"+path, nil)
		r.Host = "127.0.0.1:9333"
		if origin != "" {
			r.Header.Set("Origin", origin)
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w
	}
	w := get("/debug/memory", "")
	var m map[string]float64
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &m) != nil || m["heapInuseMB"] <= 0 || m["sysMB"] < m["heapInuseMB"] || m["goroutines"] < 1 {
		t.Fatalf("/debug/memory: %d %s", w.Code, w.Body.String())
	}
	if w = get("/debug/pprof/heap", ""); w.Code != 200 || w.Body.Len() < 20 || w.Body.Bytes()[0] != 0x1f {
		t.Fatalf("/debug/pprof/heap: %d, %d bytes (want a gzipped profile)", w.Code, w.Body.Len())
	}
	if get("/debug/memory", "https://evil.example").Code != 403 || get("/debug/pprof/heap", "https://evil.example").Code != 403 {
		t.Fatal("a browser page reached the memory endpoints")
	}
	if get("/debug/pprof/goroutine", "").Code != 404 {
		t.Fatal("only the heap profile is served")
	}
	if asked != 0 {
		t.Fatalf("the window was asked %d times for a memory read", asked)
	}
}

// A window that does not answer reads unresponsive, not ok.
func TestDebugStateSaysUnresponsive(t *testing.T) {
	h := debugHandler(9333, "0.7.0", func(time.Duration) (app.DebugState, *debugWindow, bool) { return app.DebugState{}, nil, false })
	r := httptest.NewRequest("GET", "http://127.0.0.1:9333/debug/state", nil)
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	var a map[string]any
	json.Unmarshal(w.Body.Bytes(), &a)
	if w.Code != http.StatusOK || a["ui"] != "unresponsive" || a["screen"] != nil {
		t.Fatalf("%d %v", w.Code, a)
	}
}

// The version comes from the bundle's Info.plist, and only Cookrew's own package.json.
func TestAppVersionSources(t *testing.T) {
	dir := t.TempDir()
	plist := filepath.Join(dir, "Info.plist")
	os.WriteFile(plist, []byte("<plist><dict><key>CFBundleShortVersionString</key>\n\t<string>0.7.0-preview.202612020700</string></dict></plist>"), 0o644)
	if v := plistVersion(plist); v != "0.7.0-preview.202612020700" {
		t.Fatalf("plist %q", v)
	}
	pkg := filepath.Join(dir, "package.json")
	os.WriteFile(pkg, []byte(`{"name":"other","version":"9.9.9"}`), 0o644)
	if v := packageVersion(pkg); v != "" {
		t.Fatalf("another package's version taken: %q", v)
	}
	os.WriteFile(pkg, []byte(`{"name":"cookrew","version":"0.7.0"}`), 0o644)
	if v := packageVersion(pkg); v != "0.7.0" {
		t.Fatalf("package %q", v)
	}
}
