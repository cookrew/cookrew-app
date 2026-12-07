// Package deskclip is the system clipboard's text as the app hands it to the
// daemon where the daemon has no way to it of its own: on Windows there is no
// pbcopy or pbpaste (W3, native/WINDOWS-W3.md; core/shell · Clipboard). It is
// MyGo's clipboard, text/plain — CF_UNICODETEXT on Windows — so any program's
// text reads whole, Chinese and characters outside the BMP included.
//
// Its own package, so that its Windows test can run the app's loop (MyGo's
// clipboard is the main thread's) without any other package's tests under it.
package deskclip

import (
	"errors"
	"time"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/transfer"
)

// tries is how many times a read or write is made: another program may hold
// the clipboard open for a moment (Windows' OpenClipboard), and a retry is
// cheaper than a copy that never reaches the viewer.
const tries = 3

// Text is the text the clipboard holds, "" when it holds none.
func Text() (string, error) {
	var err error
	for i := 0; i < tries; i++ {
		var b []byte
		b, err = mygo.Clipboard.ReadFormat(transfer.Text)
		if errors.Is(err, transfer.ErrFormat) {
			return "", nil // a picture, files, or nothing at all
		}
		if err == nil {
			return string(b), nil
		}
		time.Sleep(25 * time.Millisecond)
	}
	return "", err
}

// SetText puts text on the clipboard, in place of what it held.
func SetText(text string) error {
	var err error
	for i := 0; i < tries; i++ {
		if err = mygo.Clipboard.Write(transfer.TextData(text)); err == nil {
			return nil
		}
		time.Sleep(25 * time.Millisecond)
	}
	return err
}
