//go:build js && wasm

package app

import "syscall/js"

// p7RoomCopyText is clipboard.writeText, as InviteLinkRow's COPY LINK asks it:
// true when the clipboard took the words.
func p7RoomCopyText(text string) bool {
	clip := js.Global().Get("navigator").Get("clipboard")
	if clip.Type() != js.TypeObject || clip.Get("writeText").Type() != js.TypeFunction {
		return false
	}
	got := m17AwaitValue(clip.Call("writeText", text))
	return got.Type() == js.TypeUndefined
}
