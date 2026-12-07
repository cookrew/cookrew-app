//go:build !js

package main

import (
	"encoding/json"
	"flag"
	"log"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"runtime/pprof"
	"strconv"
	"strings"
	"time"

	"github.com/cookrew/cookrew-app/native/app"
	"github.com/cookrew/cookrew-app/native/core/daemon"
	"github.com/egoist/mygo"
)

// THE RELEASE SMOKE'S WINDOW (publish profile cookrew__cookrew-app.d/mac.sh).
//
// The Electron app was asked over CDP (--remote-debugging-port=9333): its user
// agent said the running version, its DOM whether the window was on the crash
// panel. This app has no CDP. It takes the same flag, so the profile launches
// both builds alike, and answers one read-only question on that port, on the
// loopback only: GET /debug/state (and /debug/memory, /debug/pprof/heap).
//
//	{"app":"Cookrew","shell":"mygo","version":"0.6.110","pid":123,
//	 "ui":"ok","window":{"visible":true,"minimized":false},
//	 "screen":"app","machines":3}
//
// ui is "unresponsive" when the window's goroutine did not answer in 3 s.
// Without the flag nothing listens. Nothing here changes anything.
var debugPortFlag = flag.Int("remote-debugging-port", 0, "serve GET /debug/state on 127.0.0.1:<port> (the release smoke); 0: off")

// buildVersion is set by the packaging (-ldflags "-X main.buildVersion=x.y.z").
var buildVersion string

type debugWindow struct {
	Visible   bool `json:"visible"`
	Minimized bool `json:"minimized"`
}

type debugAnswer struct {
	App     string `json:"app"`
	Shell   string `json:"shell"`
	Version string `json:"version"`
	PID     int    `json:"pid"`
	Exe     string `json:"exe"`
	UI      string `json:"ui"`
	app.DebugState
	Window *debugWindow `json:"window,omitempty"`
}

// debugSample asks the window for its state; ok false: it did not answer in time.
type debugSample func(timeout time.Duration) (app.DebugState, *debugWindow, bool)

// startDebug serves /debug/state while the app runs, when the flag asks for it.
func startDebug(getWin func() *mygo.Window, store *app.Store) {
	port := *debugPortFlag
	if port <= 0 {
		return
	}
	sample := func(timeout time.Duration) (app.DebugState, *debugWindow, bool) {
		type got struct {
			st app.DebugState
			w  debugWindow
		}
		ch := make(chan got, 1)
		win := getWin()
		win.Update(func() {
			ch <- got{store.DebugState(), debugWindow{Visible: win.IsVisible(), Minimized: win.IsMinimized()}}
		})
		select {
		case g := <-ch:
			return g.st, &g.w, true
		case <-time.After(timeout):
			return app.DebugState{}, nil, false
		}
	}
	ln, err := net.Listen("tcp", net.JoinHostPort("127.0.0.1", strconv.Itoa(port)))
	if err != nil {
		log.Printf("[cookrew] debug state not served: %v", err)
		return
	}
	srv := &http.Server{Handler: debugHandler(port, appVersion(), sample), ReadHeaderTimeout: 5 * time.Second}
	go func() { _ = srv.Serve(ln) }()
}

// debugHandler answers GET /debug/state to this machine's own tools only: the
// Host must be the loopback address it listens on (no DNS rebinding) and a
// request a browser page makes (it carries an Origin) is refused.
func debugHandler(port int, version string, sample debugSample) http.Handler {
	hosts := map[string]bool{}
	for _, h := range []string{"127.0.0.1", "localhost"} {
		hosts[net.JoinHostPort(h, strconv.Itoa(port))] = true
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case !hosts[r.Host] || r.Header.Get("Origin") != "":
			http.Error(w, "forbidden", http.StatusForbidden)
			return
		case r.Method != http.MethodGet && r.Method != http.MethodHead:
			w.Header().Set("Allow", "GET, HEAD")
			http.Error(w, "read only", http.StatusMethodNotAllowed)
			return
		case r.URL.Path == "/debug/memory":
			writeMemory(w)
			return
		case r.URL.Path == "/debug/pprof/heap":
			w.Header().Set("Content-Type", "application/octet-stream")
			w.Header().Set("Cache-Control", "no-store")
			_ = pprof.Lookup("heap").WriteTo(w, 0)
			return
		case r.URL.Path != "/debug/state":
			http.NotFound(w, r)
			return
		}
		exe, _ := os.Executable()
		a := debugAnswer{App: "Cookrew", Shell: "mygo", Version: version, PID: os.Getpid(), Exe: exe, UI: "unresponsive"}
		if st, win, ok := sample(3 * time.Second); ok {
			a.UI, a.DebugState, a.Window = "ok", st, win
		}
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Cache-Control", "no-store")
		_ = json.NewEncoder(w).Encode(a)
	})
}

// writeMemory answers GET /debug/memory: where the Go runtime's memory is, in MB.
// The app's footprint sat at 2.0-2.4 GB (12-07) with 1.7 GB untagged and no way to
// tell Go heap from bitmaps; this and /debug/pprof/heap (function names and sizes
// only, no data) say which. Read only, the same loopback guards as /debug/state.
func writeMemory(w http.ResponseWriter) {
	var m runtime.MemStats
	runtime.ReadMemStats(&m)
	mb := func(b uint64) float64 { return float64(b*10/(1<<20)) / 10 }
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	_ = json.NewEncoder(w).Encode(map[string]float64{
		"sysMB":          mb(m.Sys),
		"heapAllocMB":    mb(m.HeapAlloc),
		"heapInuseMB":    mb(m.HeapInuse),
		"heapIdleMB":     mb(m.HeapIdle),
		"heapReleasedMB": mb(m.HeapReleased),
		"stackInuseMB":   mb(m.StackInuse),
		"nextGCMB":       mb(m.NextGC),
		"numGC":          float64(m.NumGC),
		"goroutines":     float64(runtime.NumGoroutine()),
	})
}

// packagedVersion is the version a packaging gave this build: -ldflags, else
// the bundle's Info.plist. "" for a source build (crash_desktop.go · crashSendDSN
// sends nothing from one).
func packagedVersion() string {
	if buildVersion != "" {
		return buildVersion
	}
	exe, _ := os.Executable()
	if exe == "" {
		return ""
	}
	if real, err := filepath.EvalSymlinks(exe); err == nil {
		exe = real
	}
	if runtime.GOOS == "darwin" {
		return plistVersion(filepath.Join(filepath.Dir(exe), "..", "Info.plist"))
	}
	// Windows and Linux: the shipped folder's app (resources/app/package.json, which the graft
	// holds to the build's version), found as the daemon is (core/daemon · BundleOf). A walk up
	// from the exe never reaches it: it is below the exe's folder, not above.
	return folderVersion(exe)
}

// folderVersion is the version of the shipped folder exe runs from (Windows, Linux): its
// app's package.json, "" when exe is in no such folder.
func folderVersion(exe string) string {
	if b, ok := daemon.BundleOf(exe); ok && !strings.HasSuffix(b.Root, ".asar") {
		return packageVersion(filepath.Join(b.Root, "package.json"))
	}
	return ""
}

// appVersion is the build's version: the packaging's, else the bundle's
// Info.plist (Contents/MacOS/<exe> → Contents/Info.plist), else the
// repository's package.json for a source build.
func appVersion() string {
	if v := packagedVersion(); v != "" {
		return v
	}
	exe, _ := os.Executable()
	if exe != "" {
		if real, err := filepath.EvalSymlinks(exe); err == nil {
			exe = real
		}
	}
	wd, _ := os.Getwd()
	for _, start := range []string{filepath.Dir(exe), wd} {
		for dir := start; filepath.IsAbs(dir); dir = filepath.Dir(dir) {
			if v := packageVersion(filepath.Join(dir, "package.json")); v != "" {
				return v
			}
			if filepath.Dir(dir) == dir {
				break
			}
		}
	}
	return ""
}

var plistShortVersion = regexp.MustCompile(`<key>CFBundleShortVersionString</key>\s*<string>([^<]+)</string>`)

func plistVersion(path string) string {
	b, err := os.ReadFile(path)
	if err != nil {
		return ""
	}
	// A binary plist is read by the system's own tool.
	if strings.HasPrefix(string(b), "bplist") {
		out, err := exec.Command("/usr/bin/plutil", "-extract", "CFBundleShortVersionString", "raw", "-o", "-", path).Output()
		if err != nil {
			return ""
		}
		return strings.TrimSpace(string(out))
	}
	if m := plistShortVersion.FindSubmatch(b); m != nil {
		return strings.TrimSpace(string(m[1]))
	}
	return ""
}

// packageVersion is the version of Cookrew's own package.json (name "cookrew"), not any other.
func packageVersion(path string) string {
	b, err := os.ReadFile(path)
	if err != nil {
		return ""
	}
	var p struct{ Name, Version string }
	if json.Unmarshal(b, &p) != nil || p.Name != "cookrew" {
		return ""
	}
	return p.Version
}
