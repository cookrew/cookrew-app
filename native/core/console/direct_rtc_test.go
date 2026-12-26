//go:build !js

package console

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/console/consoletest"
	"github.com/cookrew/cookrew-app/native/core/rtcplane"
)

// The whole road against the Mac's own code: a session opened through the
// relay knocks inside itself at the /api/rtc/offer gate, the answer is
// checked against the Mac's key, the WebRTC link opens to the real host
// (rtc-peer.ts on werift), and the session's requests then ride the link's
// bridge into the sealed terminus while the relay carries none of them.
//
// The gate is the machine's own (mobile-api.ts): a sealed session AND the key
// this device holds for the machine. The knock went without the key, every
// machine refused it at once, and no direct line ever opened; the gate of this
// test's Mac asked for the session alone, so nothing here said so.
// See postmortem/2026-12-25-a-phone-beside-its-computer-is-still-on-the-relay.md
func TestASessionRidesTheMacsRealDirectLink(t *testing.T) {
	code := make([]byte, 32)
	for i := range code {
		code[i] = byte(40 + i)
	}
	const key = "the-key-this-device-holds"
	mac, id := consoletest.StartRTCMac(t, map[string]any{"code": base64.RawURLEncoding.EncodeToString(code), "machineId": macID, "grant": "g",
		"fleet": map[string]any{}, "gauges": map[string]any{}, "tokens": []string{key}})
	reg := consoletest.NewRegistry(t)
	reg.Macs[id] = mac
	reg.Mu.Lock()
	reg.Sessions["s"] = consoletest.SessionRow{Username: "drej", DeviceID: "d", Exp: time.Now().Add(time.Hour).UnixMilli()}
	reg.Mu.Unlock()
	kept := &MemKV{}
	_ = kept.Set(CodeKey(id), base64.RawURLEncoding.EncodeToString(code))
	_ = kept.Set(TokenKey(id), key)

	relay := &Relay{APIOrigin: reg.URL(), Session: func() string { return "s" }, Kept: kept, RetryEvery: 100 * time.Millisecond, DirectEvery: 50 * time.Millisecond}
	relay.Direct = func(ctx context.Context, machine string, public bool, knock DirectKnock) (DirectLine, error) {
		return rtcDirect(ctx, machine, public, knock, rtcplane.Options{Loopback: true}, rtcplane.Dial)
	}
	t.Cleanup(relay.Forget)
	ask := func() {
		t.Helper()
		req, _ := http.NewRequest(http.MethodGet, relay.Base(id)+"/api/pair", nil)
		res, err := relay.RoundTrip(req)
		if err != nil {
			t.Fatalf("ask: %v", err)
		}
		body, _ := io.ReadAll(res.Body)
		res.Body.Close()
		if res.StatusCode != 200 || !bytes.Contains(body, []byte(macID)) {
			t.Fatalf("ask: %d %s", res.StatusCode, body)
		}
	}

	ask()
	asked := func() (onRelay, onLink int) {
		t.Helper()
		res, err := http.Get(mac + "/__log")
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		var rows []struct {
			Path           string
			Sealed, Direct bool
		}
		if err := json.NewDecoder(res.Body).Decode(&rows); err != nil {
			t.Fatal(err)
		}
		for _, row := range rows {
			if row.Path != "/api/pair" || !row.Sealed {
				continue
			}
			if row.Direct {
				onLink++
			} else {
				onRelay++
			}
		}
		return onRelay, onLink
	}
	if onRelay, onLink := asked(); onRelay != 1 || onLink != 0 {
		t.Fatalf("before the link the Mac was asked %d times on the relay, %d on a link", onRelay, onLink)
	}
	waitFor(t, "the direct link", func() bool { return relay.DirectVia(id) != "" })
	if via := relay.DirectVia(id); rtcplane.Classify(via) != rtcplane.LAN {
		t.Fatalf("the link is via %q", via)
	}
	// Every knock went inside the session and said whose it is: its answer holds the Mac's addresses.
	if knocks, bare := knocked(t, mac); knocks == 0 || bare != 0 {
		t.Fatalf("%d knocks, %d of them outside the session or without this device's key", knocks, bare)
	}
	// The session's long read moves over; a post already on its way through the relay ends.
	time.Sleep(500 * time.Millisecond)
	ask()
	before := sealRoutes(reg)
	for range 12 {
		ask()
	}
	// A body larger than one data-channel message, up through the session on the link.
	file := bytes.Repeat([]byte("the quick brown fox "), 30_000)
	req, _ := http.NewRequest(http.MethodPost, relay.Base(id)+"/api/artifacts/file", bytes.NewReader(file))
	res, err := relay.RoundTrip(req)
	if err != nil {
		t.Fatalf("upload: %v", err)
	}
	var got struct {
		Size int
		Hash string
	}
	err = json.NewDecoder(res.Body).Decode(&got)
	res.Body.Close()
	sum := sha256.Sum256(file)
	if err != nil || got.Size != len(file) || got.Hash != hex.EncodeToString(sum[:]) {
		t.Fatalf("upload: %v, %d bytes, hash %s", err, got.Size, got.Hash)
	}
	if after := sealRoutes(reg); after != before {
		t.Fatalf("on the direct link the relay still carried %d of the session's requests", after-before)
	}
	if relay.DirectVia(id) == "" || relay.ViaOf(relay.Base(id)+"/api/pair") != relay.DirectVia(id) || relay.ViaOf("https://elsewhere.example/") != "" {
		t.Fatalf("the link was let go, or is not named by address: %q", relay.ViaOf(relay.Base(id)+"/api/pair"))
	}
	// The Mac's terminus told the machine inside which line each of them rode: what chooses the live view's rate.
	if onRelay, onLink := asked(); onLink < 12 || onRelay > 2 {
		t.Fatalf("the Mac was asked %d times on the relay, %d on the link", onRelay, onLink)
	}
}

// knocked reads what the Mac was asked: its knocks, and those of them that came outside the
// sealed session or with no key.
func knocked(t *testing.T, mac string) (knocks, bare int) {
	t.Helper()
	res, err := http.Get(mac + "/__log")
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	var rows []struct {
		Path         string
		Sealed, Auth bool
	}
	if err := json.NewDecoder(res.Body).Decode(&rows); err != nil {
		t.Fatal(err)
	}
	for _, row := range rows {
		if row.Path != "/api/rtc/offer" {
			continue
		}
		knocks++
		if !row.Sealed || !row.Auth {
			bare++
		}
	}
	return knocks, bare
}

// The stages of one dial: a plain knock for a machine off the node; for one on
// it the STUN stage with the node's server, then the TURN stage once, only when
// the first was answered and never opened.
func TestTheDialsStages(t *testing.T) {
	type asked struct {
		stun, turn bool
		servers    int
	}
	run := func(public bool, fails ...error) ([]asked, error) {
		var got []asked
		_, err := rtcDirect(context.Background(), macID, public, nil, rtcplane.Options{}, func(_ context.Context, o rtcplane.Options) (*rtcplane.Bridge, error) {
			got = append(got, asked{o.Stun, o.Turn, len(o.ICEServers)})
			if o.Machine != macID || o.Knock == nil {
				t.Errorf("dialled %q without its knock", o.Machine)
			}
			err := fails[min(len(got), len(fails))-1]
			return nil, err
		})
		return got, err
	}
	other := errors.New("no answer")
	never := fmt.Errorf("%w (ice checking)", rtcplane.ErrNeverOpened)
	for _, c := range []struct {
		name   string
		public bool
		fails  []error
		want   []asked
	}{
		{"off the node: one plain knock", false, []error{never}, []asked{{false, false, 0}}},
		{"on the node, not answered: the stun stage alone", true, []error{other}, []asked{{true, false, 1}}},
		{"on the node, never opened: then the turn stage, once", true, []error{never, never}, []asked{{true, false, 1}, {false, true, 1}}},
	} {
		got, err := run(c.public, c.fails...)
		if err == nil || len(got) != len(c.want) {
			t.Fatalf("%s: asked %v, err %v", c.name, got, err)
		}
		for i := range got {
			if got[i] != c.want[i] {
				t.Errorf("%s: knock %d asked %+v, want %+v", c.name, i+1, got[i], c.want[i])
			}
		}
	}
}
