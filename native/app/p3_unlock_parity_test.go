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

// p3ApproverSource answers for asks to unlock this Mac (the grant prompt's).
type p3ApproverSource struct{ parityDeskSource }

func (p3ApproverSource) GrantPending(context.Context) (json.RawMessage, error) { return nil, nil }
func (p3ApproverSource) GrantDecide(context.Context, string, bool) (json.RawMessage, error) {
	return nil, nil
}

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
	words := []string{"amber", "river", "stone", "lamp", "owl", "tide"}
	t.Run("grant-sheet", func(t *testing.T) {
		s := p3Store(t, StopWorkspaces)
		s.use.grant = &grantSheetState{phase: grantPhase{Kind: "waiting", Words: words}}
		p3Shot(t, "grant-sheet", s, image.Rect(350, 271, 830, 489), 4.5, .06)
	})
	t.Run("grant-prompt", func(t *testing.T) {
		s := p3Store(t, StopWorkspaces)
		s.src = p3ApproverSource{}
		s.use.prompt.asks = []grantPending{{ID: "g1", Name: "Kim’s iPhone", Words: words, AskedAt: 1, Until: 1e15}}
		p3Shot(t, "grant-prompt", s, image.Rect(364, 291, 816, 469), 4.5, .06)
	})
}
