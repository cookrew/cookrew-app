//go:build !js

package crash

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"runtime"
	"sync"
	"time"

	"github.com/getsentry/sentry-go"
)

// Capturer turns what went wrong into reports in its Store, through sentry-go:
// the SDK builds the event (stack frames, contexts, release, environment) and
// BeforeSend — the only way out — redacts it, writes it, and answers nil.
type Capturer struct {
	Store   *Store
	Home    string // shortened to ~ in every report
	Version string // release: cookrew@<Version>
	Shell   string // environment: "mygo"
	Now     func() time.Time
	// OSVersion is the OS's own version ("15.1"); empty asks the system.
	OSVersion string

	client  *sentry.Client
	mu      sync.Mutex
	written string // the id BeforeSend wrote last (one capture at a time: mu)

	// The app's own trail (trail.go · Note): one writer at a time, and its length since it was last cut back.
	trailMu    sync.Mutex
	trailLines int
}

// nowhere is the SDK's transport: every event already stopped at BeforeSend,
// and this makes sure (SENTRY_DSN in the environment included) nothing could leave.
type nowhere struct{}

func (nowhere) Flush(time.Duration) bool              { return true }
func (nowhere) FlushWithContext(context.Context) bool { return true }
func (nowhere) Configure(sentry.ClientOptions)        {}
func (nowhere) SendEvent(*sentry.Event)               {}
func (nowhere) Close()                                {}

type hintData struct {
	kind        string
	attachments []Attachment
	// lastRun: a report of a run found unclean at this start, whose steps end
	// where that run's did, not now (trail.go · breadcrumbs).
	lastRun bool
	// tags beside kind/shell/process: a daemon's exit ("signal killed"), which
	// the crash bridge may show in public (registry/src/crash-issue-summary.ts · EXIT).
	tags map[string]string
}

func (c *Capturer) now() time.Time {
	if c.Now != nil {
		return c.Now()
	}
	return time.Now()
}

func (c *Capturer) init() error {
	if c.client != nil {
		return nil
	}
	shell := c.Shell
	if shell == "" {
		shell = "mygo"
	}
	client, err := sentry.NewClient(sentry.ClientOptions{
		Dsn:         "",
		Transport:   nowhere{},
		Release:     "cookrew@" + c.Version,
		Environment: shell,
		ServerName:  "-", // never the hostname: BeforeSend clears it
		BeforeSend:  c.beforeSend,
	})
	if err != nil {
		return err
	}
	c.client = client
	return nil
}

// beforeSend is the one door: redact, write, answer nil.
func (c *Capturer) beforeSend(event *sentry.Event, hint *sentry.EventHint) *sentry.Event {
	data, _ := hint.Data.(hintData)
	if data.kind == "" {
		data.kind = KindGoPanic
	}
	event.ServerName = ""
	event.User = sentry.User{}
	event.Request = nil
	if event.Tags == nil {
		event.Tags = map[string]string{}
	}
	for k, v := range data.tags {
		event.Tags[k] = v
	}
	event.Tags["kind"], event.Tags["shell"], event.Tags["process"] = data.kind, event.Environment, "app"
	if event.Contexts == nil {
		event.Contexts = map[string]sentry.Context{}
	}
	event.Contexts["os"] = sentry.Context{"name": osName(), "version": c.osVersion()}
	raw, err := json.Marshal(event)
	if err != nil {
		return nil
	}
	// The steps before it, both processes' (trail.go): part of the event, so
	// redacted with it here, shown in View report and sent only with it.
	until := c.now().UnixMilli()
	if data.lastRun {
		until = -1
	}
	if steps := c.breadcrumbs(until); len(steps) > 0 {
		var m map[string]any
		if json.Unmarshal(raw, &m) == nil {
			m["breadcrumbs"] = steps
			if with, err := json.Marshal(m); err == nil {
				raw = with
			}
		}
	}
	clean, err := RedactJSON(raw, c.Home)
	if err != nil {
		return nil
	}
	attachments := make([]Attachment, 0, len(data.attachments))
	for _, a := range data.attachments {
		attachments = append(attachments, Attachment{Filename: a.Filename, ContentType: "text/plain", Text: Redact(tailText(a.Text), c.Home)})
	}
	id := string(event.EventID)
	r := Report{Schema: schema, ID: id, Kind: data.kind, CreatedAt: c.now().UTC().Format(time.RFC3339Nano), PID: os.Getpid(), Event: clean, Attachments: attachments}
	if c.Store.Write(r) == nil {
		c.written = id
	}
	return nil
}

func (c *Capturer) capture(hint hintData, do func(*sentry.Client, *sentry.EventHint, *sentry.Scope)) string {
	c.mu.Lock()
	defer c.mu.Unlock()
	if err := c.init(); err != nil {
		return ""
	}
	c.written = ""
	scope := sentry.NewScope()
	do(c.client, &sentry.EventHint{Data: hint}, scope)
	return c.written
}

// Recover captures a panic in main and attaches the goroutine dump before it exits.
func (c *Capturer) Recover(v any) string {
	stack := make([]byte, attachmentMax)
	n := runtime.Stack(stack, true)
	id := c.capture(hintData{kind: KindGoPanic, attachments: []Attachment{{Filename: "go-crash.txt", Text: string(stack[:n])}}}, func(cl *sentry.Client, h *sentry.EventHint, s *sentry.Scope) {
		s.SetLevel(sentry.LevelFatal)
		cl.Recover(v, h, s)
	})
	if id != "" {
		data, _ := json.Marshal(map[string]string{"id": id})
		writeAtomic(c.Store.path(recoveredFile), data)
	}
	return id
}

// Message writes a report with no exception: a message, a level, files beside it.
func (c *Capturer) Message(kind, message string, level sentry.Level, attachments []Attachment) string {
	return c.message(hintData{kind: kind, attachments: attachments}, message, level)
}

func (c *Capturer) message(hint hintData, message string, level sentry.Level) string {
	return c.capture(hint, func(cl *sentry.Client, h *sentry.EventHint, s *sentry.Scope) {
		s.SetLevel(level)
		cl.CaptureMessage(message, h, s)
	})
}

// UserReport is "Report a problem…": an info event the person's words go with.
func (c *Capturer) UserReport() string {
	return c.Message(KindUserReport, "User report", sentry.LevelInfo, nil)
}

// Arm checks the last run's marker and marks this run as active. Call Disarm on normal quit.
func (c *Capturer) Arm() (found []string) {
	// Remove the raw crash spool created by earlier development builds.
	os.Remove(c.Store.path(panicFile))
	var recovered struct {
		ID string `json:"id"`
	}
	if data, err := os.ReadFile(c.Store.path(recoveredFile)); err == nil {
		json.Unmarshal(data, &recovered)
	}
	var running struct {
		PID       int    `json:"pid"`
		Version   string `json:"version"`
		StartedAt string `json:"startedAt"`
	}
	runningData, runningErr := os.ReadFile(c.Store.path(runningFile))
	if runningErr == nil {
		json.Unmarshal(runningData, &running)
	}
	if r, err := c.Store.Load(recovered.ID); err == nil {
		found = append(found, r.ID)
	} else if runningErr == nil {
		msg := "Cookrew did not quit normally last time"
		if running.Version != "" {
			msg += " (" + running.Version + ")"
		}
		// Its steps are the trails as that run left them: read before this run starts its own.
		if id := c.message(hintData{kind: KindUncleanExit, lastRun: true}, msg, sentry.LevelError); id != "" {
			found = append(found, id)
		}
	}
	os.Remove(c.Store.path(recoveredFile))
	c.startTrail()
	data, _ := json.Marshal(map[string]any{"pid": os.Getpid(), "version": c.Version, "startedAt": c.now().UTC().Format(time.RFC3339)})
	writeAtomic(c.Store.path(runningFile), data)
	return found
}

// Disarm removes the running mark on a normal quit.
func (c *Capturer) Disarm() {
	os.Remove(c.Store.path(runningFile))
}

// DaemonExit is cookrewd ending on its own. Its own report of the same death
// (an uncaughtException it wrote in the last two minutes, by its pid) gets the
// exit and the log's last lines; else a report of the exit itself.
func (c *Capturer) DaemonExit(pid, code int, signal, logTail string) string {
	how := fmt.Sprintf("exit code %d", code)
	if signal != "" {
		how = "signal " + signal
	}
	log := Attachment{Filename: "cookrewd-log.txt", ContentType: "text/plain", Text: daemonDiagnostics(logTail)}
	since := c.now().Add(-2 * time.Minute).UTC().Format(time.RFC3339Nano)
	for _, r := range c.Store.Pending() {
		if r.PID != pid || pid == 0 || r.Kind != KindJSException || r.CreatedAt < since {
			continue
		}
		var event map[string]any
		if json.Unmarshal(r.Event, &event) != nil {
			continue
		}
		tags, _ := event["tags"].(map[string]any)
		if tags == nil {
			tags = map[string]any{}
		}
		tags["exit"] = how
		event["tags"] = tags
		// Written by a daemon that kept no trail of its own (an older one): the steps on disk now.
		if steps, _ := event["breadcrumbs"].([]any); len(steps) == 0 {
			if steps := c.breadcrumbs(c.now().UnixMilli()); len(steps) > 0 {
				event["breadcrumbs"] = RedactValue(asAnySlice(steps), c.Home)
			}
		}
		r.Event, _ = json.Marshal(event)
		r.Attachments = append(r.Attachments, log)
		if c.Store.Write(r) == nil {
			return r.ID
		}
	}
	return c.message(hintData{kind: KindDaemonExit, attachments: []Attachment{log}, tags: map[string]string{"exit": how}}, "cookrewd quit unexpectedly ("+how+")", sentry.LevelFatal)
}

func osName() string {
	switch runtime.GOOS {
	case "darwin":
		return "macOS"
	case "windows":
		return "Windows"
	case "linux":
		return "Linux"
	}
	return runtime.GOOS
}

func (c *Capturer) osVersion() string {
	if c.OSVersion != "" {
		return c.OSVersion
	}
	return systemVersion()
}

// ErrNoReport is a capture that wrote nothing (the folder would not take it).
var ErrNoReport = errors.New("crash: the report could not be written")
