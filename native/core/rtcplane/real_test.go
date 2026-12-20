//go:build !js

package rtcplane

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"runtime"
	"strings"
	"testing"
	"time"
)

// TestRealMac dials the Mac's REAL end (src/main/rtc-peer.ts on werift) run
// outside the app by a throwaway script that serves /device and /api/rtc/offer
// on a local port, with a stub companion behind the bridge:
//
//	RTCPLANE_REAL=http://127.0.0.1:PORT go test ./core/rtcplane -run TestRealMac -v -count=1
//
// Skipped without the variable: nothing in a normal run needs Node.
func TestRealMac(t *testing.T) {
	base := strings.TrimRight(os.Getenv("RTCPLANE_REAL"), "/")
	if base == "" {
		t.Skip("RTCPLANE_REAL is not set")
	}
	before := runtime.NumGoroutine()
	client := &http.Client{Timeout: 15 * time.Second}
	defer client.CloseIdleConnections()
	res, err := client.Get(base + "/device")
	if err != nil {
		t.Fatal(err)
	}
	var said struct {
		Device string `json:"device"`
	}
	if err := json.NewDecoder(res.Body).Decode(&said); err != nil || said.Device == "" {
		t.Fatalf("no device id: %v", err)
	}
	res.Body.Close()

	knock := func(ctx context.Context, offer OfferBody) (Answer, error) {
		req, _ := http.NewRequestWithContext(ctx, http.MethodPost, base+"/api/rtc/offer", bytes.NewReader(offer.JSON()))
		req.Header.Set("content-type", "application/json")
		res, err := client.Do(req)
		if err != nil {
			return Answer{}, err
		}
		defer res.Body.Close()
		raw, _ := io.ReadAll(io.LimitReader(res.Body, 256*1024))
		if res.StatusCode != 200 {
			return Answer{}, fmt.Errorf("the Mac said %d %s", res.StatusCode, raw)
		}
		answer, ok := ReadAnswer(raw)
		if !ok {
			return Answer{}, errors.New("no answer in the body")
		}
		t.Logf("the Mac answered: %d chars of SDP, bind %s", len(answer.SDP), answer.Bind)
		return answer, nil
	}

	// A binding for another machine is refused before anything is set.
	if _, err := Dial(context.Background(), Options{Machine: "00000000-0000-8000-8000-000000000000", Knock: knock, Loopback: true}); !errors.Is(err, ErrOtherMachine) {
		t.Fatalf("an answer for another machine: %v", err)
	}

	started := time.Now()
	b, err := Dial(context.Background(), Options{Machine: said.Device, Knock: knock, Loopback: true})
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("link open in %v via %q (%s)", time.Since(started).Round(time.Millisecond), b.Via(), Classify(b.Via()))
	if Classify(b.Via()) != LAN {
		t.Fatalf("via %q", b.Via())
	}

	// One small JSON.
	res, err = b.Do(get(t, context.Background(), "/api/hello?who=go"))
	if err != nil {
		t.Fatal(err)
	}
	body, err := io.ReadAll(res.Body)
	t.Logf("GET /api/hello -> %d %s %q cookies %q", res.StatusCode, res.Header.Get("Content-Type"), body, res.Header.Values("Set-Cookie"))
	if err != nil || res.StatusCode != 200 || !strings.Contains(string(body), `"hello":"mac"`) || !strings.Contains(string(body), `"query":"who=go"`) || len(res.Header.Values("Set-Cookie")) != 2 {
		t.Fatalf("%v", err)
	}

	// One slow stream, read as it comes.
	began := time.Now()
	res, err = b.Do(get(t, context.Background(), "/api/slow"))
	if err != nil {
		t.Fatal(err)
	}
	headAt := time.Since(began)
	var ticks []string
	buf := make([]byte, 4096)
	for {
		n, err := res.Body.Read(buf)
		if n > 0 {
			ticks = append(ticks, fmt.Sprintf("%q at %v", buf[:n], time.Since(began).Round(time.Millisecond)))
		}
		if err == io.EOF {
			break
		}
		if err != nil {
			t.Fatal(err)
		}
	}
	t.Logf("GET /api/slow -> %d, head at %v, then %s; end at %v", res.StatusCode, headAt.Round(time.Millisecond), strings.Join(ticks, ", "), time.Since(began).Round(time.Millisecond))
	if len(ticks) != 5 || headAt > 400*time.Millisecond || time.Since(began) < 700*time.Millisecond {
		t.Fatalf("the stream did not arrive as it was written: %d reads", len(ticks))
	}

	// One echo of a POST body, larger than the 16 KB frames both ways.
	payload := make([]byte, 300_000)
	rand.Read(payload)
	req, _ := http.NewRequest(http.MethodPost, "https://relay.invalid/api/echo", bytes.NewReader(payload))
	req.Header.Set("content-type", "application/x-test")
	began = time.Now()
	res, err = b.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	echoed, err := io.ReadAll(res.Body)
	t.Logf("POST /api/echo %d bytes -> %d %s x-bytes=%s, %d bytes back, same=%v, in %v", len(payload), res.StatusCode, res.Header.Get("Content-Type"), res.Header.Get("X-Bytes"), len(echoed), bytes.Equal(echoed, payload), time.Since(began).Round(time.Millisecond))
	if err != nil || !bytes.Equal(echoed, payload) || res.Header.Get("Content-Type") != "application/x-test" {
		t.Fatalf("%v", err)
	}

	// The Mac's own refusals arrive as its abort, and a cancelled stream is let go at its end.
	if _, err := b.Do(get(t, context.Background(), "/api/fail")); err == nil {
		t.Fatal("a failed companion read as an answer")
	} else {
		t.Logf("GET /api/fail -> %v", err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	res, err = b.Do(get(t, ctx, "/api/slow"))
	if err != nil {
		t.Fatal(err)
	}
	cancel()
	_, err = io.ReadAll(res.Body)
	t.Logf("GET /api/slow, cancelled after its head -> %v", err)
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("%v", err)
	}

	rtt, ok := b.SampleRTT(3, 50*time.Millisecond)
	t.Logf("ping round trip %v (answered %v)", rtt, ok)
	if !ok {
		t.Fatal("the Mac answered no ping")
	}
	// Closed here with a stream still running: the Mac's end of the channel hears it close.
	if _, err := b.Do(get(t, context.Background(), "/api/slow")); err != nil {
		t.Fatal(err)
	}
	t.Logf("closing at t=%d", time.Now().UnixMilli()%1000000)
	b.Close()
	gone(t, b)
	client.CloseIdleConnections()
	settled(t, before)
	t.Logf("closed: %v; goroutines back to %d", b.Err(), runtime.NumGoroutine())
}
