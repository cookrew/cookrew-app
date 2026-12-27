package source

import (
	"encoding/json"
	"net/url"
	"sync"

	"github.com/cookrew/cookrew-app/native/core/api"
)

// THE DOCUMENT A DEVICE HOLDS (src/main/canvas-tag.ts). A machine's workspace document is a megabyte,
// and every stream that came back was sent it again: most of a minute on a slow line, with nothing
// changed. This client asks for the document's tag with it (canvas=1), keeps both, and says the tag as
// it dials again (have=). A machine that has the same one sends none, and one from before this
// takes no notice and sends its document, as it always did.
// With it goes the ask for light documents (note_bodies.go): the tag is the whole document's all the same.
const canvasAsk = "canvas=1&" + notesAsk

// A room member's reads go through a table of exact routes, held by the relay too
// (src/shared/room-guest-routes.ts · MEMBER_VIEW_ROUTES): there the asks are the plain ones, as the
// route schema's is (api.Client.NoRouteSchema), and every return brings the document.
func (r *Remote) canvasPath() string {
	if r.API.NoRouteSchema {
		return "/api/workspace"
	}
	return "/api/workspace?" + canvasAsk
}

func (r *Remote) canvasQuery(again bool) string {
	if r.API.NoRouteSchema {
		return ""
	}
	return r.canvas.query(again)
}

type heldCanvas struct {
	mu    sync.Mutex
	raw   json.RawMessage
	tag   string
	told  int  // how many documents the stream has brought
	asked bool // this dial said what is held
}

// streamed keeps a document the stream brought.
func (h *heldCanvas) streamed(raw json.RawMessage) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.told++
	h.keep(raw)
}

// reading marks a read of the document begun now, and answers what keeps its answer: nothing, once the
// stream has brought one meanwhile, as the app itself passes such an answer over (Store · stateRev).
func (h *heldCanvas) reading() func(json.RawMessage) {
	h.mu.Lock()
	defer h.mu.Unlock()
	told := h.told
	return func(raw json.RawMessage) {
		h.mu.Lock()
		defer h.mu.Unlock()
		if h.told == told {
			h.keep(raw)
		}
	}
}

// keep holds raw by its tag; a document that says none is another one than was held.
func (h *heldCanvas) keep(raw json.RawMessage) {
	var said struct{ Tag string }
	if json.Unmarshal(raw, &said) != nil || said.Tag == "" {
		h.raw, h.tag = nil, ""
		return
	}
	h.raw, h.tag = raw, said.Tag
}

// query is what a dial of the event stream says of it.
func (h *heldCanvas) query(again bool) string {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.asked = again && h.tag != ""
	if !h.asked {
		return canvasAsk
	}
	return canvasAsk + "&have=" + url.QueryEscape(h.tag)
}

// spared is the held document as a stream that said it comes back, once: the machine may send none now,
// and the app is told what it would have been. It costs no byte, and it is what puts right a view
// that missed a change of its own (a switch that failed, an edit the machine never took).
func (h *heldCanvas) spared(s api.StreamState) json.RawMessage {
	h.mu.Lock()
	defer h.mu.Unlock()
	if s != api.Live || !h.asked {
		return nil
	}
	h.asked = false
	return h.raw
}
