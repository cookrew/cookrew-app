package source

import (
	"context"
	"encoding/json"
	"net/url"
	"strconv"
	"time"

	"github.com/cookrew/cookrew-app/native/core/api"
)

// An agent's transcript, its turns as blocks (renderer/src/stream): the
// stream's opening (its index and its newest turn), a window of whole turns
// by identity, and the newest turn as it changes.

// Cursor is a window of turns: after or before an identity, at most Limit.
type Cursor struct {
	After  string `json:"after,omitempty"`
	Before string `json:"before,omitempty"`
	Limit  int    `json:"limit,omitempty"`
}

// Transcripts is what a source offers the chat look.
type Transcripts interface {
	StreamOpen(ctx context.Context, terminalID string) (json.RawMessage, error)
	StreamBlocks(ctx context.Context, terminalID string, c Cursor) (json.RawMessage, error)
	// FollowTail gives the newest turn (a StreamTail) as it changes, until ctx ends.
	FollowTail(ctx context.Context, terminalID string, fn func(json.RawMessage))
}

// tailEvery is the desktop's poll of the newest turn (stream-bridge.ts · POLL_ONLY_MS).
const tailEvery = 3 * time.Second

func (o *Owner) StreamOpen(ctx context.Context, id string) (json.RawMessage, error) {
	return o.invoke(ctx, "stream:open", id)
}

// TranscriptOpening is an optional opening that also asks for the newest full page.
type TranscriptOpening interface {
	StreamOpenWithWindow(context.Context, string) (json.RawMessage, error)
}

func (o *Owner) StreamOpenWithWindow(ctx context.Context, id string) (json.RawMessage, error) {
	return o.invoke(ctx, "stream:open", id, true)
}

func (o *Owner) StreamBlocks(ctx context.Context, id string, c Cursor) (json.RawMessage, error) {
	return o.invoke(ctx, "stream:blocks", id, c)
}

// FollowTail reads the newest turn at once, again each time the daemon says the
// card's record changed (trace:latest-changed, latest_watch.go), and on a poll
// under it: the backstop's 10 s while the push is held, the 3 s poll where the
// daemon has no watch to give.
func (o *Owner) FollowTail(ctx context.Context, id string, fn func(json.RawMessage)) {
	nudge := o.latestNudgeAdd(id) // before the watch: no append between them goes unheard
	defer o.latestNudgeDrop(id, nudge)
	every := tailEvery
	if o.watchLatest(ctx, id) {
		every = tailBackstop
		defer o.unwatchLatest(id)
	}
	t := time.NewTicker(every)
	defer t.Stop()
	var last string
	for {
		if tail, err := o.invoke(ctx, "stream:tail", id); err == nil && string(tail) != last && string(tail) != "null" {
			last = string(tail)
			fn(tail)
		}
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		case <-nudge:
		}
	}
}

func streamPath(id, leaf string) string {
	return "/api/terminal/" + url.PathEscape(id) + "/stream" + leaf
}

func (r *Remote) StreamOpen(ctx context.Context, id string) (json.RawMessage, error) {
	return r.get(ctx, streamPath(id, "/open"))
}

func (r *Remote) StreamOpenWithWindow(ctx context.Context, id string) (json.RawMessage, error) {
	return r.get(ctx, streamPath(id, "/open?window=1"))
}

// StreamBlocks always sends a limit: GET /stream without one is the pane's mirror (stream-http.ts · query).
func (r *Remote) StreamBlocks(ctx context.Context, id string, c Cursor) (json.RawMessage, error) {
	q := url.Values{}
	if c.After != "" {
		q.Set("after", c.After)
	}
	if c.Before != "" {
		q.Set("before", c.Before)
	}
	limit := c.Limit
	if limit <= 0 {
		limit = 20
	}
	q.Set("limit", strconv.Itoa(limit))
	return r.get(ctx, streamPath(id, "?"+q.Encode()))
}

// FollowTail reads /stream/live: its tail events.
func (r *Remote) FollowTail(ctx context.Context, id string, fn func(json.RawMessage)) {
	r.API.Events(ctx, api.StreamOptions{
		Path: streamPath(id, "/live"),
		OnEvent: func(e api.Event) {
			if e.Name == "tail" {
				fn(append(json.RawMessage(nil), e.Data...))
			}
		},
	})
}
