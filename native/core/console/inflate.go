package console

import (
	"bytes"
	"compress/gzip"
	"errors"
	"io"
	"net/http"
	"strings"

	"github.com/cookrew/cookrew-app/native/core/api"
)

// A SEALED ANSWER COMES COMPRESSED (http-compress.ts · sendBody, the machine's
// half). net/http offers gzip and inflates by itself, inside http.Transport,
// which a sealed request never passes: every answer inside the seal crossed as
// long as it is. The rule here is the Transport's own: offered only when the
// caller named no encoding, and then the caller reads a plain body and never
// hears of it. What is worth compressing is the machine's to say, by type and
// size: a picture, a file or a short answer comes as before.
//
// What the relay learns: an answer's compressed size where it saw its plain
// size. Each body is compressed alone, before it is sealed as it always was.

// inflatedMax is the most one answer may inflate to. The callers read at most
// 32 MB of a body (core/api · Raw); past this it is no answer but a bomb.
const inflatedMax = 64 << 20

var errInflatedTooLong = errors.New("the machine's answer is too long")

// THE LIVE VIEW'S STREAM (bridge_line.go) comes compressed too: its picture is base64, and gzip takes the third
// that costs back. The machine ends a piece at every event (mobile-http.ts · startSse), so none waits for the
// next. It is asked for by a header of its own: a machine older than the header compresses when offered gzip
// and loses the last words of a stream it ends (why a view failed), and so stays plain. And by this word, not
// the "1" it began with: 0.8.397 and 0.8.398 answer that with one window for the whole stream.
//
// NO OTHER STREAM IS ASKED FOR SO. An event of the others holds words an outsider may choose (a page's title)
// beside private ones, and its compressed length would tell them to whoever carries the line, each event by
// itself or not (mobile-http.ts · streamFlush, which turns it down as well).
const (
	streamGzipHeader = "x-cookrew-stream-gzip"
	streamGzipEvent  = "event"
)

// inflatedEventMax is the most one event of such a stream may inflate to: a socket's message is 16 MB at most
// (ws-client.ts), and base64 inside JSON. It is held to what it took on the line as well (api · InflateBudget).
// The stream itself has no end to count to.
const inflatedEventMax = 17 << 20

// offersGzip says whether a request may have its answer compressed. An event stream is left as it is, but for
// the live view's (isBridgeStream).
func offersGzip(req *http.Request) bool {
	return namesNoEncoding(req) && req.Method != http.MethodHead && !strings.Contains(req.Header.Get("Accept"), "text/event-stream")
}

func namesNoEncoding(req *http.Request) bool {
	return req.Header.Get("Accept-Encoding") == "" && req.Header.Get("Range") == ""
}

// isBridgeStream says whether a request is for the live view's stream, by the machine's own path.
func isBridgeStream(req *http.Request, path string) bool {
	route, _, _ := strings.Cut(path, "?")
	return namesNoEncoding(req) && req.Method == http.MethodGet && route == "/api/socket-bridge" && strings.Contains(req.Header.Get("Accept"), "text/event-stream")
}

// inflated is the answer to a request that offered gzip, plain again.
func inflated(res *http.Response, stream bool) *http.Response {
	if !strings.EqualFold(res.Header.Get("Content-Encoding"), "gzip") {
		return res
	}
	res.Header.Del("Content-Encoding")
	res.Header.Del("Content-Length")
	res.ContentLength, res.Uncompressed = -1, true
	res.Body = &inflatedBody{sealed: &sentBody{ReadCloser: res.Body}, left: inflatedMax, stream: stream}
	return res
}

// sentBody counts what the line brought.
type sentBody struct {
	io.ReadCloser
	n int64
}

func (b *sentBody) Read(p []byte) (int, error) {
	n, err := b.ReadCloser.Read(p)
	b.n += int64(n)
	return n, err
}

// inflatedBody inflates a sealed body as it is read, a piece at a time.
type inflatedBody struct {
	sealed *sentBody
	plain  *gzip.Reader
	left   int64
	err    error
	// stream: an event stream, counted by the event. event is how long this one is, lineAt where its last line began,
	// before what the line had brought when it began (the reader is a few KB ahead of it, which the budget covers).
	stream        bool
	event, lineAt int
	before        int64
}

func (b *inflatedBody) Read(p []byte) (int, error) {
	if b.err != nil {
		return 0, b.err
	}
	if b.plain == nil {
		// Here and not when the answer's head came: this waits for the body's first bytes.
		if b.plain, b.err = gzip.NewReader(b.sealed); b.err != nil {
			if b.err == io.EOF {
				b.err = io.ErrUnexpectedEOF // no body at all is not an empty one
			}
			return 0, b.err
		}
	}
	n, err := b.plain.Read(p)
	if b.tooLong(p[:n]) {
		_ = b.sealed.Close()
		n, err = 0, errInflatedTooLong
	}
	b.err = err
	return n, err
}

func (b *inflatedBody) tooLong(p []byte) bool {
	if !b.stream {
		b.left -= int64(len(p))
		return b.left < 0
	}
	most := int(min(inflatedEventMax, api.InflateBudget(b.sealed.n-b.before)))
	for len(p) > 0 && b.event <= most {
		n := bytes.IndexByte(p, '\n')
		if n < 0 {
			b.event += len(p)
			break
		}
		b.event, p = b.event+n+1, p[n+1:]
		if b.event-b.lineAt == 1 { // an empty line ends the event
			b.event, b.before = 0, b.sealed.n
		}
		b.lineAt = b.event
	}
	return b.event > most
}

func (b *inflatedBody) Close() error { return b.sealed.Close() }
