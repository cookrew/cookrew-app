//go:build !js

package app

import "github.com/egoist/mygo/ui"

func p2ReplicaFlag() (bool, string, bool, bool) { return false, "", false, false }
func (s *Store) p2ReplicaRect(string, ui.Rect)  {}
func (s *Store) p2ReplicaCall(string, ...any)   {}
func (s *Store) p2ReplicaRemove()               {}
