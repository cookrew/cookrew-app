package seal2

import (
	"bufio"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"math/big"
	"net/http"
	"os/exec"
	"strings"
	"testing"
	"time"
)

// startFakeSandbox is fake-mac.mjs with device: true; it answers its base and its device id.
func startFakeSandbox(t *testing.T) (base, deviceID string) {
	t.Helper()
	code := base64.RawURLEncoding.EncodeToString(make([]byte, 32))
	raw, _ := json.Marshal(map[string]any{"code": code, "machineId": "11111111-2222-8333-8444-555555555555", "grant": "g",
		"fleet": map[string]any{"machine": map[string]any{"name": "Sandbox 1"}}, "gauges": map[string]any{}, "sealedOnly": true, "device": true})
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
		t.Fatalf("fake sandbox: %v", err)
	}
	var said struct {
		Port     int
		DeviceID string
	}
	if json.Unmarshal([]byte(line), &said) != nil || said.Port == 0 || said.DeviceID == "" {
		t.Fatalf("fake sandbox said %q", line)
	}
	return fmt.Sprintf("http://127.0.0.1:%d", said.Port), said.DeviceID
}

// phoneSigner is a console's device as console/device.go mints one: P-256, r‖s.
func phoneSigner(t *testing.T) DeviceSigner {
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	pad := func(n *big.Int) string { b := make([]byte, 32); n.FillBytes(b); return B64u(b) }
	jwk := map[string]string{"kty": "EC", "crv": "P-256", "x": pad(key.X), "y": pad(key.Y)}
	id, err := DeviceIDOf(jwk)
	if err != nil {
		t.Fatal(err)
	}
	return DeviceSigner{ID: id, JWK: jwk, Sign: func(m []byte) ([]byte, error) {
		sum := sha256.Sum256(m)
		r, s, err := ecdsa.Sign(rand.Reader, key, sum[:])
		if err != nil {
			return nil, err
		}
		out := make([]byte, 64)
		r.FillBytes(out[:32])
		s.FillBytes(out[32:])
		return out, nil
	}}
}

// The phone app dials a sandbox in device mode with its own P-256 key, through the real TS
// terminus: no code held, the relay naming it, and its reads go in sealed with a token of its own.
func TestInteropDeviceModeWithTheTSTerminus(t *testing.T) {
	base, sandbox := startFakeSandbox(t)
	phone := phoneSigner(t)
	carrier := func(named string) Carrier {
		return Carrier{URL: func(p string) string { return base + p }, RetryEvery: 100 * time.Millisecond, Do: func(r *http.Request) (*http.Response, error) {
			r.Header.Set("x-cookrew-relay", "1")
			r.Header.Set("x-test-line", "1")
			r.Header.Set("x-cookrew-device", named)
			return http.DefaultClient.Do(r)
		}}
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()

	// The relay naming another device: not let in.
	if _, err := HandshakeDevice(ctx, carrier("aaaaaaaa-bbbb-8ccc-8ddd-eeeeeeeeeeee"), phone, sandbox); err == nil {
		t.Fatal("a hello the relay named as another device opened a session")
	} else if r, ok := err.(*Refused); !ok || r.Why != "device" {
		t.Fatalf("another device's name: %v", err)
	}
	// Dialling an id that is not the sandbox's key: its answer proves nothing.
	if _, err := HandshakeDevice(ctx, carrier(phone.ID), phone, "aaaaaaaa-bbbb-8ccc-8ddd-eeeeeeeeeeee"); err == nil {
		t.Fatal("a session opened to an id the answering key is not")
	}

	started, err := HandshakeDevice(ctx, carrier(phone.ID), phone, sandbox)
	if err != nil {
		t.Fatal(err)
	}
	link := RunLink(carrier(phone.ID), started, nil)
	defer link.Close()
	res, err := link.Conn.Fetch(ctx, "GET", "/api/fleet", nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(res.Body)
	if res.Status != 200 || !strings.Contains(string(body), "Sandbox 1") {
		t.Fatalf("the sandbox's fleet, sealed: %d %s", res.Status, body)
	}
}
