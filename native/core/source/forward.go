package source

import (
	"context"
	"fmt"
	"net/http"
)

// A PORT OF THE MAC IN THE OWNER'S OWN BROWSER (B1, native/OPEN-IN-BROWSER.md
// §5; name-forward.ts). The Mac mints a one-time claim for its loopback port
// and names it may be spent on — `p<port>--<address>.<id>.d.cookrew.dev`, one
// per address it publishes (LAN, tailnet) — and the app hands the first name
// this device can reach to the system browser. The owner's devices only, never
// on the plain relay line (mobile-api.ts · /api/forward/<port>).

// ForwardClaim is name-forward.ts · MintAnswer.
type ForwardClaim struct {
	Names     []string `json:"names"`
	Port      int      `json:"port"`  // the Mac's TLS port the names are served on
	Claim     string   `json:"claim"` // "/__cookrew/claim?t=…", spent once
	ExpiresAt int64    `json:"expiresAt"`
}

// MacForward mints claims for the Mac's loopback ports.
type MacForward interface {
	ForwardClaim(ctx context.Context, port int, path string) (ForwardClaim, error)
}

func (r *Remote) ForwardClaim(ctx context.Context, port int, path string) (ForwardClaim, error) {
	var claim ForwardClaim
	err := r.API.Do(ctx, http.MethodPost, fmt.Sprintf("/api/forward/%d", port), map[string]string{"path": path}, &claim)
	return claim, err
}
