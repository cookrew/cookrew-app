package source

import (
	"context"
	"time"
)

// THE "LATEST CHANGED" PUSH (latest-changed-bus.ts, main/index.ts ·
// trace:latest-watch / trace:latest-unwatch / trace:latest-changed). On the
// desktop a card that shows its record subscribes to the file watch behind it;
// the daemon then nudges the owner window with the card's id on every append,
// and the card reads at once. The slow poll stays as the backstop for anything
// fs.watch coalesces or drops (stream-bridge.ts · PUSH_BACKSTOP_MS). The watch
// is refcounted per file in main, so each follower subscribes and unsubscribes
// its own once.

// tailBackstop is the poll under a push (stream-bridge.ts · PUSH_BACKSTOP_MS).
const tailBackstop = 10 * time.Second

// latestNudges holds, per terminal, the followers to wake on trace:latest-changed.
func (o *Owner) latestNudgeAdd(id string) chan struct{} {
	ch := make(chan struct{}, 1)
	o.mu.Lock()
	if o.latestNudge == nil {
		o.latestNudge = map[string]map[chan struct{}]bool{}
	}
	if o.latestNudge[id] == nil {
		o.latestNudge[id] = map[chan struct{}]bool{}
	}
	o.latestNudge[id][ch] = true
	o.mu.Unlock()
	return ch
}

func (o *Owner) latestNudgeDrop(id string, ch chan struct{}) {
	o.mu.Lock()
	defer o.mu.Unlock()
	if set := o.latestNudge[id]; set != nil {
		delete(set, ch)
		if len(set) == 0 {
			delete(o.latestNudge, id)
		}
	}
}

// dispatchLatest takes trace:latest-changed (payload: the terminal id) and
// wakes that terminal's followers; a follower already woken is not woken twice.
func (o *Owner) dispatchLatest(channel string, args []any) bool {
	if channel != "trace:latest-changed" {
		return false
	}
	if len(args) == 0 {
		return true
	}
	id, _ := args[0].(string)
	o.mu.Lock()
	for ch := range o.latestNudge[id] {
		select {
		case ch <- struct{}{}:
		default:
		}
	}
	o.mu.Unlock()
	return true
}

// watchLatest subscribes the card's file watch; it reports whether the daemon
// took it (an older daemon without the handler leaves the follower on the poll).
func (o *Owner) watchLatest(ctx context.Context, id string) bool {
	_, err := o.invoke(ctx, "trace:latest-watch", id)
	return err == nil
}

// unwatchLatest lets go of it, even as the follower's own context ends.
func (o *Owner) unwatchLatest(id string) {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	_, _ = o.invoke(ctx, "trace:latest-unwatch", id)
}
