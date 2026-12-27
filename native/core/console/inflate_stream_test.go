package console

import (
	"bufio"
	"context"
	"errors"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"
)

// One event, and the stream stays open with no second one. The live view's comes compressed when the machine knows
// the app's word, which fails if the two sides come to say it differently; plain from a machine that knows only the
// first word, "1", and answers it with one window. The events and the fleet come plain through the real seal, also
// for a caller that names gzip itself: their lengths would tell of their words.
func TestAStreamsEventComesWithNothingBehindIt(t *testing.T) {
	const first = "event: ready\ndata: \"first\"\n\n"
	fleet := map[string]any{"type": "first"}
	long := strings.Repeat("a line of words ", 12_000)
	for _, c := range []struct {
		name, path, says, names string
		body                    map[string]any
		compressed              bool
	}{
		{"the live view", "/api/socket-bridge?resume=session", first, "", map[string]any{"event": "first", "pictures": true}, true},
		{"the live view, words behind a picture", "/api/socket-bridge?resume=session", first, "", map[string]any{"event": "first", "pictures": true, "picture": strings.Repeat("QUJD", 60_000)}, true},
		{"the live view, words longer than a block", "/api/socket-bridge?resume=session", "data: \"" + long + "\"\n\n", "", map[string]any{"event": long, "pictures": true}, true},
		{"the live view, an older machine", "/api/socket-bridge?resume=session", first, "", map[string]any{"event": "first", "legacy": true}, false},
		{"the live view, gzip named", "/api/socket-bridge?resume=session", first, "gzip", map[string]any{"event": "first", "pictures": true}, false},
		{"the events", "/api/events", first, "", map[string]any{"event": "first"}, false},
		{"the events, gzip named", "/api/events", first, "gzip", map[string]any{"event": "first"}, false},
		{"the fleet", "/api/fleet/stream", "data: {\"type\":\"first\"}\n\n", "", map[string]any{"fleet": fleet}, false},
		{"the fleet, gzip named", "/api/fleet/stream", "data: {\"type\":\"first\"}\n\n", "gzip", map[string]any{"fleet": fleet}, false},
	} {
		t.Run(c.name, func(t *testing.T) {
			route, _, _ := strings.Cut(c.path, "?")
			relay, _ := sealedMac(t, map[string]any{route: c.body})
			ctx, cancel := context.WithTimeout(CodeSealed(context.Background()), 5*time.Second)
			defer cancel()
			req, err := http.NewRequestWithContext(ctx, http.MethodGet, relay.Base(macID)+c.path, nil)
			if err != nil {
				t.Fatal(err)
			}
			req.Header.Set("Accept", "text/event-stream")
			if c.names != "" {
				req.Header.Set("Accept-Encoding", c.names)
			}
			res, err := relay.RoundTrip(req)
			if err != nil {
				t.Fatal(err)
			}
			defer res.Body.Close()
			if res.Uncompressed != c.compressed || res.Header.Get("Content-Encoding") != "" {
				t.Fatalf("uncompressed %v, want %v; encoding %q", res.Uncompressed, c.compressed, res.Header.Get("Content-Encoding"))
			}
			r := bufio.NewReader(res.Body)
			var event strings.Builder
			for !strings.Contains(event.String(), c.says) {
				line, err := r.ReadString('\n')
				if err != nil {
					t.Fatalf("a single event did not come: %q: %v", event.String(), err)
				}
				event.WriteString(line)
			}
		})
	}
}

func TestAStreamIsCountedByTheEvent(t *testing.T) {
	read := func(s string) (int64, error) {
		res := &http.Response{Header: http.Header{"Content-Encoding": {"gzip"}}, Body: io.NopCloser(strings.NewReader(string(gz([]byte(s)))))}
		body := inflated(res, true).Body
		defer body.Close()
		return io.Copy(io.Discard, body)
	}
	line := "data: " + strings.Repeat("a", 1<<20) + "\n"
	if long := strings.Repeat(line+"\n", 65); len(long) > inflatedMax {
		if n, err := read(long); n != int64(len(long)) || err != nil {
			t.Errorf("a long stream of small events: %d bytes of %d, %v", n, len(long), err)
		}
	} else {
		t.Fatal("the stream is not past an answer's limit")
	}
	for name, s := range map[string]string{
		"one line": strings.Repeat("a", inflatedEventMax+1), "many lines": strings.Repeat(line, 33),
	} {
		if _, err := read(s); !errors.Is(err, errInflatedTooLong) {
			t.Errorf("an event too long, %s: %v", name, err)
		}
	}
}
