//go:build !js

package app

var p2ReplicaBootCard string

// On a desktop (and a phone) the page replica is a web view inside native UI
// (docs/ui/web-view.md · ui.WebView), not a DOM staged over a canvas: this
// prototype is the console's alone, so nothing here runs and the flag is off.
func p2ReplicaFlagImpl() bool          { return false }
func (s *Store) p2ReplicaPlace()       {}
func (s *Store) p2ReplicaFeed(string)  {}
func (s *Store) p2ReplicaSend(string)  {}
func (s *Store) p2ReplicaPhase(string) {}
