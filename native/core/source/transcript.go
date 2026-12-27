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
	// Light asks for turns without the words of their steps (shared/stream-light.ts). A machine
	// that does not know it answers whole turns.
	Light bool `json:"light,omitempty"`
}

// Transcripts is what a source offers the chat look.
type Transcripts interface {
	StreamOpen(ctx context.Context, terminalID string) (json.RawMessage, error)
	StreamBlocks(ctx context.Context, terminalID string, c Cursor) (json.RawMessage, error)
	// FollowTail gives the newest turn (a StreamTail) as it changes, until ctx ends; light, without its steps' words.
	FollowTail(ctx context.Context, terminalID string, light bool, fn func(json.RawMessage))
}

// tailEvery is the desktop's poll of the newest turn (stream-bridge.ts · POLL_ONLY_MS).
const tailEvery = 3 * time.Second

func (o *Owner) StreamOpen(ctx context.Context, id string) (json.RawMessage, error) {
	return o.invoke(ctx, "stream:open", id)
}

// TranscriptOpening is an optional opening that also asks for the newest page, its turns light. Asked
// with the tag of the opening held, a machine whose conversation did not move sends nothing again.
type TranscriptOpening interface {
	StreamOpenWithWindow(ctx context.Context, terminalID, tag string) (api.Tagged, error)
}

// The machine's own window asks over no line: its opening is whole each time.
func (o *Owner) StreamOpenWithWindow(ctx context.Context, id, _ string) (api.Tagged, error) {
	raw, err := o.invoke(ctx, "stream:open", id, true, true)
	return api.Tagged{Body: raw}, err
}

func (o *Owner) StreamBlocks(ctx context.Context, id string, c Cursor) (json.RawMessage, error) {
	return o.invoke(ctx, "stream:blocks", id, c)
}

// FollowTail reads the newest turn at once, again each time the daemon says the
// card's record changed (trace:latest-changed, latest_watch.go), and on a poll
// under it: the backstop's 10 s while the push is held, the 3 s poll where the
// daemon has no watch to give.
func (o *Owner) FollowTail(ctx context.Context, id string, light bool, fn func(json.RawMessage)) {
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
		if tail, err := o.invoke(ctx, "stream:tail", id, light); err == nil && string(tail) != last && string(tail) != "null" {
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

func (r *Remote) StreamOpenWithWindow(ctx context.Context, id, tag string) (api.Tagged, error) {
	return r.API.GetTagged(ctx, r.seatedPath(streamPath(id, "/open?window=1&light=1")), tag)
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
	if c.Light {
		q.Set("light", "1")
	}
	return r.get(ctx, streamPath(id, "?"+q.Encode()))
}

// FollowTail reads /stream/live: the newest turn whole, then what it gained (tail_grown.go). When
// what is held and what the machine counts differ, it connects again for whole turns only, as an
// older machine sends them.
func (r *Remote) FollowTail(ctx context.Context, id string, light bool, fn func(json.RawMessage)) {
	path := "/live"
	if light {
		path += "?light=1"
	}
	ask := path + map[bool]string{true: "&", false: "?"}[light] + "grow=1"
	for {
		link, stop := context.WithCancel(ctx)
		agree := true
		var held *heldTail
		r.API.Events(link, api.StreamOptions{
			Path: streamPath(id, ask),
			OnEvent: func(e api.Event) {
				if !agree {
					return
				}
				switch e.Name {
				case "tail":
					whole := append(json.RawMessage(nil), e.Data...)
					held = heldOf(whole)
					fn(whole)
				case "grown":
					next, whole, ok := held.grown(e.Data)
					if !ok {
						agree = false
						stop()
						return
					}
					held = next
					fn(whole)
				}
			},
		})
		stop()
		if agree || ctx.Err() != nil {
			return
		}
		ask = path
	}
}
