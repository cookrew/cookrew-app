//go:build !(js && wasm)

package app

// WatchBuildReload: a window of the desktop is never stale against itself.
func (s *Store) WatchBuildReload() {}
