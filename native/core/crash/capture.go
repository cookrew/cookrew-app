//go:build !js

package crash

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"runtime"
	"runtime/debug"
	"strings"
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
	crashF  *os.File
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
		Dsn:              "",
		Transport:        nowhere{},
		Release:          "cookrew@" + c.Version,
		Environment:      shell,
		ServerName:       "-", // never the hostname: BeforeSend clears it
		AttachStacktrace: true,
		BeforeSend:       c.beforeSend,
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
	event.Tags["kind"], event.Tags["shell"], event.Tags["process"] = data.kind, event.Environment, "app"
	if event.Contexts == nil {
		event.Contexts = map[string]sentry.Context{}
	}
	event.Contexts["os"] = sentry.Context{"name": osName(), "version": c.osVersion()}
	raw, err := json.Marshal(event)
	if err != nil {
		return nil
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

func (c *Capturer) capture(kind string, attachments []Attachment, do func(*sentry.Client, *sentry.EventHint, *sentry.Scope)) string {
	c.mu.Lock()
	defer c.mu.Unlock()
	if err := c.init(); err != nil {
		return ""
	}
	c.written = ""
	scope := sentry.NewScope()
	do(c.client, &sentry.EventHint{Data: hintData{kind: kind, attachments: attachments}}, scope)
	return c.written
}

// Recover is main's deferred recover(): the panic as a fatal event with this
// goroutine's frames. It notes the id so the crash output the runtime writes
// next (Arm) is joined to this report at the next start, not made a second one.
func (c *Capturer) Recover(v any) string {
	id := c.capture(KindGoPanic, nil, func(cl *sentry.Client, h *sentry.EventHint, s *sentry.Scope) {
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
	return c.capture(kind, attachments, func(cl *sentry.Client, h *sentry.EventHint, s *sentry.Scope) {
		s.SetLevel(level)
		cl.CaptureMessage(message, h, s)
	})
}

// UserReport is "Report a problem…": an info event the person's words go with.
func (c *Capturer) UserReport() string {
	return c.Message(KindUserReport, "User report", sentry.LevelInfo, nil)
}

// Arm starts this run's watch: what the last run left (its crash output, its
// running mark) becomes a report, and this run writes both afresh. Call once,
// early in main; Disarm on a normal quit.
func (c *Capturer) Arm() (found []string) {
	stack, _ := os.ReadFile(c.Store.path(panicFile))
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
	text := strings.TrimSpace(string(stack))
	switch {
	case text != "" && recovered.ID != "":
		// Main recovered it and wrote the report; the runtime's own words go beside it.
		if r, err := c.Store.Load(recovered.ID); err == nil {
			r.Attachments = append(r.Attachments, Attachment{Filename: "go-crash.txt", ContentType: "text/plain", Text: Redact(tailText(text), c.Home)})
			if c.Store.Write(r) == nil {
				found = append(found, r.ID)
			}
			break
		}
		fallthrough
	case text != "":
		// A panic main never saw (another goroutine, a fatal error): the runtime's output is all there is.
		first := text
		if i := strings.Index(first, "\n"); i >= 0 {
			first = first[:i]
		}
		if id := c.Message(KindGoPanic, first, sentry.LevelFatal, []Attachment{{Filename: "go-crash.txt", Text: text}}); id != "" {
			found = append(found, id)
		}
	case runningErr == nil:
		msg := "Cookrew did not quit normally last time"
		if running.Version != "" {
			msg += " (" + running.Version + ")"
		}
		if id := c.Message(KindUncleanExit, msg, sentry.LevelError, nil); id != "" {
			found = append(found, id)
		}
	}
	os.Remove(c.Store.path(recoveredFile))
	data, _ := json.Marshal(map[string]any{"pid": os.Getpid(), "version": c.Version, "startedAt": c.now().UTC().Format(time.RFC3339)})
	writeAtomic(c.Store.path(runningFile), data)
	// The runtime writes a fatal panic's output here too, from any goroutine (Go 1.23+).
	if err := os.MkdirAll(c.Store.Dir, 0o700); err == nil {
		if f, err := os.OpenFile(c.Store.path(panicFile), os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o600); err == nil {
			if debug.SetCrashOutput(f, debug.CrashOptions{}) == nil {
				c.crashF = f
			} else {
				f.Close()
			}
		}
	}
	return found
}

// Disarm is a normal quit: no running mark, no crash output.
func (c *Capturer) Disarm() {
	os.Remove(c.Store.path(runningFile))
	if c.crashF != nil {
		debug.SetCrashOutput(nil, debug.CrashOptions{})
		c.crashF.Close()
		c.crashF = nil
		os.Remove(c.Store.path(panicFile))
	}
}

// DaemonExit is cookrewd ending on its own. Its own report of the same death
// (an uncaughtException it wrote in the last two minutes, by its pid) gets the
// exit and the log's last lines; else a report of the exit itself.
func (c *Capturer) DaemonExit(pid, code int, signal, logTail string) string {
	how := fmt.Sprintf("exit code %d", code)
	if signal != "" {
		how = "signal " + signal
	}
	log := Attachment{Filename: "cookrewd-log.txt", ContentType: "text/plain", Text: Redact(tailText(logTail), c.Home)}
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
		r.Event, _ = json.Marshal(event)
		r.Attachments = append(r.Attachments, log)
		if c.Store.Write(r) == nil {
			return r.ID
		}
	}
	return c.Message(KindDaemonExit, "cookrewd quit unexpectedly ("+how+")", sentry.LevelFatal, []Attachment{log})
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
