package app

import "strings"

// p2KeysGoAlone is raw-input-queue.ts · goesAlone, the lane's boundary rule:
// a chunk that carries an Enter (CR or LF) and a lone Esc each leave as a write
// of their own, never joined to the keys queued around them (runKeys).
//
// Joining changes what the other end reads. An Esc with more bytes behind it in
// the same write is no Escape key: a TUI reads it as the start of a sequence (Alt,
// or the paste marker it runs into), so it interrupts nothing, and a bracketed
// paste led by it is not a paste — its lines can land one prompt at a time. The
// daemon also takes each write whole (pane-input.ts · noteKeyboard calls one that
// starts with an Esc the terminal's own talk, so words joined behind an Esc were
// never the person's typing), and the renderer's lane keeps an Enter's chunk to a
// request of its own for the same reason.
func p2KeysGoAlone(data string) bool {
	return data == "\x1b" || strings.ContainsAny(data, "\r\n")
}
