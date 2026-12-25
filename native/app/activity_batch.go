package app

import (
	"context"
	"encoding/json"
)

// ACTIVITY IS FOLDED IN BATCHES (owner 12-20: the app held most of a core while nobody touched
// it). Every terminal's activity came as its own update, and an update builds the whole page:
// with a dozen agents working the stream carries 16 a second, most of them one terminal's
// line count moving on. They are decoded off the UI's thread and wait in the stream's line
// with every other change that can wait (stream_line.go): the first after a quiet stretch is
// folded at once, the ones that follow together, in the order they came.

// hearActivity takes one terminal's activity off the stream and puts it in the line.
func (s *Store) hearActivity(ctx context.Context, update Updater, payload json.RawMessage) {
	var a Activity
	if json.Unmarshal(payload, &a) != nil || a.TerminalID == "" {
		return
	}
	s.stream.hear(update, func() { s.foldActivity(ctx, a) }, true)
}

// foldActivity folds one terminal's activity into the page, on the UI's thread.
func (s *Store) foldActivity(ctx context.Context, a Activity) {
	if ctx.Err() != nil || s.aheadReport(a) {
		return
	}
	s.slipHeardActivity(a)
	s.putActivity(a)
	s.heardActivity(a)
}
