package console

import (
	"context"
	"io"
	"net/http"
	"testing"
	"time"
)

type restKV struct{}

func (restKV) Get(string) (string, bool) { return "", false }
func (restKV) Set(string, string) error  { return nil }
func (restKV) Remove(string)             {}
func (restKV) Keys() []string            { return nil }

type streamer struct{ kind string }

func (s streamer) RoundTrip(req *http.Request) (*http.Response, error) {
	r, _ := io.Pipe()
	return &http.Response{StatusCode: 200, Header: http.Header{"Content-Type": {s.kind}}, Body: r, Request: req}, nil
}

const restMachine = "https://api.cookrew.dev" + RelayPrefix + "/11111111-1111-4111-8111-111111111111/api/events"

func restRelay(kind string) *Relay {
	return &Relay{APIOrigin: "https://api.cookrew.dev", Session: func() string { return "" }, Kept: restKV{},
		Client: &http.Client{Transport: streamer{kind}}}
}

func ask(t *testing.T, r *Relay, ctx context.Context) (*http.Response, error) {
	t.Helper()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, restMachine, nil)
	if err != nil {
		t.Fatal(err)
	}
	return r.RoundTrip(req)
}

func ended(body io.Reader) bool {
	done := make(chan struct{})
	go func() {
		_, _ = body.Read(make([]byte, 1))
		close(done)
	}()
	select {
	case <-done:
		return true
	case <-time.After(80 * time.Millisecond):
		return false
	}
}

func TestAtRestStreamsEndAndRequestsWaitButTheQuietOnesGo(t *testing.T) {
	r := restRelay("text/event-stream; charset=utf-8")
	canvas, err := ask(t, r, context.Background())
	if err != nil {
		t.Fatal(err)
	}
	line, err := ask(t, r, Quiet(context.Background()))
	if err != nil {
		t.Fatal(err)
	}
	r.Rest(true)
	r.Rest(true)
	if !ended(canvas.Body) {
		t.Fatal("the canvas's stream goes on at rest")
	}
	if ended(line.Body) {
		t.Fatal("the quiet line ended")
	}
	if _, err := ask(t, r, Quiet(context.Background())); err != nil {
		t.Fatalf("a quiet request at rest: %v", err)
	}
	short, cancel := context.WithTimeout(context.Background(), 30*time.Millisecond)
	defer cancel()
	if _, err := ask(t, r, short); err == nil {
		t.Fatal("a request went out at rest")
	}
	back := make(chan error, 1)
	go func() {
		_, err := ask(t, r, context.Background())
		back <- err
	}()
	time.Sleep(20 * time.Millisecond)
	r.Rest(false)
	select {
	case err := <-back:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(time.Second):
		t.Fatal("still waiting after it woke")
	}
}

func TestAtRestAFileOnItsWayIsLetFinish(t *testing.T) {
	r := restRelay("application/octet-stream")
	file, err := ask(t, r, context.Background())
	if err != nil {
		t.Fatal(err)
	}
	r.Rest(true)
	if ended(file.Body) {
		t.Fatal("the file was cut")
	}
	if !r.Resting() {
		t.Fatal("not at rest")
	}
}
