package api

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"sync"
)

// Stream holds one event stream at path open until it ends, ctx ends or it
// fails, with no reconnecting: a caller that must not open a second session
// by redialling on its own (the socket bridge, renderer rtc-plane.ts ·
// openBridgedSocket) answers every end itself. opened is called once the
// answer's headers say 2xx.
func (c *Client) Stream(ctx context.Context, path string, emit func(Event), opened func()) error {
	if opened == nil {
		opened = func() {}
	}
	return c.streamOnce(ctx, path, emit, opened, nil, 0, nil, nil)
}

// PostStream POSTs in as JSON and reads the answer as an event stream until it
// ends or ctx does: a call whose answer comes in pieces (the Mac's loopback,
// live: loopback-live.ts). A refusal is an *HTTPError with its body.
func (c *Client) PostStream(ctx context.Context, path string, in any, emit func(Event)) error {
	b, err := json.Marshal(in)
	if err != nil {
		return err
	}
	req, err := c.request(ctx, http.MethodPost, path, bytes.NewReader(b))
	if err != nil {
		return err
	}
	req.Header.Set("Accept", "text/event-stream")
	res, err := c.HTTP.Do(req)
	if err != nil {
		return err
	}
	// As streamOnce: close the body when ctx ends, so a pending read lets go.
	closeBody := sync.OnceFunc(func() { res.Body.Close() })
	stop := context.AfterFunc(ctx, closeBody)
	defer func() {
		stop()
		closeBody()
	}()
	if res.StatusCode/100 != 2 {
		msg, _ := io.ReadAll(io.LimitReader(res.Body, 4096))
		return &HTTPError{Status: res.StatusCode, Body: strings.TrimSpace(string(msg)), Plain: c.PlainRefusals}
	}
	if err := readEvents(res.Body, emit, nil); err != nil && ctx.Err() == nil {
		return err
	}
	return ctx.Err()
}
