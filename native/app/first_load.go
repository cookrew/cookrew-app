package app

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// THE FIRST READ OF THE WORKSPACE AND ITS LIST (Store.Run).
//
// Both reads shared one 15 s limit and were never made again. A daemon that answered
// late (23 s to listen on a slow Linux sandbox, 2026-12-04) failed the first at the
// limit and the second at once on the spent limit; the screen kept "context deadline
// exceeded", and had no workspace state, until something in the workspace changed.
//
// Now each try has a limit of its own, and a read whose failure means "not answering
// yet" (a limit reached, a network timeout) is made again, waiting longer each time.
// A push that brings the same thing first (stateRev, listRev) ends its tries, as it
// always won over the read. An error a try put on screen goes when its read lands.

// firstLoadLimit bounds one try; firstLoadRetry is the first wait between tries,
// doubling up to firstLoadMaxWait. Tests shorten them.
var (
	firstLoadLimit   = 15 * time.Second
	firstLoadRetry   = time.Second
	firstLoadMaxWait = 15 * time.Second
)

// readOutcome is what one try came to.
type readOutcome int

const (
	readDone   readOutcome = iota // read and applied, or something newer already was
	readRetry                     // not answering yet: try again
	readFailed                    // an answer that another try would not change
)

// notAnsweringYet says a failed read may succeed if made again: it ran out of time.
func notAnsweringYet(err error) bool {
	if errors.Is(err, context.DeadlineExceeded) {
		return true
	}
	var netErr net.Error
	return errors.As(err, &netErr) && netErr.Timeout()
}

// firstLoad reads the workspace, then the list, until each has landed, been
// superseded by a push, or failed for good, or ctx ends.
func (s *Store) firstLoad(ctx context.Context, src source.Source, update Updater, stateRev, listRev uint64) {
	needState, needList := true, true
	listShown := ""
	for wait := firstLoadRetry; ; wait = min(2*wait, firstLoadMaxWait) {
		if needState {
			raw, err := tryRead(ctx, src.Workspace)
			outcome := onUI(ctx, update, func() readOutcome {
				if ctx.Err() != nil || s.stateRev != stateRev || s.pending {
					return readDone
				}
				if err != nil {
					s.Err = err.Error()
					return failedOrRetry(err)
				}
				s.applyWorkspace(raw) // clears s.Err
				return readDone
			})
			needState = outcome == readRetry
		}
		if needList {
			raw, err := tryRead(ctx, src.Workspaces)
			outcome := onUI(ctx, update, func() readOutcome {
				if ctx.Err() != nil || s.listRev != listRev || s.pending {
					return readDone
				}
				if err != nil {
					if s.Err == "" || s.Err == listShown {
						s.Err, listShown = err.Error(), err.Error()
					}
					return failedOrRetry(err)
				}
				s.applyList(raw)
				if listShown != "" && s.Err == listShown {
					// The list's own error, from a try of ours; a landed workspace read
					// clears its own (applyWorkspace).
					s.Err = ""
				}
				return readDone
			})
			needList = outcome == readRetry
		}
		if !needState && !needList {
			return
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(wait):
		}
	}
}

func failedOrRetry(err error) readOutcome {
	if notAnsweringYet(err) {
		return readRetry
	}
	return readFailed
}

// tryRead is one read under its own limit.
func tryRead(ctx context.Context, read func(context.Context) (json.RawMessage, error)) (json.RawMessage, error) {
	try, cancel := context.WithTimeout(ctx, firstLoadLimit)
	defer cancel()
	return read(try)
}

// onUI runs fn on the UI thread (update) and waits for its answer; readDone when the
// store's ctx ends first, as nothing more is wanted then.
func onUI(ctx context.Context, update Updater, fn func() readOutcome) readOutcome {
	answer := make(chan readOutcome, 1)
	update(func() { answer <- fn() })
	select {
	case got := <-answer:
		return got
	case <-ctx.Done():
		return readDone
	}
}
