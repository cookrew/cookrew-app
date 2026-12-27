package source

import (
	"encoding/json"
	"net/url"
	"strconv"
	"strings"
	"sync"

	"github.com/cookrew/cookrew-app/native/core/api"
)

// THE DOCUMENT A DEVICE HOLDS (src/main/canvas-tag.ts). A machine's workspace document is a megabyte,
// and every stream that came back was sent it again: most of a minute on a slow line, with nothing
// changed. This client asks for the document's tag with it (canvas=1), keeps both, and says the tag as
// it dials again (have=). A machine that has the same one sends none, and one from before this
// takes no notice and sends its document, as it always did.
//
// With it goes the ask for light documents (note_bodies.go): the tag is the whole document's all the same.
//
// And it lays changes (changes=1, canvas_doc.go; src/main/canvas-changes.ts): a change comes as what
// changed, is laid over the document held, and the app is handed the whole, as ever: no view knows the
// difference. Each ask is a word of its own, so a machine that knows only some of them answers those.
const canvasAsk = canvasAskWhole + "&changes=1"

// canvasAskWhole is the ask of a client that gave changes up (heldCanvas.whole): whole documents, as
// before there were changes.
const canvasAskWhole = "canvas=1&" + notesAsk

// canvasMisfitsMost is how many changes running may fail to fit the document held, with none laid in
// between, before this client stops asking for changes. Each one is a dial; a machine and a client that
// never agree would otherwise dial for as long as the document changes.
const canvasMisfitsMost = 3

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
	seq   string     // when it was: "run.number", of one that lays patches
	doc   *canvasDoc // raw taken apart, once a patch was laid on it
	told  int        // how many documents the stream has brought
	asked bool       // this dial said what is held
	// waits are the patches that came while the first read was on its way: they are laid on it.
	waits []json.RawMessage
	// misfits counts the changes running that did not fit; whole is that changes were given up, for as
	// long as the app runs: the worst this client does is what it did before there were changes.
	misfits int
	whole   bool
}

// misfit is a change that did not fit what is held: the stream is dialled again.
func (h *heldCanvas) misfit() (json.RawMessage, bool) {
	if h.misfits++; h.misfits >= canvasMisfitsMost {
		h.whole = true
	}
	return nil, true
}

// streamed keeps a document the stream brought.
func (h *heldCanvas) streamed(raw json.RawMessage) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.told++
	h.waits = nil
	h.keep(raw)
}

// patched lays a patch the stream brought. whole is the document it makes, nil when there is nothing to
// tell the app; again is that this patch starts from a document that is not held: the stream is to
// be dialled again, saying the one that is.
func (h *heldCanvas) patched(raw json.RawMessage) (whole json.RawMessage, again bool) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.whole {
		return nil, false // a frame of the stream that asked for them; the next dial asks none
	}
	if h.tag == "" {
		// The document itself is still being read; more than a few, and it is read by a new dial.
		if h.waits = append(h.waits, raw); len(h.waits) > canvasWaitsMost {
			h.waits = nil
			return h.misfit()
		}
		return nil, false
	}
	return h.lay(raw)
}

const canvasWaitsMost = 200

func (h *heldCanvas) lay(raw json.RawMessage) (whole json.RawMessage, again bool) {
	var p canvasPatch
	if json.Unmarshal(raw, &p) != nil || p.From == "" || p.To == "" {
		return h.misfit()
	}
	// Older first: a card moved and moved back makes a document with the tag of the one before both, and
	// a change that waited for the read of it would start from that tag and be laid on what is newer.
	switch {
	case p.To == h.tag || olderCanvas(p.Seq, h.seq):
		return nil, false // the read was made after this change, and has it
	case p.From == h.tag:
	default:
		return h.misfit()
	}
	if h.doc == nil {
		if h.doc = readCanvasDoc(h.raw); h.doc == nil {
			// A document that cannot be taken apart (two nodes of one id, a node with none) takes no change,
			// now or after any dial: it is let go, and from here on the documents come whole.
			h.raw, h.tag, h.seq, h.whole = nil, "", "", true
			return nil, true
		}
	}
	if !h.doc.lay(p) {
		h.raw, h.tag, h.seq, h.doc = nil, "", "", nil
		return h.misfit()
	}
	h.raw, h.tag, h.seq = h.doc.json(p.To, p.Seq), p.To, p.Seq
	h.told++
	h.misfits = 0
	return h.raw, false
}

// olderCanvas is whether a was told of before b, in the same run of the machine ("run.number").
func olderCanvas(a, b string) bool {
	runA, numA, _ := strings.Cut(a, ".")
	runB, numB, _ := strings.Cut(b, ".")
	na, errA := strconv.Atoi(numA)
	nb, errB := strconv.Atoi(numB)
	return runA == runB && errA == nil && errB == nil && na < nb
}

// reading marks a read of the document begun now, and answers what keeps its answer and gives back what
// the app is to be shown: the read itself, with the changes that came meanwhile laid on it. Once the
// stream has brought a document of its own the read is not kept, as the app itself passes it over
// (Store · stateRev).
func (h *heldCanvas) reading() func(json.RawMessage) (shown json.RawMessage, again bool) {
	h.mu.Lock()
	defer h.mu.Unlock()
	told := h.told
	return func(raw json.RawMessage) (json.RawMessage, bool) {
		h.mu.Lock()
		defer h.mu.Unlock()
		if h.told != told {
			return raw, false
		}
		h.keep(raw)
		waits := h.waits
		h.waits = nil
		again := false
		for _, patch := range waits {
			if h.tag == "" {
				break // a machine that says no tag sends no patch
			}
			if _, off := h.lay(patch); off {
				again = true
				break
			}
		}
		if h.tag == "" {
			return raw, again
		}
		return h.raw, again
	}
}

// keep holds raw by its tag; a document that says none is another one than was held.
func (h *heldCanvas) keep(raw json.RawMessage) {
	var said struct{ Tag, Seq string }
	if json.Unmarshal(raw, &said) != nil || said.Tag == "" {
		h.raw, h.tag, h.seq, h.doc = nil, "", "", nil
		return
	}
	h.raw, h.tag, h.seq, h.doc = raw, said.Tag, said.Seq, nil
}

// query is what a dial of the event stream says of it.
func (h *heldCanvas) query(again bool) string {
	h.mu.Lock()
	defer h.mu.Unlock()
	ask := canvasAsk
	if h.whole {
		ask = canvasAskWhole
	}
	h.asked = again && h.tag != ""
	if !h.asked {
		return ask
	}
	return ask + "&have=" + url.QueryEscape(h.tag)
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
