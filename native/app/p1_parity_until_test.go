package app

import (
	"time"

	"github.com/egoist/mygo/ui"
)

// until renders and applies the store's updates until ok holds. settle waits
// for a quiet spell, which is not the same thing: a read that starts only after
// another has landed (the lock's names, account:approvals, follow its status)
// can come after the quiet window on a busy machine — the merged tree's gate,
// 12-02, load 17, shot "A device is waiting" where the renderer says "Fixture
// phone is waiting".
func (h *p1Harness) until(what string, ok func() bool) {
	h.t.Helper()
	deadline := time.After(10 * time.Second * testSlow)
	for !ok() {
		ui.Render(h.s.View, 1180, 760, 1)
		select {
		case fn := <-h.updates:
			fn()
		case <-time.After(20 * time.Millisecond):
		case <-deadline:
			h.t.Fatalf("waited 10s for %s", what)
		}
	}
}
