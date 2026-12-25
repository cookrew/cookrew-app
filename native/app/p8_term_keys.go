package app

import (
	"math"
	"time"

	"github.com/egoist/mygo/ui"
)

// The agent's keys in the prompt box's tray (VoiceBar.tsx · TermKeys, with
// touch-key-gesture.ts): a key lands on RELEASE, so a thumb that meets the row on
// its way elsewhere can slide off (past 10 px) and send nothing; held still past
// 450 ms it fires and then repeats ~14 times a second — never Escape, never
// paste, and never on a menu, where each key is checked against its screen.
// One finger owns the row: a second on another key is no chord.

const (
	tapSlopPx       = 10
	keyRepeatDelay  = 450 * time.Millisecond
	keyRepeatRate   = 70 * time.Millisecond
	gestureIdle     = "idle"
	gesturePressing = "pressing"
	gestureSliding  = "sliding"
)

// keyGestureState is touch-key-gesture.ts · KeyGestureState.
type keyGestureState struct {
	Kind    string
	Pointer int
	X, Y    float64
	Fired   bool
}

// keyGestureEvent is KeyGestureEvent: down, move, hold, up or cancel.
type keyGestureEvent struct {
	Type    string
	Pointer int
	X, Y    float64
}

// keyGestureResult is KeyGestureResult.
type keyGestureResult struct {
	State                         keyGestureState
	Fire, StartRepeat, StopRepeat bool
}

// keyGesture is touch-key-gesture.ts · keyGesture.
func keyGesture(state keyGestureState, ev keyGestureEvent, slop float64) keyGestureResult {
	still := func(next keyGestureState) keyGestureResult { return keyGestureResult{State: next} }
	if state.Kind == "" {
		state.Kind = gestureIdle
	}
	if state.Kind != gestureIdle && ev.Pointer != state.Pointer {
		return still(state)
	}
	idle := keyGestureState{Kind: gestureIdle}
	switch ev.Type {
	case "down":
		return keyGestureResult{State: keyGestureState{Kind: gesturePressing, Pointer: ev.Pointer, X: ev.X, Y: ev.Y}, StopRepeat: true}
	case "move":
		if state.Kind != gesturePressing || math.Hypot(ev.X-state.X, ev.Y-state.Y) <= slop {
			return still(state)
		}
		return keyGestureResult{State: keyGestureState{Kind: gestureSliding, Pointer: state.Pointer}, StopRepeat: true}
	case "hold":
		if state.Kind != gesturePressing || state.Fired {
			return still(state)
		}
		next := state
		next.Fired = true
		return keyGestureResult{State: next, Fire: true, StartRepeat: true}
	case "up":
		return keyGestureResult{State: idle, Fire: state.Kind == gesturePressing && !state.Fired, StopRepeat: true}
	case "cancel":
		return keyGestureResult{State: idle, StopRepeat: true}
	}
	return still(state)
}

// termKeyRow is the row's one gesture and its timers.
type termKeyRow struct {
	gesture keyGestureState
	// gen ends the timers of a gesture once another has begun.
	gen   int
	delay *time.Timer
	quit  chan struct{}
}

func (r *termKeyRow) stop() {
	r.gen++
	if r.delay != nil {
		r.delay.Stop()
		r.delay = nil
	}
	if r.quit != nil {
		close(r.quit)
		r.quit = nil
	}
}

// termKey is one key of the row: what it sends ("" for paste) and whether a hold repeats it.
type termKey struct {
	seq    string
	repeat bool
	press  func() // what a press does in place of sending seq (shell_keys.go)
}

// driveKey is TermKeys · drive: the gesture's step for the key at index i (its pointer).
func (s *Store) driveKey(to string, i int, key termKey, ev keyGestureEvent, svc ui.Services) {
	row := &s.pr.termKeys
	res := keyGesture(row.gesture, ev, tapSlopPx)
	row.gesture = res.State
	if res.StopRepeat {
		row.stop()
	}
	menu := s.liveMenu(to) != nil
	if res.Fire {
		if key.press != nil {
			key.press()
		} else if key.seq == "" {
			s.pasteKey(svc, to)
		} else {
			s.trayKey(to, key.seq)
		}
	}
	// Not on a menu: each key is checked against its screen, so a hold's would queue.
	if res.StartRepeat && key.seq != "" && !menu {
		gen, seq := row.gen, key.seq
		quit := make(chan struct{})
		row.quit = quit
		go func() {
			t := time.NewTicker(keyRepeatRate)
			defer t.Stop()
			for {
				select {
				case <-s.ctx.Done():
					return
				case <-quit:
					return
				case <-t.C:
					s.update(func() {
						if row.gen == gen && key.press != nil {
							key.press()
						} else if row.gen == gen {
							s.typeKeys(to, seq)
						}
					})
				}
			}
		}()
	}
	// Armed only for the keys that repeat: a leaned-on Escape stays one Escape.
	if ev.Type == "down" && key.repeat {
		gen := row.gen
		row.delay = time.AfterFunc(keyRepeatDelay, func() {
			s.update(func() {
				if row.gen == gen {
					s.driveKey(to, i, key, keyGestureEvent{Type: "hold", Pointer: i}, svc)
				}
			})
		})
	}
}

// termKeyInput turns the key's pointer into the gesture's events.
func (s *Store) termKeyInput(to string, i int, key termKey, svc ui.Services) func(ui.InputEvent) bool {
	return func(ev ui.InputEvent) bool {
		switch {
		case ev.Kind == ui.InputPointerDown && ev.Button == 0:
			s.driveKey(to, i, key, keyGestureEvent{Type: "down", Pointer: i, X: float64(ev.X), Y: float64(ev.Y)}, svc)
		case ev.Kind == ui.InputPointerMove && ev.Button == 0:
			s.driveKey(to, i, key, keyGestureEvent{Type: "move", Pointer: i, X: float64(ev.X), Y: float64(ev.Y)}, svc)
		case ev.Kind == ui.InputPointerUp && ev.Canceled:
			// The window lost the keyboard, or the key is built no more: a held key dies with it.
			s.driveKey(to, i, key, keyGestureEvent{Type: "cancel", Pointer: i}, svc)
		case ev.Kind == ui.InputPointerUp && ev.Button == 0:
			s.driveKey(to, i, key, keyGestureEvent{Type: "up", Pointer: i}, svc)
		default:
			return false
		}
		return true
	}
}
