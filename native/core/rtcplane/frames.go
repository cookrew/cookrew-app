// Package rtcplane is the console's end of the direct plane: a WebRTC data
// channel to the Mac that carries the relay's own request frames, so a request
// skips the relay once the two ends have found a direct pair.
//
// The Mac's end is src/main/rtc-peer.ts; the client this ports was the React
// console's src/renderer/src/path/rtc-link.ts (deleted with the renderer).
package rtcplane

import (
	"encoding/json"
	"math"
	"sort"
	"strconv"
	"strings"
)

// The frames on the bridge channel are the relay's (src/shared/relay-frame.ts):
// one JSON object per data channel message, told apart by `t`.
const (
	TReady      = "ready"
	TOpen       = "open"
	TBody       = "body"
	THead       = "head"
	TChunk      = "chunk"
	TEnd        = "end"
	TAbort      = "abort"
	TSuperseded = "superseded"
	TPing       = "ping"
	TPong       = "pong"
	TGot        = "got"
)

const (
	// MaxFrameBytes is the biggest frame either side accepts (MAX_FRAME_BYTES).
	MaxFrameBytes = 1024 * 1024
	// MaxHeaders is how many headers a frame may carry (validHeaders): the Mac
	// drops an `open` with more without answering it.
	MaxHeaders = 64
	// maxIDLen is the longest stream id (decodeFrame).
	maxIDLen = 64
	// maxReasonLen is what an abort's reason is cut to (decodeFrame).
	maxReasonLen = 200
	// maxSafeInteger is JavaScript's Number.MAX_SAFE_INTEGER (`got.n`).
	maxSafeInteger = 1<<53 - 1
)

// Frame is one message. Which members mean something depends on T, as in
// relay-frame.ts · RelayFrame; the rest stay zero.
type Frame struct {
	T string
	// ID names the exchange: open, body, head, chunk, end, abort.
	ID string
	// Name is the address the link runs on (ready).
	Name string
	// Receipts is `ready.receipts` (the relay's line only; never on this channel).
	Receipts bool
	// Method and Path are the request (open). Path is the Mac's own, `/api/...`.
	Method, Path string
	// Headers are lower case (open, head). Several Set-Cookie travel as one value, `\n` between.
	Headers map[string]string
	// Sealed is the reserved seal, carried and never read (open, body, head, chunk).
	Sealed    string
	HasSealed bool
	// Data is base64 of the raw bytes (body, chunk).
	Data string
	// Done marks the last body frame: the Mac makes the request only once it has it.
	Done bool
	// Status is the answer's (head).
	Status int
	// Reason is why an exchange was given up (abort), for logs.
	Reason string
	// By is the machine that took the name (superseded; the relay's line only).
	By string
	// At is the sender's clock in milliseconds (ping, pong).
	At float64
	// N is bytes received (got; the relay's line only).
	N int64
}

// Encode is encodeFrame: the JSON for one frame, with only the members its T
// has, `t` FIRST and the rest in the order the Mac's own writer puts them. The
// order is part of the wire: the Mac tells a ping, an end and an abort by how
// the text begins (rtc-peer.ts: `text.startsWith('{"t":"ping"')`), so a ping
// written with `at` first is never answered.
func Encode(f Frame) string {
	w := frameWriter{}
	w.text("t", f.T)
	switch f.T {
	case TReady:
		w.text("name", f.Name)
		if f.Receipts {
			w.raw("receipts", "true")
		}
	case TOpen:
		w.text("id", f.ID)
		w.text("method", f.Method)
		w.text("path", f.Path)
		w.headers(f.Headers)
	case TBody:
		w.text("id", f.ID)
		w.text("data", f.Data)
		if f.Done {
			w.raw("done", "true")
		}
	case THead:
		w.text("id", f.ID)
		w.raw("status", strconv.Itoa(f.Status))
		w.headers(f.Headers)
	case TChunk:
		w.text("id", f.ID)
		w.text("data", f.Data)
	case TEnd:
		w.text("id", f.ID)
	case TAbort:
		w.text("id", f.ID)
		w.text("reason", f.Reason)
	case TSuperseded:
		w.text("by", f.By)
	case TPing, TPong:
		w.raw("at", strconv.FormatFloat(f.At, 'f', -1, 64))
	case TGot:
		w.raw("n", strconv.FormatInt(f.N, 10))
	}
	if f.HasSealed && (f.T == TOpen || f.T == TBody || f.T == THead || f.T == TChunk) {
		w.text("sealed", f.Sealed)
	}
	return w.done()
}

// frameWriter writes one JSON object, its members in the order they are given.
type frameWriter struct{ b strings.Builder }

func (w *frameWriter) raw(name, value string) {
	if w.b.Len() == 0 {
		w.b.WriteByte('{')
	} else {
		w.b.WriteByte(',')
	}
	w.b.WriteString(jsonText(name))
	w.b.WriteByte(':')
	w.b.WriteString(value)
}

func (w *frameWriter) text(name, value string) { w.raw(name, jsonText(value)) }

// headers writes the map with its names sorted, so a frame is the same text every time.
func (w *frameWriter) headers(h map[string]string) {
	names := make([]string, 0, len(h))
	for name := range h {
		names = append(names, name)
	}
	sort.Strings(names)
	inner := frameWriter{}
	for _, name := range names {
		inner.text(name, h[name])
	}
	w.raw("headers", inner.done())
}

func (w *frameWriter) done() string {
	if w.b.Len() == 0 {
		return "{}"
	}
	return w.b.String() + "}"
}

// jsonText is one JSON string, written as JSON.stringify writes it (no HTML escapes).
func jsonText(s string) string {
	var b strings.Builder
	enc := json.NewEncoder(&b)
	enc.SetEscapeHTML(false)
	_ = enc.Encode(s)
	return strings.TrimSuffix(b.String(), "\n")
}

// Decode is decodeFrame: one frame, or false. False for anything unrecognised,
// never a panic: this reads what the other side of a network sent.
func Decode(raw string) (Frame, bool) {
	if len(raw) > MaxFrameBytes && jsLen(raw) > MaxFrameBytes {
		return Frame{}, false
	}
	var obj map[string]json.RawMessage
	if err := json.Unmarshal([]byte(raw), &obj); err != nil || obj == nil {
		return Frame{}, false
	}
	t, ok := jsonString(obj["t"])
	if !ok {
		return Frame{}, false
	}
	f := Frame{T: t}
	id, isID := jsonString(obj["id"])
	hasID := isID && id != "" && jsLen(id) <= maxIDLen
	sealed := func() {
		if s, ok := jsonString(obj["sealed"]); ok && jsLen(s) <= MaxFrameBytes {
			f.Sealed, f.HasSealed = s, true
		}
	}
	switch t {
	case TReady:
		if f.Name, ok = jsonString(obj["name"]); !ok {
			return Frame{}, false
		}
		f.Receipts = jsonTrue(obj["receipts"])
	case TOpen:
		method, okMethod := jsonString(obj["method"])
		path, okPath := jsonString(obj["path"])
		headers, okHeaders := jsonHeaders(obj["headers"])
		if !hasID || !okMethod || !okPath || !okHeaders {
			return Frame{}, false
		}
		f.ID, f.Method, f.Path, f.Headers = id, strings.ToUpper(method), path, headers
		sealed()
	case TBody:
		if f.Data, ok = jsonString(obj["data"]); !hasID || !ok {
			return Frame{}, false
		}
		f.ID, f.Done = id, jsonTrue(obj["done"])
		sealed()
	case THead:
		status, okStatus := jsonNumber(obj["status"])
		headers, okHeaders := jsonHeaders(obj["headers"])
		if !hasID || !okStatus || !okHeaders {
			return Frame{}, false
		}
		if status != math.Trunc(status) || status < 100 || status > 599 {
			return Frame{}, false
		}
		f.ID, f.Status, f.Headers = id, int(status), headers
		sealed()
	case TChunk:
		if f.Data, ok = jsonString(obj["data"]); !hasID || !ok {
			return Frame{}, false
		}
		f.ID = id
		sealed()
	case TEnd:
		if !hasID {
			return Frame{}, false
		}
		f.ID = id
	case TAbort:
		reason, okReason := jsonString(obj["reason"])
		if !hasID || !okReason {
			return Frame{}, false
		}
		f.ID, f.Reason = id, jsCut(reason, maxReasonLen)
	case TSuperseded:
		by, okBy := jsonString(obj["by"])
		if !okBy || by == "" {
			return Frame{}, false
		}
		f.By = jsCut(by, maxIDLen)
	case TPing, TPong:
		// JSON has no NaN or Infinity, so any number here is a finite one.
		if f.At, ok = jsonNumber(obj["at"]); !ok {
			return Frame{}, false
		}
	case TGot:
		n, okN := jsonNumber(obj["n"])
		if !okN || n != math.Trunc(n) || n < 0 || n > maxSafeInteger {
			return Frame{}, false
		}
		f.N = int64(n)
	default:
		return Frame{}, false
	}
	return f, true
}
