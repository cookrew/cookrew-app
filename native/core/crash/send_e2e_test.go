//go:build !js

package crash

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"
)

// A REAL REPORT SERVER (GlitchTip, or any Sentry-compatible one), the way the
// sheet's Send does it, for a deployment's smoke test and the bridge's e2e:
//
//	COOKREW_CRASH_E2E_DSN=https://<key>@crash.cookrew.dev/<project> go test -run TestSendToARealServer -v ./core/crash
//
// It sends a Go panic twice from one place (one issue, two events), cookrewd's
// death with its last steps, and a person's own report with words. Optional:
// COOKREW_CRASH_E2E_HOME, a COOKREW_HOME whose crash-reports/ (the daemon's own
// trail and reports) go too; COOKREW_CRASH_E2E_VERSION (0.7.5); and
// COOKREW_CRASH_E2E_ONLY=panic, one panic only (a regression's next event).
// Skipped without the DSN.
func TestSendToARealServer(t *testing.T) {
	raw := os.Getenv("COOKREW_CRASH_E2E_DSN")
	if raw == "" {
		t.Skip("set COOKREW_CRASH_E2E_DSN to a report server's DSN")
	}
	dsn, err := ParseDSN(raw)
	if err != nil {
		t.Fatal(err)
	}
	version := os.Getenv("COOKREW_CRASH_E2E_VERSION")
	if version == "" {
		version = "0.7.5"
	}
	base := os.Getenv("COOKREW_CRASH_E2E_HOME")
	if base == "" {
		base = t.TempDir()
	}
	home, _ := os.UserHomeDir()
	c := &Capturer{Store: &Store{Dir: filepath.Join(base, DirName)}, Home: home, Version: version, Shell: "mygo"}
	c.Arm()
	defer c.Disarm()
	c.Note("daemon_started", nil)
	c.Note("power", map[string]any{"state": "resume"})

	panicOnce := func() {
		defer func() {
			if v := recover(); v != nil {
				c.Recover(v)
			}
		}()
		e2ePanicSite([]int{1, 2, 3}, 5)
	}
	panicOnce()
	if os.Getenv("COOKREW_CRASH_E2E_ONLY") != "panic" {
		panicOnce()
		c.Note("daemon_exited", map[string]any{"signal": "killed"})
		c.DaemonExit(424242, 0, "killed", "[cookrewd] the owner stopped reading: closing the owner link")
		c.UserReport()
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	for _, r := range c.Store.Pending() {
		words := ""
		if r.Kind == KindUserReport {
			words = "it stopped while I typed into a card"
		}
		if err := Send(ctx, nil, dsn, r.ID, Prepare(r, words, home), version); err != nil {
			t.Fatalf("%s %s: %v", r.Kind, r.ID, err)
		}
		if err := c.Store.MarkSent(r.ID); err != nil {
			t.Fatal(err)
		}
		t.Logf("sent %s %s", r.Kind, r.ID)
	}
}

// e2ePanicSite is one place that panics (an index out of range): its reports
// share a fingerprint, and the server groups them into one issue.
//
//go:noinline
func e2ePanicSite(values []int, at int) int {
	return values[at]
}
