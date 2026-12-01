//go:build js && wasm

package app

import "syscall/js"

// WatchBuildReload is machine-session.ts's onVisibility and reload, for the page's store.
func (s *Store) WatchBuildReload() {
	doc := js.Global().Get("document")
	doc.Call("addEventListener", "visibilitychange", js.FuncOf(func(js.Value, []js.Value) any {
		if s.update != nil {
			s.update(func() {
				if s.reloadOnSight() {
					js.Global().Get("location").Call("reload")
				}
			})
		}
		return nil
	}))
}
