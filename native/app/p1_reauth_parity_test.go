package app

import (
	"context"
	"image"
	"testing"
	"time"
)

// p1TokenDoor is a machine that offers no account's way in: only the token form.
type p1TokenDoor struct{ fakeDoor }

func (d *p1TokenDoor) Offer(context.Context) *pairOffer { return nil }

// The pairing gate over everything: unpaired (the token form) and read-only.
func TestP1ParityReauth(t *testing.T) {
	for _, tc := range []struct{ name, scope string }{{"reauth", "none"}, {"reauthro", "read-only"}} {
		t.Run(tc.name, func(t *testing.T) {
			s, settle := p5Store(t)
			s.stop = StopWorkspaces
			settle()
			s.account.reauth.door = &p1TokenDoor{}
			s.account.reauth.blocked = tc.scope
			// The account's way in is asked for once, off the frame; wait for its answer.
			s.readReauthAccount()
			for end := time.Now().Add(3 * time.Second); s.account.reauth.kind == "asking" && time.Now().Before(end); time.Sleep(10 * time.Millisecond) {
				settle()
			}
			// The card's own rect: the veil around it is blurred in the renderer (backdrop-filter).
			p5Shot(t, tc.name, s, 1180, 760, image.Rect(380, 271, 800, 489), 4.5, 0.06)
		})
	}
}
