package app

import (
	"context"
	"encoding/json"
	"slices"
	"strings"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// AN AGENT'S STEP IN THE DESKTOP'S OWN WEB VIEW (owner 12-07, option A step 2;
// the daemon's native-page-driver.ts). While this app holds a card in its web
// view, the daemon sends the agents' page verbs here instead of to the card's
// Chrome: an expression to evaluate, a trusted click at a viewport point, or a
// capture of what the view shows. One engine per card at a time.

// NativeOp is one step: Op is "eval" (Expr), "click" (X, Y in the page's
// viewport, CSS pixels) or "capture".
type NativeOp struct {
	Op   string  `json:"op"`
	Expr string  `json:"expr"`
	X    float64 `json:"x"`
	Y    float64 `json:"y"`
}

const (
	nativeRunTimeout   = 12 * time.Second
	nativeHeldEvery    = 3 * time.Second
	nativeHeldLooksFor = 500 * time.Millisecond
)

// runNative is a browser:native-run (UI thread): done off it, answered to the daemon.
func (s *Store) runNative(raw json.RawMessage) {
	var req struct {
		ID   string `json:"id"`
		Card string `json:"card"`
		NativeOp
	}
	drv, ok := s.src.(source.NativeDriver)
	if !ok || json.Unmarshal(raw, &req) != nil || req.ID == "" {
		return
	}
	native, ctx := s.Native, s.ctx
	go func() {
		value, failure := runNativeOp(ctx, native, req.Card, req.NativeOp)
		answerCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
		defer cancel()
		drv.NativeResult(answerCtx, req.ID, value, failure)
	}()
}

func runNativeOp(ctx context.Context, native NativePages, card string, op NativeOp) (any, string) {
	if native == nil {
		return nil, "this app has no web view"
	}
	runCtx, cancel := context.WithTimeout(ctx, nativeRunTimeout)
	defer cancel()
	value, err := native.Run(runCtx, card, op)
	if err != nil {
		return nil, err.Error()
	}
	return value, ""
}

// ReportNativeHolds tells the daemon which cards this app's web views hold:
// at once when that changes, and again every few seconds, since the daemon
// believes a hold only as long as it keeps hearing it.
func ReportNativeHolds(ctx context.Context, native NativePages, drv source.NativeDriver) {
	if native == nil || drv == nil {
		return
	}
	tick := time.NewTicker(nativeHeldLooksFor)
	defer tick.Stop()
	var said []NativeHold
	var saidAt time.Time
	for {
		held := native.Held()
		slices.SortFunc(held, func(a, b NativeHold) int { return strings.Compare(a.Card, b.Card) })
		if !slices.Equal(held, said) || time.Since(saidAt) >= nativeHeldEvery {
			sayCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
			if drv.NativeHeld(sayCtx, append([]NativeHold{}, held...)) == nil {
				said, saidAt = held, time.Now()
			}
			cancel()
		}
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
	}
}
