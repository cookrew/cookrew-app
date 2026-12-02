package app

import "time"

// workspace-arrival.ts: ONE CALM MESSAGE AFTER A WORKSPACE IS MADE. The
// device that asked for the workspace holds the burst its create sets off
// (created, switched, the first terminals) and says one thing instead; another
// screen hears the plain events. The toast layer draws the message as an
// "announced" toast that lingers twelve seconds (EventToast.tsx · ANNOUNCE_MS).

const (
	arrivalHoldMS = 4000
	announceMS    = 12_000
	announcedType = "announced"
)

var arrivalBurst = map[string]bool{"workspace.created": true, "workspace.switched": true, "terminal.created": true, "terminal.recruited": true}

// beginArrival is beginArrival: this device is about to make a workspace.
func (s *Store) beginArrival(now int64) { s.shell.arrivalUntil = now + arrivalHoldMS }

// endArrival is endArrival: the create was refused, nothing to hold.
func (s *Store) endArrival() { s.shell.arrivalUntil = 0 }

// heldForArrival is heldForArrival: is this event part of the burst being replaced?
func (s *Store) heldForArrival(typ string, now int64) bool {
	return now < s.shell.arrivalUntil && arrivalBurst[typ]
}

// announce is the layer's onAnnounce: one toast, newest first, its clock set so it lingers.
func (s *Store) announce(title, detail string, now int64) {
	sh := &s.shell
	sh.toastSeq++
	var d *string
	if detail != "" {
		d = &detail
	}
	t := &eventToast{key: sh.toastSeq, typ: announcedType, entityName: title, details: d, count: 1, lastAt: now + announceMS - toastDismissMS}
	sh.toasts = append([]*eventToast{t}, sh.toasts...)
	if len(sh.toasts) > toastMax {
		sh.toasts = sh.toasts[:toastMax]
	}
}

func nowMilli() int64 { return time.Now().UnixMilli() }
