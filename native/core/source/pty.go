package source

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/cookrew/cookrew-app/native/core/api"
)

// A terminal's screen, as its viewers get it (main/index.ts · pty:attach):
// a hello with the pane's size, then a frame that draws the whole screen, then
// the output as it comes. Where the pane resizes, a hello saying so and a new
// whole frame. What is typed goes back as keys (Input).

// Hello is the pane's size, as a hello says it.
type Hello struct {
	Cols    int  `json:"cols"`
	Rows    int  `json:"rows"`
	Resized bool `json:"resized"`
	// Stream names a phone's stream (its hello): a seed is sent down it alone (pty_seed.go).
	Stream string `json:"stream,omitempty"`
}

// PtyStream receives one terminal's screen. Its functions run on the
// source's goroutine, in the order the daemon sent them.
type PtyStream struct {
	OnHello func(Hello)
	OnData  func(string)
}

// Terminals is what a source offers a terminal's viewer.
type Terminals interface {
	// Attach shows terminal id's screen to s until ctx ends.
	Attach(ctx context.Context, id string, s PtyStream)
	// Resize asks the pane for a size (pty:resize; /api/terminal/:id/resize).
	Resize(ctx context.Context, id string, cols, rows int) error
}

// ── the desktop's own daemon ──────────────────────────────────────────────

type ptyTap struct {
	hello func(Hello)
	data  func(string)
}

// dispatchPty routes pty:hello:<id> and pty:data:<id> to the viewer of id.
func (o *Owner) dispatchPty(channel string, args []any) bool {
	hello := strings.HasPrefix(channel, "pty:hello:")
	if !hello && !strings.HasPrefix(channel, "pty:data:") {
		return false
	}
	id := channel[strings.LastIndexByte(channel, ':')+1:]
	o.mu.Lock()
	tap := o.ptys[id]
	o.mu.Unlock()
	if tap == nil || len(args) == 0 {
		return true
	}
	if hello {
		b, _ := json.Marshal(args[0])
		var h Hello
		if json.Unmarshal(b, &h) == nil {
			tap.hello(h)
		}
	} else if s, ok := args[0].(string); ok {
		tap.data(s)
	}
	return true
}

// Attach is preload's ptyAttach: the listeners first (the daemon sends the
// hello and the first frame inside its answer), then pty:attach, again with a
// backoff while the pane's mirror is not resident (it answers false).
func (o *Owner) Attach(ctx context.Context, id string, s PtyStream) {
	o.mu.Lock()
	if o.ptys == nil {
		o.ptys = map[string]*ptyTap{}
	}
	tap := &ptyTap{hello: s.OnHello, data: s.OnData}
	o.ptys[id] = tap
	o.mu.Unlock()
	defer func() {
		o.mu.Lock()
		if o.ptys[id] == tap {
			delete(o.ptys, id)
		}
		o.mu.Unlock()
		o.Link.Send("pty:detach", id)
	}()
	for attempt := 0; attempt < 9; attempt++ {
		ok, err := o.Link.Invoke(ctx, "pty:attach", id)
		if err != nil || ok != false {
			break
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(time.Duration(min(300*(attempt+1), 1500)) * time.Millisecond):
		}
	}
	<-ctx.Done()
}

func (o *Owner) Resize(_ context.Context, id string, cols, rows int) error {
	return o.Link.Send("pty:resize", id, cols, rows)
}

// ── the console, through the relay ────────────────────────────────────────

// Attach reads /api/terminal/:id/stream (live-stream.ts · attachTerminalStream):
// named events hello (JSON) and data (a JSON string). A reconnect sends a
// hello and a whole frame again.
func (r *Remote) Attach(ctx context.Context, id string, s PtyStream) {
	r.API.Events(ctx, api.StreamOptions{
		Path: "/api/terminal/" + url.PathEscape(id) + "/stream",
		OnEvent: func(e api.Event) {
			switch e.Name {
			case "hello":
				var h Hello
				if json.Unmarshal(e.Data, &h) == nil && s.OnHello != nil {
					s.OnHello(h)
				}
			case "data":
				var d string
				if json.Unmarshal(e.Data, &d) == nil && s.OnData != nil {
					s.OnData(d)
				}
			}
		},
	})
}

func (r *Remote) Resize(ctx context.Context, id string, cols, rows int) error {
	return r.API.Do(ctx, http.MethodPost, "/api/terminal/"+url.PathEscape(id)+"/resize", map[string]int{"cols": cols, "rows": rows}, nil)
}
