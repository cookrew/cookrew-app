//go:build !(js && wasm)

package app

// M17: off a page there is no console to reload — the desktop's own updates
// are the ⋯ menu's (update:status, UpdateRow.tsx).

func m17NewerSource() (struct{}, bool) { return struct{}{}, false }
func m17OwnBuild() string              { return "" }
func m17ServedBuild() string           { return "" }
func m17ReloadPage()                   {}
