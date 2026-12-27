package api

import (
	"context"
	"io"
	"sync"
	"time"
)

// GrowingReadLimit bounds a read even on a line that never goes quiet.
const GrowingReadLimit = 2 * time.Minute

// growingReadSilence is how long such a read may bring nothing (Client.ReadSilence).
const growingReadSilence = 15 * time.Second

// readGrowing bounds a request by silence from the first knock until the last
// read. The caller's context still bounds the total time and owns cancellation.
func readGrowing[T any](parent context.Context, silence time.Duration, read func(context.Context, func()) (T, error)) (T, error) {
	ctx, cancel := context.WithCancelCause(parent)
	defer cancel(nil)
	var mu sync.Mutex
	due := time.Now().Add(silence)
	var timer *time.Timer
	mu.Lock()
	timer = time.AfterFunc(silence, func() {
		mu.Lock()
		defer mu.Unlock()
		if ctx.Err() != nil {
			return
		}
		if left := time.Until(due); left > 0 {
			timer.Reset(left)
			return
		}
		cancel(context.DeadlineExceeded)
	})
	mu.Unlock()
	defer timer.Stop()
	answer, err := read(ctx, func() {
		mu.Lock()
		due = time.Now().Add(silence)
		mu.Unlock()
	})
	if err != nil && context.Cause(ctx) != nil {
		return answer, context.Cause(ctx)
	}
	return answer, err
}

type progressReader struct {
	r        io.Reader
	progress func()
}

func (p progressReader) Read(b []byte) (int, error) {
	n, err := p.r.Read(b)
	if n > 0 {
		p.progress()
	}
	return n, err
}

// GetTaggedGrowing is GetTagged for a body that may take a long time even
// though it is still arriving. A stalled read has the ordinary deadline error.
func (c *Client) GetTaggedGrowing(ctx context.Context, path, tag string) (Tagged, error) {
	ctx, cancel := context.WithTimeout(ctx, GrowingReadLimit)
	defer cancel()
	silence := c.ReadSilence
	if silence <= 0 {
		silence = growingReadSilence
	}
	return readGrowing(ctx, silence, func(ctx context.Context, progress func()) (Tagged, error) {
		return c.getTagged(ctx, path, tag, progress)
	})
}
