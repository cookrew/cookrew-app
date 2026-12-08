package source

import (
	"context"
	"fmt"
	"net/http"
)

// THE MAC'S LOOPBACK PAGES ON THE OWNER'S PHONE (loopback-forward.ts): a card
// at http://127.0.0.1:<port> is a page of the Mac, so the phone serves it on
// its own loopback and hands every request here, to the Mac's POST
// /api/loopback/<port>, which asks its 127.0.0.1:<port> and answers. The
// owner's devices only, never on the plain relay line (mobile-api.ts).

// LoopRequest is one request of the page, as loopback-forward.ts · LoopbackRequest reads it.
type LoopRequest struct {
	Method  string      `json:"method"`
	Path    string      `json:"path"` // path and query, starting with "/"
	Headers [][2]string `json:"headers"`
	Body    string      `json:"body,omitempty"` // base64
}

// LoopAnswer is the Mac's page's answer (loopback-forward.ts · LoopbackAnswer).
type LoopAnswer struct {
	Status  int         `json:"status"`
	Headers [][2]string `json:"headers"`
	Body    string      `json:"body"` // base64
}

// MacLoopback reaches the Mac's loopback ports.
type MacLoopback interface {
	Loopback(ctx context.Context, port int, req LoopRequest) (LoopAnswer, error)
}

func (r *Remote) Loopback(ctx context.Context, port int, req LoopRequest) (LoopAnswer, error) {
	if req.Headers == nil {
		req.Headers = [][2]string{}
	}
	var answer LoopAnswer
	err := r.API.Do(ctx, http.MethodPost, fmt.Sprintf("/api/loopback/%d", port), req, &answer)
	return answer, err
}
