package app

import (
	"context"
	"encoding/json"
	"image"
	"testing"
)

// The unlock sheet (use/UnlockSheet.tsx · UnlockSheetView in UnlockDialog),
// in remote.css's dark dialog. Data: ref-p3-shots.mjs · unlock-password /
// unlock-code — the view's own props, mounted on the reference page.

// p3GrantSource can set unlock up from here (the code state's first button).
type p3GrantSource struct{ parityDeskSource }

func (p3GrantSource) GrantAsk(context.Context, string) (json.RawMessage, error) { return nil, nil }
func (p3GrantSource) GrantReveal(context.Context, string, string, string) (json.RawMessage, error) {
	return nil, nil
}
func (p3GrantSource) GrantStatus(context.Context, string) (json.RawMessage, error) { return nil, nil }

func TestP3ParityUnlock(t *testing.T) {
	t.Run("password", func(t *testing.T) {
		s := p3Store(t, StopWorkspaces)
		s.use.unlock = &unlockSheetState{way: "ready", ownPage: true, shown: &shownKey{trust: "known", rememberable: true}}
		p3Shot(t, "unlock-password", s, image.Rect(350, 272, 830, 488), 4.5, .06)
	})
	t.Run("code", func(t *testing.T) {
		s := p3Store(t, StopWorkspaces)
		s.src = p3GrantSource{}
		s.use.unlock = &unlockSheetState{way: "needs-code", stale: true}
		p3Shot(t, "unlock-code", s, image.Rect(350, 136, 830, 624), 4.5, .06)
	})
}
