package rtcplane

import (
	"encoding/base64"
	"errors"
	"io"
	"net/http"
	"strings"
)

// The answer's side of an exchange: the Mac's frames in, the body out.

// frame is one of the Mac's frames for this exchange.
func (x *exchange) frame(f Frame) {
	switch f.T {
	case THead:
		header := http.Header{}
		for name, value := range f.Headers {
			switch name {
			case "content-encoding", "content-length":
				// Identity was asked for and the length is the stream's own to say.
			case "set-cookie":
				// Several travel as one value, a newline between (canvas-bridge.ts · flattenHeaders).
				for _, one := range strings.Split(value, "\n") {
					header.Add(name, one)
				}
			default:
				header.Set(name, value)
			}
		}
		x.mu.Lock()
		if !x.hasHead && x.err == nil {
			x.hasHead, x.status, x.header = true, f.Status, header
			close(x.headed)
		}
		x.mu.Unlock()
	case TChunk:
		raw, err := base64.StdEncoding.DecodeString(f.Data)
		if err != nil {
			x.hangUp(errors.New("rtcplane: the Mac sent a chunk that is not base64"))
			return
		}
		x.mu.Lock()
		if x.err == nil && !x.closed && len(raw) > 0 {
			x.chunks = append(x.chunks, raw)
			x.more.Signal()
		}
		x.mu.Unlock()
	case TEnd:
		x.mu.Lock()
		headless := !x.hasHead
		if !headless && x.err == nil {
			x.ended = true
		}
		x.more.Broadcast()
		x.mu.Unlock()
		if headless {
			// An end with no head before it is no answer at all.
			x.fail(errors.New("rtcplane: the Mac ended the exchange before answering it"))
			return
		}
		x.release()
	case TAbort:
		x.fail(&AbortError{Reason: f.Reason})
	}
}

// Read is the answer's body: what has arrived, then io.EOF at the Mac's `end`.
func (x *exchange) Read(p []byte) (int, error) {
	x.mu.Lock()
	defer x.mu.Unlock()
	for {
		switch {
		case x.closed:
			return 0, errBodyClosed
		case x.err != nil:
			return 0, x.err
		case len(x.chunks) > 0:
			n := copy(p, x.chunks[0])
			if x.chunks[0] = x.chunks[0][n:]; len(x.chunks[0]) == 0 {
				x.chunks = x.chunks[1:]
			}
			return n, nil
		case x.ended:
			return 0, io.EOF
		}
		x.more.Wait()
	}
}

// Close lets the body go. Before its end, the Mac is told to stop sending.
func (x *exchange) Close() error {
	x.mu.Lock()
	x.closed, x.chunks = true, nil
	x.more.Broadcast()
	x.mu.Unlock()
	x.release()
	if x.b.take(x.id) {
		_ = x.b.send(Frame{T: TEnd, ID: x.id})
	}
	return nil
}
