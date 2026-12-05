//go:build !js

package crash

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/getsentry/sentry-go"
)

// THE STEPS BEFORE A CRASH (breadcrumbs), the app's half: the same cases
// src/shared/crash-trail.ts is held to (tests/crash-trail.test.ts).

type trailFixture struct {
	Limits struct {
		Entries int   `json:"entries"`
		AgeMs   int64 `json:"ageMs"`
	} `json:"limits"`
	Events map[string]map[string][]string `json:"events"`
	Cases  []struct {
		Name        string          `json:"name"`
		Until       *int64          `json:"until"`
		Daemon      string          `json:"daemon"`
		App         string          `json:"app"`
		Breadcrumbs json.RawMessage `json:"breadcrumbs"`
	} `json:"cases"`
}

func loadTrailFixture(t *testing.T) trailFixture {
	t.Helper()
	data, err := os.ReadFile(filepath.Join("..", "..", "..", "tests", "fixtures", "crash-trail-cases.json"))
	if err != nil {
		t.Fatal(err)
	}
	var f trailFixture
	if err := json.Unmarshal(data, &f); err != nil {
		t.Fatal(err)
	}
	return f
}

// asJSON is v as decoded JSON, for comparing shapes rather than Go types.
func asJSON(t *testing.T, v any) any {
	t.Helper()
	raw, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	var out any
	json.Unmarshal(raw, &out)
	return out
}

func TestTrailMatchesTheSharedCases(t *testing.T) {
	f := loadTrailFixture(t)
	if len(f.Cases) == 0 {
		t.Fatal("no cases")
	}
	for _, c := range f.Cases {
		until := int64(-1)
		if c.Until != nil {
			until = *c.Until
		}
		got := asJSON(t, trailBreadcrumbs(map[string]string{"daemon": c.Daemon, "app": c.App}, until))
		var want any
		json.Unmarshal(c.Breadcrumbs, &want)
		if !reflect.DeepEqual(got, want) {
			t.Errorf("%s:\n got %v\nwant %v", c.Name, got, want)
		}
	}
}

func TestTrailKeepsTheSharedLimitsAndLists(t *testing.T) {
	f := loadTrailFixture(t)
	if trailEntries != f.Limits.Entries || trailAgeMs != f.Limits.AgeMs {
		t.Errorf("limits %d/%d, shared %d/%d", trailEntries, trailAgeMs, f.Limits.Entries, f.Limits.AgeMs)
	}
	if !reflect.DeepEqual(asJSON(t, trailEvents), asJSON(t, f.Events)) {
		t.Errorf("lists %v\nshared %v", trailEvents, f.Events)
	}
}

func TestTrailKeepsItsNewestStepsAtMostTheCap(t *testing.T) {
	until := int64(1796344200000)
	var b strings.Builder
	for i := 0; i < trailEntries+30; i++ {
		line, _ := json.Marshal(trailEntry{T: until - 1_000_000 + int64(i)*1000, E: "terminal_opened"})
		b.Write(line)
		b.WriteByte('\n')
	}
	got := trailBreadcrumbs(map[string]string{"daemon": b.String()}, until)
	if len(got) != trailEntries {
		t.Fatalf("%d steps", len(got))
	}
	if first, last := got[0]["timestamp"], got[len(got)-1]["timestamp"]; first != float64(until-1_000_000+30*1000)/1000 || last != float64(until-1_000_000+int64(trailEntries+29)*1000)/1000 {
		t.Errorf("first %v last %v", first, last)
	}
}

func trailLines(t *testing.T, c *Capturer, source string) []map[string]any {
	t.Helper()
	data, err := os.ReadFile(filepath.Join(c.Store.Dir, TrailDirName, trailFiles[source]))
	if err != nil {
		t.Fatal(err)
	}
	var out []map[string]any
	for _, line := range strings.Split(string(data), "\n") {
		if line == "" {
			continue
		}
		var m map[string]any
		if err := json.Unmarshal([]byte(line), &m); err != nil {
			t.Fatalf("line %q: %v", line, err)
		}
		out = append(out, m)
	}
	return out
}

func writeTrail(t *testing.T, c *Capturer, source string, entries ...trailEntry) {
	t.Helper()
	dir := filepath.Join(c.Store.Dir, TrailDirName)
	os.MkdirAll(dir, 0o700)
	var b strings.Builder
	for _, e := range entries {
		line, _ := json.Marshal(e)
		b.Write(line)
		b.WriteByte('\n')
	}
	if err := os.WriteFile(filepath.Join(dir, trailFiles[source]), []byte(b.String()), 0o600); err != nil {
		t.Fatal(err)
	}
}

func breadcrumbsOf(t *testing.T, r Report) []map[string]any {
	t.Helper()
	var ev struct {
		Breadcrumbs []map[string]any `json:"breadcrumbs"`
	}
	if err := json.Unmarshal(r.Event, &ev); err != nil {
		t.Fatal(err)
	}
	return ev.Breadcrumbs
}

func steps(crumbs []map[string]any) []string {
	var out []string
	for _, b := range crumbs {
		out = append(out, b["category"].(string)+":"+b["message"].(string))
	}
	return out
}

// The app's own steps: written at once, a line each, and only names and fields on its list.
func TestNoteWritesAtOnceAndOnlyWhatIsListed(t *testing.T) {
	c := newCapturer(t)
	at := time.UnixMilli(1796344000000)
	c.Now = func() time.Time { return at }
	c.Note("power", map[string]any{"state": "suspend", "path": "/Users/alice/x"})
	c.Note("terminal_opened", nil) // the daemon's step, not the app's
	c.Note("daemon_exited", map[string]any{"code": 137, "signal": "SIGKILL"})
	c.Note("open_url", map[string]any{"scheme": "cookrew://pair?code=x"})
	want := []map[string]any{
		{"t": float64(1796344000000), "e": "power", "d": map[string]any{"state": "suspend"}},
		{"t": float64(1796344000000), "e": "daemon_exited", "d": map[string]any{"code": float64(137), "signal": "SIGKILL"}},
		{"t": float64(1796344000000), "e": "open_url"},
	}
	if got := trailLines(t, c, "app"); !reflect.DeepEqual(got, want) {
		t.Errorf("app.jsonl %v\nwant %v", got, want)
	}
}

func TestNoteStaysSmall(t *testing.T) {
	c := newCapturer(t)
	at := time.UnixMilli(1796344000000)
	c.Now = func() time.Time { return at }
	for i := 0; i < trailEntries*2+50; i++ {
		at = at.Add(10 * time.Millisecond)
		c.Note("power", map[string]any{"state": "resume"})
	}
	if n := len(trailLines(t, c, "app")); n > trailEntries*2 {
		t.Errorf("app.jsonl holds %d lines", n)
	}
	crumbs := c.breadcrumbs(at.UnixMilli())
	if len(crumbs) != trailEntries || crumbs[len(crumbs)-1]["timestamp"] != float64(at.UnixMilli())/1000 {
		t.Errorf("%d steps, last %v", len(crumbs), crumbs[len(crumbs)-1])
	}
}

// Every report the app writes carries both processes' last steps, redacted like the rest.
func TestAReportCarriesBothTrailsRedacted(t *testing.T) {
	c := newCapturer(t)
	now := time.UnixMilli(1796344200000)
	c.Now = func() time.Time { return now }
	writeTrail(t, c, "daemon", trailEntry{T: now.UnixMilli() - 90_000, E: "terminal_opened"})
	c.Note("power", map[string]any{"state": "AKIAABCDEFGHIJKLMNOP"}) // the shape of a key: kept by the list, taken out by the redaction
	id := c.Message(KindUserReport, "User report", sentry.LevelInfo, nil)
	r, err := c.Store.Load(id)
	if err != nil {
		t.Fatal(err)
	}
	crumbs := breadcrumbsOf(t, r)
	want := []map[string]any{
		{"timestamp": float64(now.UnixMilli()-90_000) / 1000, "type": "default", "category": "daemon", "level": "info", "message": "terminal_opened"},
		{"timestamp": float64(now.UnixMilli()) / 1000, "type": "default", "category": "app", "level": "info", "message": "power", "data": map[string]any{"state": "[token]"}},
	}
	if !reflect.DeepEqual(crumbs, want) {
		t.Errorf("breadcrumbs %v\nwant %v", crumbs, want)
	}
}

// The daemon died hard (a signal: it wrote nothing itself): the app reads the steps it left on disk.
func TestDaemonExitCarriesTheDaemonsLastSteps(t *testing.T) {
	c := newCapturer(t)
	now := time.UnixMilli(1796344200000)
	c.Now = func() time.Time { return now }
	writeTrail(t, c, "daemon", trailEntry{T: now.UnixMilli() - 5_000, E: "browser_card_opened"})
	c.Note("daemon_exited", map[string]any{"signal": "SIGKILL"})
	id := c.DaemonExit(888, 0, "SIGKILL", "bye")
	r, _ := c.Store.Load(id)
	if got := steps(breadcrumbsOf(t, r)); !reflect.DeepEqual(got, []string{"daemon:browser_card_opened", "app:daemon_exited"}) {
		t.Errorf("steps %v", got)
	}

	// Its own report (an uncaughtException it wrote) gets them if it came without, and keeps its own if it has them.
	bare := Report{Schema: 1, ID: strings.Repeat("b", 32), Kind: KindJSException, CreatedAt: now.Add(-30 * time.Second).UTC().Format(time.RFC3339Nano), PID: 777,
		Event: json.RawMessage(`{"event_id":"` + strings.Repeat("b", 32) + `","tags":{"kind":"js-exception"}}`), Attachments: []Attachment{}}
	own := Report{Schema: 1, ID: strings.Repeat("c", 32), Kind: KindJSException, CreatedAt: now.Add(-30 * time.Second).UTC().Format(time.RFC3339Nano), PID: 999,
		Event: json.RawMessage(`{"event_id":"` + strings.Repeat("c", 32) + `","breadcrumbs":[{"timestamp":1796344100,"type":"default","category":"daemon","level":"info","message":"pair_done"}]}`), Attachments: []Attachment{}}
	for _, r := range []Report{bare, own} {
		if err := c.Store.Write(r); err != nil {
			t.Fatal(err)
		}
	}
	if id := c.DaemonExit(777, 1, "", ""); id != bare.ID {
		t.Fatalf("joined %s", id)
	}
	r, _ = c.Store.Load(bare.ID)
	if got := steps(breadcrumbsOf(t, r)); !reflect.DeepEqual(got, []string{"daemon:browser_card_opened", "app:daemon_exited"}) {
		t.Errorf("a report without steps got %v", got)
	}
	if id := c.DaemonExit(999, 1, "", ""); id != own.ID {
		t.Fatalf("joined %s", id)
	}
	r, _ = c.Store.Load(own.ID)
	if got := steps(breadcrumbsOf(t, r)); !reflect.DeepEqual(got, []string{"daemon:pair_done"}) {
		t.Errorf("the daemon's own steps became %v", got)
	}
}

// A run that ended without a word is found at the next start: its report carries
// that run's last steps (the window ends at its newest), and the new run starts its own.
func TestArmCarriesTheLastRunsStepsAndStartsAfresh(t *testing.T) {
	c := newCapturer(t)
	start := time.UnixMilli(1796330000000)
	c.Now = func() time.Time { return start }
	c.Arm()
	start = start.Add(time.Minute)
	c.Note("power", map[string]any{"state": "suspend"})
	// The process dies: no Disarm. Five hours later:
	later := start.Add(5 * time.Hour)
	next := &Capturer{Store: c.Store, Home: home, Version: "0.7.1", OSVersion: "15.1", Now: func() time.Time { return later }}
	found := next.Arm()
	defer next.Disarm()
	if len(found) != 1 {
		t.Fatalf("found %v", found)
	}
	r, _ := next.Store.Load(found[0])
	if got := steps(breadcrumbsOf(t, r)); !reflect.DeepEqual(got, []string{"app:app_started", "app:power"}) {
		t.Errorf("the last run's steps: %v", got)
	}
	lines := trailLines(t, next, "app")
	if len(lines) != 1 || lines[0]["e"] != "app_started" || lines[0]["t"] != float64(later.UnixMilli()) {
		t.Errorf("this run's trail %v", lines)
	}
}

// VIEW REPORT is what goes: the steps are in it, as the person reads it.
func TestViewReportShowsTheSteps(t *testing.T) {
	c := newCapturer(t)
	c.Now = func() time.Time { return time.UnixMilli(1796344200000) }
	writeTrail(t, c, "daemon", trailEntry{T: 1796344150000, E: "terminal_opened"})
	id := c.Message(KindDaemonExit, "cookrewd quit unexpectedly (signal SIGKILL)", sentry.LevelFatal, nil)
	r, _ := c.Store.Load(id)
	preview := Prepare(r, "", home).Preview()
	if !strings.Contains(preview, `"breadcrumbs"`) || !strings.Contains(preview, `"message": "terminal_opened"`) {
		t.Errorf("preview %s", preview)
	}
}
