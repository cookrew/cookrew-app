package seal2

import (
	"bufio"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os/exec"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// FakeMac runs parity/oracle/fake-mac.mjs: the TS terminus of src/main in
// front of a small machine API. Exported to the tests of other packages
// through console's own helper (it starts the same script).
func startFakeMac(t *testing.T, config map[string]any) string {
	t.Helper()
	raw, _ := json.Marshal(config)
	cmd := exec.Command("node", "../../parity/oracle/fake-mac.mjs", string(raw))
	in, _ := cmd.StdinPipe()
	out, _ := cmd.StdoutPipe()
	cmd.Stderr = &testWriter{t}
	if err := cmd.Start(); err != nil {
		t.Skipf("node: %v", err)
	}
	t.Cleanup(func() {
		in.Close()
		done := make(chan struct{})
		go func() { cmd.Wait(); close(done) }()
		select {
		case <-done:
		case <-time.After(3 * time.Second):
			cmd.Process.Kill()
		}
	})
	line, err := bufio.NewReader(out).ReadString('\n')
	if err != nil {
		t.Fatalf("fake mac: %v", err)
	}
	var said struct{ Port int }
	if json.Unmarshal([]byte(line), &said) != nil || said.Port == 0 {
		t.Fatalf("fake mac said %q", line)
	}
	return fmt.Sprintf("http://127.0.0.1:%d", said.Port)
}

type testWriter struct{ t *testing.T }

func (w *testWriter) Write(p []byte) (int, error) {
	w.t.Log(strings.TrimSpace(string(p)))
	return len(p), nil
}

// relayed is what a relay does to a request on its way to the Mac's line.
func relayed(r *http.Request) (*http.Response, error) {
	r.Header.Set("x-cookrew-relay", "1")
	return http.DefaultClient.Do(r)
}

func TestInteropWithTheTSTerminus(t *testing.T) {
	code := make([]byte, 32)
	for i := range code {
		code[i] = byte(0x10 + i)
	}
	base := startFakeMac(t, map[string]any{
		"code": base64.RawURLEncoding.EncodeToString(code), "machineId": "11111111-2222-8333-8444-555555555555",
		"grant": "g", "fleet": map[string]any{}, "gauges": map[string]any{},
	})
	k := Carrier{URL: func(p string) string { return base + p }, Do: relayed, RetryEvery: 100 * time.Millisecond}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()

	// A code the Mac does not hold is refused, and nothing opens.
	wrong := append([]byte(nil), code...)
	wrong[0] ^= 1
	if _, err := Handshake(ctx, k, wrong); err == nil {
		t.Fatal("a wrong code opened a session")
	} else if r, ok := err.(*Refused); !ok || r.Why != "code" {
		t.Fatalf("a wrong code: %v", err)
	}

	started, err := Handshake(ctx, k, code)
	if err != nil {
		t.Fatal(err)
	}
	closed := make(chan string, 1)
	link := RunLink(k, started, func(why string) { closed <- why })

	// Many at once, each its own stream, a body up and an answer down.
	var wg sync.WaitGroup
	errs := make(chan error, 40)
	for i := range 20 {
		wg.Add(2)
		go func() {
			defer wg.Done()
			res, err := link.Conn.Fetch(ctx, "GET", "/api/pair", nil, nil)
			if err != nil {
				errs <- err
				return
			}
			body, _ := io.ReadAll(res.Body)
			if res.Status != 200 || !strings.Contains(string(body), "11111111-2222-8333-8444-555555555555") {
				errs <- fmt.Errorf("offer %d: %d %s", i, res.Status, body)
			}
		}()
		go func() {
			defer wg.Done()
			big := strings.Repeat("x", 300_000) // past one record: several DATA frames up
			res, err := link.Conn.Fetch(ctx, "POST", "/api/pair/begin", map[string]string{"content-type": "application/json"},
				[]byte(`{"grant":"no","pad":"`+big+`"}`))
			if err != nil {
				errs <- err
				return
			}
			body, _ := io.ReadAll(res.Body)
			if res.Status != 403 || !strings.Contains(string(body), "regrant") {
				errs <- fmt.Errorf("begin %d: %d %s", i, res.Status, body)
			}
		}()
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		t.Error(err)
	}

	// The Mac saw every one of them sealed (seal-proof.ts · SEALED_V2_HEADER on the inside).
	res, err := http.Get(base + "/__log")
	if err != nil {
		t.Fatal(err)
	}
	var seen []struct {
		Path   string
		Sealed bool
	}
	json.NewDecoder(res.Body).Decode(&seen)
	res.Body.Close()
	if len(seen) != 40 {
		t.Fatalf("the Mac was asked %d things, want 40", len(seen))
	}
	for _, s := range seen {
		if !s.Sealed {
			t.Fatalf("%s reached the Mac unsealed", s.Path)
		}
	}

	link.Close()
	select {
	case <-closed:
	case <-time.After(5 * time.Second):
		t.Fatal("the link did not close")
	}
}

// A session is not its line: the long answer is moved to another way in the
// middle of the work (Rehome), posts follow by themselves, and nothing asked
// before, during or after is lost.
func TestALinkMovesToAnotherLineAndLosesNothing(t *testing.T) {
	code := make([]byte, 32)
	for i := range code {
		code[i] = byte(0x40 + i)
	}
	base := startFakeMac(t, map[string]any{
		"code": base64.RawURLEncoding.EncodeToString(code), "machineId": "11111111-2222-8333-8444-555555555555",
		"grant": "g", "fleet": map[string]any{}, "gauges": map[string]any{},
	})
	var second atomic.Bool
	var downs [2]atomic.Int32
	var ups [2]atomic.Int32
	k := Carrier{URL: func(p string) string { return base + p }, RetryEvery: 100 * time.Millisecond, Do: func(r *http.Request) (*http.Response, error) {
		line := 0
		if second.Load() {
			line = 1
		}
		switch {
		case strings.Contains(r.URL.Path, "/~seal/down"):
			downs[line].Add(1)
		case strings.Contains(r.URL.Path, "/~seal/up"):
			ups[line].Add(1)
		}
		return relayed(r)
	}}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	started, err := Handshake(ctx, k, code)
	if err != nil {
		t.Fatal(err)
	}
	link := RunLink(k, started, nil)
	defer link.Close()
	ask := func(i int) error {
		res, err := link.Conn.Fetch(ctx, "GET", "/api/pair", nil, nil)
		if err != nil {
			return fmt.Errorf("ask %d: %w", i, err)
		}
		body, _ := io.ReadAll(res.Body)
		if res.Status != 200 || !strings.Contains(string(body), "11111111-2222-8333-8444-555555555555") {
			return fmt.Errorf("ask %d: %d %s", i, res.Status, body)
		}
		return nil
	}
	if err := ask(0); err != nil {
		t.Fatal(err)
	}
	if downs[0].Load() == 0 || downs[1].Load() != 0 {
		t.Fatalf("before the move: downs %d %d", downs[0].Load(), downs[1].Load())
	}
	// Asks in flight while the line moves.
	var wg sync.WaitGroup
	errs := make(chan error, 30)
	for i := 1; i <= 30; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if err := ask(i); err != nil {
				errs <- err
			}
		}()
		if i == 10 {
			second.Store(true)
			link.Rehome()
		}
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		t.Error(err)
	}
	deadline := time.Now().Add(3 * time.Second)
	for downs[1].Load() == 0 && time.Now().Before(deadline) {
		time.Sleep(20 * time.Millisecond)
	}
	if downs[1].Load() == 0 {
		t.Fatal("the long answer was not asked again on the new line")
	}
	before := downs[0].Load()
	if err := ask(99); err != nil {
		t.Fatal(err)
	}
	if downs[0].Load() != before || ups[1].Load() == 0 {
		t.Fatalf("after the move: old line downs %d→%d, new line ups %d", before, downs[0].Load(), ups[1].Load())
	}
	if link.Conn.Closed() {
		t.Fatal("the move closed the session")
	}
}
