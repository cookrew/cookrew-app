package source

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
)

// The first run (first-run-state.ts, main · first-run:*): its stage, the
// computer's check, the first task, and the Setup card's lines
// (setup-line:*). The desktop's alone: the console opens past it.

// ErrDesktopOnly is a door only the desktop's own window has.
var ErrDesktopOnly = errors.New("source: only the desktop's own window does that")

// SetupNow is a setup line as it runs (shared/setup-line.ts · SetupLineNow).
type SetupNow struct {
	State    string  `json:"state"` // running ended none
	LastLine string  `json:"lastLine"`
	Asking   *string `json:"asking"`
	Code     *int    `json:"code"`
}

// SetupStart is setup-line:start's answer.
type SetupStart struct {
	OK        bool    `json:"ok"`
	RunID     *string `json:"runId"`
	Unwatched bool    `json:"unwatched"`
	Reason    string  `json:"reason"`
	Busy      bool    `json:"busy"`
}

type FirstRun interface {
	FirstRunRead(context.Context) (string, error)
	FirstRunAdvance(context.Context, string) (string, error)
	FirstRunPreflight(context.Context) (json.RawMessage, error)
	FirstRunTask(context.Context) (json.RawMessage, error)
	FirstRunDiscard(context.Context) error
	// FirstRunCanStart is why a harness cannot start the first agent, "" when it can.
	FirstRunCanStart(context.Context, string) (string, error)
	SetupLineStart(ctx context.Context, terminalID, line string, enter, fresh bool) (SetupStart, error)
	SetupLineNow(ctx context.Context, terminalID, runID string) (*SetupNow, error)
}

// Makers make cards: an agent (terminal:create; POST /api/terminals) and a note or browser.
type Makers interface {
	CreateTerminal(ctx context.Context, opts map[string]any) (json.RawMessage, error)
	AddNode(ctx context.Context, node map[string]any) (json.RawMessage, error)
}

func (o *Owner) FirstRunRead(ctx context.Context) (string, error) {
	v, err := o.Link.Invoke(ctx, "first-run:read")
	s, _ := v.(string)
	return s, err
}

func (o *Owner) FirstRunAdvance(ctx context.Context, to string) (string, error) {
	v, err := o.Link.Invoke(ctx, "first-run:advance", to)
	s, _ := v.(string)
	return s, err
}

func (o *Owner) FirstRunPreflight(ctx context.Context) (json.RawMessage, error) {
	return o.invoke(ctx, "first-run:preflight")
}

func (o *Owner) FirstRunTask(ctx context.Context) (json.RawMessage, error) {
	return o.invoke(ctx, "first-run:task")
}

func (o *Owner) FirstRunDiscard(ctx context.Context) error {
	_, err := o.Link.Invoke(ctx, "first-run:discard")
	return err
}

func (o *Owner) FirstRunCanStart(ctx context.Context, preset string) (string, error) {
	v, err := o.Link.Invoke(ctx, "first-run:can-start", preset)
	s, _ := v.(string)
	return s, err
}

func (o *Owner) SetupLineStart(ctx context.Context, id, line string, enter, fresh bool) (SetupStart, error) {
	var out SetupStart
	raw, err := o.invoke(ctx, "setup-line:start", map[string]any{"terminalId": id, "line": line, "enter": enter, "fresh": fresh})
	if err == nil {
		err = json.Unmarshal(raw, &out)
	}
	return out, err
}

func (o *Owner) SetupLineNow(ctx context.Context, id, runID string) (*SetupNow, error) {
	raw, err := o.invoke(ctx, "setup-line:now", id, runID)
	if err != nil || string(raw) == "null" {
		return nil, err
	}
	var out SetupNow
	return &out, json.Unmarshal(raw, &out)
}

func (o *Owner) CreateTerminal(ctx context.Context, opts map[string]any) (json.RawMessage, error) {
	return o.invoke(ctx, "terminal:create", opts)
}

func (o *Owner) AddNode(ctx context.Context, node map[string]any) (json.RawMessage, error) {
	return o.invoke(ctx, "node:add", node)
}

// The console has no first run: it opens on a machine already set up.
func (r *Remote) FirstRunRead(context.Context) (string, error)            { return "closed", nil }
func (r *Remote) FirstRunAdvance(context.Context, string) (string, error) { return "closed", nil }
func (r *Remote) FirstRunPreflight(context.Context) (json.RawMessage, error) {
	return nil, ErrDesktopOnly
}
func (r *Remote) FirstRunTask(context.Context) (json.RawMessage, error) {
	return json.RawMessage("null"), nil
}
func (r *Remote) FirstRunDiscard(context.Context) error                    { return ErrDesktopOnly }
func (r *Remote) FirstRunCanStart(context.Context, string) (string, error) { return "", nil }
func (r *Remote) SetupLineStart(ctx context.Context, id, line string, enter, fresh bool) (SetupStart, error) {
	var out SetupStart
	r.mu.Lock()
	path := seated("/api/setup-line", r.seat)
	r.mu.Unlock()
	body := map[string]any{"terminalId": id, "line": line, "enter": enter, "fresh": fresh}
	err := r.API.Do(ctx, http.MethodPost, path, body, &out)
	return out, err
}

func (r *Remote) SetupLineNow(ctx context.Context, id, runID string) (*SetupNow, error) {
	query := url.Values{"terminal": {id}, "run": {runID}}
	raw, err := r.get(ctx, "/api/setup-line?"+query.Encode())
	if err != nil {
		return nil, err
	}
	var out *SetupNow
	err = json.Unmarshal(raw, &out)
	return out, err
}

func (r *Remote) CreateTerminal(ctx context.Context, opts map[string]any) (json.RawMessage, error) {
	var out json.RawMessage
	if r.RoomLoose {
		// A room member makes their agent through the room's message route (main/room/room-make.ts): the
		// door says who made it, and the room places and names it (room_make.go asks until it hears).
		return r.roomMake(ctx, roomMakeBody(opts))
	}
	r.mu.Lock()
	path := seated("/api/terminals", r.seat)
	r.mu.Unlock()
	err := r.API.Do(ctx, http.MethodPost, path, opts, &out)
	return out, err
}

func (r *Remote) AddNode(ctx context.Context, node map[string]any) (json.RawMessage, error) {
	var out json.RawMessage
	r.mu.Lock()
	path := seated("/api/nodes", r.seat)
	r.mu.Unlock()
	err := r.API.Do(ctx, http.MethodPost, path, node, &out)
	return out, err
}

// roomMakeBody is a box's new-agent options as a room make: the harness, its tune, the words, and
// whether the Active board's waiting words go in with them.
func roomMakeBody(opts map[string]any) map[string]any {
	body := map[string]any{"make": "agent", "preset": opts["preset"], "text": opts["prompt"]}
	if tune, ok := opts["tune"]; ok {
		body["tune"] = tune
	}
	if _, ok := opts["loose"]; ok {
		body["loose"] = true
	}
	if id, ok := opts["requestId"].(string); ok && id != "" {
		body["requestId"] = id
	}
	return body
}
