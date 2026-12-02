//go:build !(js && wasm)

package app

// p7RoomCopyText is the clipboard a native window has not got yet: COPY LINK
// then says it could not, and the row shows the link whole to copy by hand.
func p7RoomCopyText(string) bool { return false }
