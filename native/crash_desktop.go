//go:build !js

package main

import (
	"context"
	_ "embed"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"unicode/utf8"

	"github.com/cookrew/cookrew-app/native/app"
	"github.com/cookrew/cookrew-app/native/core/crash"
	"github.com/cookrew/cookrew-app/native/core/daemon"
)

// THE DESKTOP'S CRASH REPORTS (core/crash): armed as the daemon is chosen, so
// the folder is that daemon's <COOKREW_HOME>/crash-reports — the same one it
// writes its own reports to — and shown in the Go view's sheet
// (app/crash_sheet.go). Sent only when the person says so, to the build's DSN.

// crash.json is the build's report server: {"dsn": "https://<key>@<host>/<project>"}.
// Empty keeps every report on this machine. COOKREW_CRASH_DSN overrides it, empty included.
//
//go:embed crash.json
var crashConfig []byte

func crashDSN() string {
	if v, ok := os.LookupEnv("COOKREW_CRASH_DSN"); ok {
		return strings.TrimSpace(v)
	}
	var c struct {
		DSN string `json:"dsn"`
	}
	json.Unmarshal(crashConfig, &c)
	return strings.TrimSpace(c.DSN)
}

type crashDesk struct {
	capt *crash.Capturer
	tail *crash.Tail
	// errTail is the daemon's stderr alone: a refusal's own words (refusalOf).
	errTail  *crash.Tail
	dsn      string
	stopping atomic.Bool
	notify   atomic.Pointer[func()]
}

// refusalLines and refusalChars bound what a refusal says in the window: the
// last lines of the daemon's stderr, a sentence or two, never a page.
const (
	refusalLines = 6
	refusalChars = 1200
)

var deskCrash *crashDesk

// cookrewHomeOf is where the daemon these options launch keeps its state:
// COOKREW_HOME if they set one, else <HOME>/.cookrew (their HOME when the
// environment is their own, as Isolated's is).
func cookrewHomeOf(opts daemon.Options) string {
	home := ""
	for _, kv := range opts.Env {
		if v, ok := strings.CutPrefix(kv, "COOKREW_HOME="); ok && v != "" {
			return v
		}
		if v, ok := strings.CutPrefix(kv, "HOME="); ok && opts.Clean {
			home = v
		}
	}
	if !opts.Clean {
		if root := os.Getenv("COOKREW_HOME"); root != "" {
			return root
		}
	}
	if home == "" {
		home, _ = os.UserHomeDir()
	}
	return filepath.Join(home, ".cookrew")
}

// armCrashes is called once the daemon's options are known: last run's crash
// becomes a report, this run is watched, and the daemon's log is kept (last 200 lines).
func armCrashes(opts *daemon.Options) {
	home, _ := os.UserHomeDir()
	d := &crashDesk{
		capt:    &crash.Capturer{Store: &crash.Store{Dir: filepath.Join(cookrewHomeOf(*opts), crash.DirName)}, Home: home, Version: appVersion(), Shell: "mygo"},
		tail:    &crash.Tail{},
		errTail: &crash.Tail{Lines: refusalLines},
		dsn:     crashDSN(),
	}
	out, errOut := opts.Stdout, opts.Stderr
	if out == nil {
		out = os.Stdout
	}
	if errOut == nil {
		errOut = os.Stderr
	}
	opts.Stdout, opts.Stderr = io.MultiWriter(out, d.tail), io.MultiWriter(errOut, d.tail, d.errTail)
	d.capt.Arm()
	deskCrash = d
}

// refusalOf says whether the daemon declined to start (exit daemon.ExitRefused:
// src/main/daemon/exit-refused.ts · EXIT_REFUSED) rather than died, and why, in
// its own words: the last of its stderr. A refusal is no crash, so no report
// and no sheet asking to send one (watchDaemonDeath); the window says why
// instead (connect_desktop.go · watchDaemon). c nil: refused, without words.
//
// Crash issue #141 (2026-12-05): cookrewd's self-host guard refused a start
// (then with exit 1), and the app filed it as "cookrewd quit unexpectedly".
func refusalOf(c *crashDesk, d *daemon.Daemon) (words string, refused bool) {
	if code, sig := d.ExitStatus(); code != daemon.ExitRefused || sig != "" {
		return "", false
	}
	if c != nil && c.errTail != nil {
		words = lastWords(c.errTail.String())
	}
	return words, true
}

// lastWords is the end of what was said, blank lines out: at most
// refusalChars, cut where a character starts.
func lastWords(text string) string {
	var said []string
	for _, line := range strings.Split(text, "\n") {
		if line = strings.TrimRight(line, " \t\r"); strings.TrimSpace(line) != "" {
			said = append(said, line)
		}
	}
	out := strings.Join(said, "\n")
	if len(out) > refusalChars {
		cut := len(out) - refusalChars
		for cut < len(out) && !utf8.RuneStart(out[cut]) {
			cut++
		}
		out = "…" + out[cut:]
	}
	return strings.TrimSpace(out)
}

// watchDaemonDeath writes the report of a daemon that ended on its own and
// tells the view (the sheet comes up then, not at the next start). A refusal
// to start is no crash: no report (refusalOf).
func watchDaemonDeath(d *daemon.Daemon, relaunching func() bool) {
	c := deskCrash
	if c == nil {
		return
	}
	go func() {
		<-d.Exited()
		code, sig := d.ExitStatus()
		c.capt.Note("daemon_exited", map[string]any{"code": code, "signal": strings.ReplaceAll(sig, " ", "-")})
		if c.stopping.Load() || relaunching() {
			return
		}
		if code == 0 && sig == "" {
			return
		}
		// It declined to start: no crash, so no report and no sheet asking to send
		// one. The window says why, in its words (connect_desktop.go · watchDaemon).
		if _, refused := refusalOf(c, d); refused {
			return
		}
		c.capt.DaemonExit(d.Pid(), code, sig, c.tail.String())
		if fn := c.notify.Load(); fn != nil {
			(*fn)()
		}
	}()
}

// crashStopping: the app is quitting, so the daemon's end is expected.
func crashStopping() {
	if deskCrash != nil {
		deskCrash.stopping.Store(true)
	}
	crashNote("quit", nil)
}

// crashNote is one of the app's own steps on its crash trail (core/crash ·
// Note): a name on its list, and only that name's fields. Nothing else of what
// happened goes in — a link is its scheme, a power event its name.
func crashNote(event string, data map[string]any) {
	if deskCrash != nil {
		deskCrash.capt.Note(event, data)
	}
}

// linkScheme is a link as the crash trail keeps it: which of this app's schemes, or "other".
func linkScheme(link string) string {
	scheme, _, _ := strings.Cut(link, ":")
	for _, s := range urlSchemes {
		if strings.EqualFold(scheme, s) {
			return s
		}
	}
	return "other"
}

// onCrashFound runs fn when a report has just been written (the daemon died).
func onCrashFound(fn func()) {
	if deskCrash != nil {
		deskCrash.notify.Store(&fn)
	}
}

// crashRecover is main's deferred: a panic main sees is written, then goes on
// (the runtime's own output follows it to the folder: Capturer.Arm).
func crashRecover() {
	if v := recover(); v != nil {
		if deskCrash != nil {
			deskCrash.capt.Recover(v)
		}
		panic(v)
	}
}

// crashDisarm is a normal quit.
func crashDisarm() {
	if deskCrash != nil {
		deskCrash.capt.Disarm()
	}
}

func crashReports() app.CrashReports {
	if deskCrash == nil {
		return nil
	}
	return deskReports{deskCrash}
}

// deskReports is the sheet's view of the folder.
type deskReports struct{ d *crashDesk }

func (r deskReports) Pending() []app.CrashItem {
	var out []app.CrashItem
	for _, p := range r.d.capt.Store.Pending() {
		out = append(out, app.CrashItem{ID: p.ID, Kind: p.Kind})
	}
	return out
}

func (r deskReports) Preview(id, words string) string {
	rep, err := r.d.capt.Store.Load(id)
	if err != nil {
		return "The report could not be read: " + err.Error()
	}
	return crash.Prepare(rep, words, r.d.capt.Home).Preview()
}

func (r deskReports) Send(ctx context.Context, id, words string) error {
	dsn, err := crash.ParseDSN(r.d.dsn)
	if err != nil {
		return err
	}
	rep, err := r.d.capt.Store.Load(id)
	if err != nil {
		return err
	}
	if err := crash.Send(ctx, nil, dsn, id, crash.Prepare(rep, words, r.d.capt.Home), r.d.capt.Version); err != nil {
		return err
	}
	return r.d.capt.Store.MarkSent(id)
}

func (r deskReports) Discard(id string) { r.d.capt.Store.Discard(id) }

func (r deskReports) NewUserReport() (string, error) {
	if id := r.d.capt.UserReport(); id != "" {
		return id, nil
	}
	return "", crash.ErrNoReport
}

func (r deskReports) Mode() string        { return string(r.d.capt.Store.Mode()) }
func (r deskReports) SetMode(mode string) { r.d.capt.Store.SetMode(crash.Mode(mode)) }

func (r deskReports) CanSend() bool {
	_, err := crash.ParseDSN(r.d.dsn)
	return err == nil
}
