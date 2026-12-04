//go:build !js

package crash

import (
	"encoding/json"
	"io"
	"math"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
)

// THE STEPS BEFORE A CRASH (breadcrumbs). src/shared/crash-trail.ts is the
// other half, and tests/fixtures/crash-trail-cases.json holds both to one list
// of cases.
//
// Each process keeps its own last steps in <crash-reports>/breadcrumbs/
// <daemon|app>.jsonl, one {"t": ms, "e": name, "d": fields} a line, appended the
// moment the step happens: a process that dies the next instant still leaves it
// behind. The daemon writes its usage counts' events; the app its own few (Note).
// A step holds a name on its process's list and only the fields that name
// lists, each a short word or a small whole number: never a path, a prompt, a
// name or a URL. Every report carries both processes' steps from the half hour
// before it (100 at most) as Sentry breadcrumbs, redacted with the rest of the
// event, shown in View report, and sent only with it.

// TrailDirName is the trails' folder, inside the reports' own.
const TrailDirName = "breadcrumbs"

const (
	trailEntries = 100
	trailAgeMs   = int64(30 * 60 * 1000)
	trailReadMax = 256 * 1024
	trailLineMax = 1024
	trailIntMax  = 2147483647
)

var trailFiles = map[string]string{"daemon": "daemon.jsonl", "app": "app.jsonl"}

// trailSources is the order a tie in time is broken in: the app's step first.
var trailSources = []string{"app", "daemon"}

// trailEvents is each process's step names, and the fields each may carry.
var trailEvents = map[string]map[string][]string{
	// The daemon's usage counts (src/shared/usage-events.ts), nothing but their names.
	"daemon": {
		"app_started": {}, "workspace_created": {}, "terminal_opened": {}, "agent_started": {}, "browser_card_opened": {},
		"room_shared": {}, "pair_started": {}, "pair_done": {}, "update_installed": {}, "crash_reported": {},
	},
	// The app's own (native/crash_desktop.go · crashNote).
	"app": {
		"app_started": {}, "daemon_started": {}, "daemon_exited": {"code", "signal"}, "power": {"state"},
		"open_url": {"scheme"}, "second_instance": {}, "quit": {}, "relaunch": {},
	},
}

type trailEntry struct {
	T int64          `json:"t"`
	E string         `json:"e"`
	D map[string]any `json:"d,omitempty"`
}

// trailWord is a field's text: a short word (a redaction's [token] included).
var trailWord = regexp.MustCompile(`^[A-Za-z0-9_.\[\]-]{1,40}$`)

func trailField(v any) (any, bool) {
	switch x := v.(type) {
	case string:
		return x, trailWord.MatchString(x)
	case float64:
		return x, x == math.Trunc(x) && math.Abs(x) <= trailIntMax
	}
	return nil, false
}

// readTrailEntry is one step of source, from a decoded JSON line: a name on its
// list, a time, and its listed fields only. The list is walked, not the line.
func readTrailEntry(source string, v any) (trailEntry, bool) {
	m, ok := v.(map[string]any)
	if !ok {
		return trailEntry{}, false
	}
	t, ok := m["t"].(float64)
	if !ok || t <= 0 || t != math.Trunc(t) || t > 1<<53-1 {
		return trailEntry{}, false
	}
	e, _ := m["e"].(string)
	fields, known := trailEvents[source][e]
	if !known {
		return trailEntry{}, false
	}
	entry := trailEntry{T: int64(t), E: e}
	if d, ok := m["d"].(map[string]any); ok {
		for _, key := range fields {
			if value, ok := trailField(d[key]); ok {
				if entry.D == nil {
					entry.D = map[string]any{}
				}
				entry.D[key] = value
			}
		}
	}
	return entry, true
}

// readTrail is a trail file's steps, in its order; a torn or foreign line is passed over.
func readTrail(text, source string) []trailEntry {
	var out []trailEntry
	for _, line := range strings.Split(text, "\n") {
		if line == "" || len(line) > trailLineMax {
			continue
		}
		var v any
		if json.Unmarshal([]byte(line), &v) != nil {
			continue
		}
		if entry, ok := readTrailEntry(source, v); ok {
			out = append(out, entry)
		}
	}
	return out
}

// trailBreadcrumbs is what a report made at until (ms) carries: both trails'
// steps from the half hour before it, in time order, the newest 100. A negative
// until is a run found unclean at the next start: the window ends at its newest step.
func trailBreadcrumbs(texts map[string]string, until int64) []map[string]any {
	type step struct {
		source string
		entry  trailEntry
	}
	var all []step
	for _, source := range trailSources {
		for _, entry := range readTrail(texts[source], source) {
			all = append(all, step{source, entry})
		}
	}
	out := []map[string]any{}
	if len(all) == 0 {
		return out
	}
	end := until
	if end < 0 {
		for _, s := range all {
			end = max(end, s.entry.T)
		}
	}
	var kept []step
	for _, s := range all {
		if s.entry.T >= end-trailAgeMs {
			kept = append(kept, s)
		}
	}
	sort.SliceStable(kept, func(i, j int) bool { return kept[i].entry.T < kept[j].entry.T })
	kept = kept[max(0, len(kept)-trailEntries):]
	for _, s := range kept {
		b := map[string]any{"timestamp": float64(s.entry.T) / 1000, "type": "default", "category": s.source, "level": "info", "message": s.entry.E}
		if len(s.entry.D) > 0 {
			b["data"] = s.entry.D
		}
		out = append(out, b)
	}
	return out
}

// readTail is the end of a file as text ("" if there is none).
func readTail(path string) string {
	f, err := os.Open(path)
	if err != nil {
		return ""
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return ""
	}
	if size := info.Size(); size > trailReadMax {
		f.Seek(size-trailReadMax, io.SeekStart)
	}
	data, _ := io.ReadAll(io.LimitReader(f, trailReadMax))
	return string(data)
}

func (c *Capturer) trailPath(source string) string {
	return filepath.Join(c.Store.Dir, TrailDirName, trailFiles[source])
}

// Note is one of the app's own steps, written at once: a name on its list
// (trailEvents["app"]) and that name's fields, redacted, the rest left out.
// It never fails out loud: a step that could not be written is a step lost.
func (c *Capturer) Note(event string, data map[string]any) {
	raw, err := json.Marshal(map[string]any{"t": c.now().UnixMilli(), "e": event, "d": RedactValue(data, c.Home)})
	if err != nil {
		return
	}
	var v any
	if json.Unmarshal(raw, &v) != nil {
		return
	}
	entry, ok := readTrailEntry("app", v)
	if !ok {
		return
	}
	line, err := json.Marshal(entry)
	if err != nil {
		return
	}
	c.trailMu.Lock()
	defer c.trailMu.Unlock()
	path := c.trailPath("app")
	if os.MkdirAll(filepath.Dir(path), 0o700) != nil {
		return
	}
	f, err := os.OpenFile(path, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600)
	if err != nil {
		return
	}
	_, err = f.Write(append(line, '\n'))
	f.Close()
	if err != nil {
		return
	}
	if c.trailLines++; c.trailLines >= trailEntries*2 {
		c.cutBackTrail(path)
	}
}

// cutBackTrail keeps the newest steps of the app's trail (trailMu held).
func (c *Capturer) cutBackTrail(path string) {
	kept := readTrail(readTail(path), "app")
	kept = kept[max(0, len(kept)-trailEntries):]
	var b strings.Builder
	for _, e := range kept {
		line, _ := json.Marshal(e)
		b.Write(line)
		b.WriteByte('\n')
	}
	if writeAtomic(path, []byte(b.String())) == nil {
		c.trailLines = len(kept)
	}
}

// startTrail empties the app's trail for this run: a last run's steps are not this run's.
func (c *Capturer) startTrail() {
	c.trailMu.Lock()
	writeAtomic(c.trailPath("app"), nil)
	c.trailLines = 0
	c.trailMu.Unlock()
	c.Note("app_started", nil)
}

// asAnySlice is steps as RedactValue walks them.
func asAnySlice(steps []map[string]any) []any {
	out := make([]any, len(steps))
	for i, s := range steps {
		out[i] = s
	}
	return out
}

// breadcrumbs is both processes' steps for a report made at until (ms; negative:
// the window ends at the newest step, for a run found unclean at the next start).
func (c *Capturer) breadcrumbs(until int64) []map[string]any {
	return trailBreadcrumbs(map[string]string{"daemon": readTail(c.trailPath("daemon")), "app": readTail(c.trailPath("app"))}, until)
}
