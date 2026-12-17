package source

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"

	"github.com/cookrew/cookrew-app/native/core/api"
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

// THE LOOPBACK, LIVE (owner 12-18, L281 「先A后C」): POST /api/loopback/<port>/live
// answers the page's answer as it comes (loopback-live.ts): a head event, then the
// bytes in base64 pieces, then end, or fail. A stream that never ends (the
// coboard's /stream) is live on the phone, not one burst per answer.

// LoopHead is the page's status and headers, ahead of its bytes.
type LoopHead struct {
	Status  int         `json:"status"`
	Headers [][2]string `json:"headers"`
}

// LoopRefusal is the Mac's word that it could not ask the page (loopback-forward.ts · LoopbackRefusal).
type LoopRefusal struct {
	Reason string `json:"error"`
	Status int    `json:"status"`
}

func (e *LoopRefusal) Error() string {
	return fmt.Sprintf("the Mac could not reach the page: %s", e.Reason)
}

// ErrLoopWholeOnly: the Mac predates the live route; ask it with Loopback.
var ErrLoopWholeOnly = errors.New("this Mac answers its loopback pages whole only")

// MacLoopbackLive reaches the Mac's loopback ports with answers as they come.
type MacLoopbackLive interface {
	LoopbackLive(ctx context.Context, port int, req LoopRequest, head func(LoopHead), data func([]byte)) error
}

// LoopbackLive asks the page and hands its head, then each piece of its body, as
// they come; it returns when the answer is whole (nil), ctx ends, or the line or
// the page fails (io.ErrUnexpectedEOF for a line that dropped mid-answer).
func (r *Remote) LoopbackLive(ctx context.Context, port int, req LoopRequest, head func(LoopHead), data func([]byte)) error {
	if req.Headers == nil {
		req.Headers = [][2]string{}
	}
	var (
		whole  bool
		failed error
	)
	err := r.API.PostStream(ctx, fmt.Sprintf("/api/loopback/%d/live", port), req, func(ev api.Event) {
		if whole || failed != nil {
			return
		}
		switch ev.Name {
		case "head":
			var h LoopHead
			if e := json.Unmarshal(ev.Data, &h); e != nil {
				failed = e
				return
			}
			head(h)
		case "message":
			b, e := base64.StdEncoding.DecodeString(string(ev.Data))
			if e != nil {
				failed = e
				return
			}
			data(b)
		case "end":
			whole = true
		case "fail":
			refusal := &LoopRefusal{Reason: "unreachable", Status: http.StatusBadGateway}
			_ = json.Unmarshal(ev.Data, refusal)
			failed = refusal
		}
	})
	var refused *api.HTTPError
	switch {
	case errors.As(err, &refused) && (refused.Status == http.StatusNotFound || refused.Status == http.StatusMethodNotAllowed):
		return ErrLoopWholeOnly
	case failed != nil:
		return failed
	case whole:
		return nil
	case err != nil:
		return err
	}
	return io.ErrUnexpectedEOF
}
