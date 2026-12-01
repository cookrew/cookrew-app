package app

import (
	"encoding/json"
	"image"
	"testing"
)

// Two account events, one plain and one a consequence: the toasts, newest on top.
func TestP1ParityAccountToasts(t *testing.T) {
	s, settle := p5Store(t)
	s.stop = StopWorkspaces
	settle()
	s.addAccountToast(json.RawMessage(`{"kind":"joined","sentence":"Fixture phone joined your account."}`))
	s.addAccountToast(json.RawMessage(`{"kind":"revoked","sentence":"Old laptop was signed out of your account. It can no longer reach this Mac."}`))
	p5Shot(t, "toasts", s, 1180, 760, image.Rect(4, 636, 364, 756), 4.5, 0.06)
}
