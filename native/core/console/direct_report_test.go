package console

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"sync/atomic"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/console/consoletest"
	"github.com/cookrew/cookrew-app/native/core/rtcplane"
)

// linkRow is a line of the machine's record of direct lines (rtc-links-log.ts), either end's.
type linkRow struct {
	From, Step, Stage, Why, ICE, Connection, Via string
	Knock                                        int
}

func linkRows(t *testing.T, mac string) (machine, viewer []linkRow) {
	t.Helper()
	res, err := http.Get(mac + "/__links")
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	var rows []linkRow
	if err := json.NewDecoder(res.Body).Decode(&rows); err != nil {
		t.Fatal(err)
	}
	for _, row := range rows {
		if row.From == "viewer" {
			viewer = append(viewer, row)
		} else {
			machine = append(machine, row)
		}
	}
	return machine, viewer
}

func rtcRelay(t *testing.T, key string) (relay *Relay, mac, id string) {
	t.Helper()
	code := bytes.Repeat([]byte{61}, 32)
	mac, id = consoletest.StartRTCMac(t, map[string]any{"code": base64.RawURLEncoding.EncodeToString(code), "machineId": macID, "grant": "g",
		"fleet": map[string]any{}, "gauges": map[string]any{}, "tokens": []string{"the-key-this-device-holds"}})
	reg := consoletest.NewRegistry(t)
	reg.Macs[id] = mac
	reg.Mu.Lock()
	reg.Sessions["s"] = consoletest.SessionRow{Username: "drej", DeviceID: "d", Exp: time.Now().Add(time.Hour).UnixMilli()}
	reg.Mu.Unlock()
	kept := &MemKV{}
	_ = kept.Set(CodeKey(id), base64.RawURLEncoding.EncodeToString(code))
	_ = kept.Set(TokenKey(id), key)
	relay = &Relay{APIOrigin: reg.URL(), Session: func() string { return "s" }, Kept: kept, RetryEvery: 100 * time.Millisecond, DirectEvery: 300 * time.Millisecond}
	t.Cleanup(relay.Forget)
	return relay, mac, id
}

func open(t *testing.T, r *Relay, id string) {
	t.Helper()
	req, _ := http.NewRequest(http.MethodGet, r.Base(id)+"/api/pair", nil)
	res, err := r.RoundTrip(req)
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
}

// One dial that never opens, one that does and is then let go: the machine's one record
// holds both ends' word of each, and the app is told why the session was on the relay.
func TestTheMachinesRecordHoldsBothEndsOfADirectLine(t *testing.T) {
	relay, mac, id := rtcRelay(t, "the-key-this-device-holds")
	var dials atomic.Int32
	second := make(chan struct{})
	relay.Direct = func(ctx context.Context, machine string, public bool, knock DirectKnock) (DirectLine, error) {
		opts := rtcplane.Options{Loopback: true}
		if dials.Add(1) == 1 {
			opts.OpenTimeout = time.Nanosecond
		} else {
			<-second
		}
		return rtcDirect(ctx, machine, public, knock, opts, rtcplane.Dial)
	}
	at := relay.Base(id) + "/api/pair"
	if held := relay.HeldOf(at); held != "sealing" {
		t.Errorf("before a session: %q", held)
	}
	open(t, relay, id)
	waitFor(t, "the first dial's end told", func() bool { _, viewer := linkRows(t, mac); return len(viewer) == 1 })
	if _, viewer := linkRows(t, mac); viewer[0].Step != "missed" || viewer[0].Stage != "plain" || viewer[0].Why != "ice" || viewer[0].ICE == "" || viewer[0].Connection == "" {
		t.Errorf("the device's word of the dial that never opened: %+v", viewer[0])
	}
	if held := relay.HeldOf(at); held != "ice" {
		t.Errorf("after a dial that never opened: %q", held)
	}
	close(second)
	waitFor(t, "the direct link", func() bool { return relay.DirectVia(id) != "" })
	if held := relay.HeldOf(at); held != "" {
		t.Errorf("on a direct line: %q", held)
	}
	relay.directLine(id).Close()
	waitFor(t, "the line's end told", func() bool { _, viewer := linkRows(t, mac); return len(viewer) == 2 })
	machine, viewer := linkRows(t, mac)
	if viewer[1].Step != "ended" || viewer[1].Why != "closed here" || viewer[1].Via != "lan" {
		t.Errorf("the device's word of the line's end: %+v", viewer[1])
	}
	steps := []string{}
	for _, row := range machine {
		steps = append(steps, fmt.Sprintf("%d %s", row.Knock, row.Step))
	}
	for _, want := range []string{"1 answered", "2 answered", "2 opened"} {
		if !slices.Contains(steps, want) {
			t.Errorf("the machine's own steps are %v, want %q among them", steps, want)
		}
	}
}

// A device whose key the machine does not take: refused at every knock, and it says so here.
func TestARefusedKnockIsKeptAsUnpaired(t *testing.T) {
	relay, mac, id := rtcRelay(t, "a-key-the-machine-forgot")
	relay.Direct = RTCDirect
	open(t, relay, id)
	waitFor(t, "the reason", func() bool { return relay.HeldOf(relay.Base(id)+"/") == "unpaired" })
	time.Sleep(200 * time.Millisecond)
	res, err := http.Get(mac + "/__log")
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	var asked []struct{ Path string }
	if err := json.NewDecoder(res.Body).Decode(&asked); err != nil {
		t.Fatal(err)
	}
	for _, one := range asked {
		if one.Path == "/api/rtc/report" {
			t.Error("a device the machine does not know asked to write in its record")
		}
	}
	if relay.HeldOf("https://elsewhere.example/") != "" {
		t.Error("an address of no machine has a reason")
	}
	relay.Kept.Remove(CodeKey(id))
	if held := relay.HeldOf(relay.Base(id) + "/"); held != "unpaired" {
		t.Errorf("with no connect code held: %q", held)
	}
}

func TestWhyADialOpenedNothing(t *testing.T) {
	for want, err := range map[string]error{
		"old-mac":   &rtcplane.UnboundError{Why: rtcplane.ErrNoBinding},
		"unproved":  &rtcplane.UnboundError{Why: rtcplane.ErrBindNotProved},
		"unpaired":  fmt.Errorf("%w: %w", rtcplane.ErrNoAnswer, &refusedKnock{401}),
		"no answer": fmt.Errorf("%w: %w", rtcplane.ErrNoAnswer, &refusedKnock{503}),
		"sealing":   fmt.Errorf("%w: %w", rtcplane.ErrNoAnswer, ErrNotCodeSealed),
		"ice":       &rtcplane.NeverOpenedError{Stuck: "ice checking"},
		"timeout":   context.DeadlineExceeded,
		"failed":    errors.New("no peer connection"),
	} {
		if got := whyMissed(err); got != want {
			t.Errorf("%v: %q, want %q", err, got, want)
		}
	}
}

// The machine refuses a whole report for one word it does not know (rtc-links-log.ts · readRtcReport).
func TestAStateTheMachineDoesNotKnowIsLeftOut(t *testing.T) {
	never := &rtcplane.NeverOpenedError{ICE: "unknown", Connection: "connecting", Stuck: "ice unknown"}
	if s := missedStep("stun", time.Now(), never); s.ICE != "" || s.Connection != "connecting" || s.Why != "ice" {
		t.Errorf("%+v", s)
	}
}

// What cannot be told now waits, the newest of it, and no session is opened for it.
func TestStepsWaitForASession(t *testing.T) {
	relay := &Relay{APIOrigin: "http://relay.invalid", Kept: &MemKV{}}
	for i := range directStepsKept + 5 {
		relay.tell(macID, directStep{Step: "missed", MS: int64(i)})
	}
	if kept := relay.steps.waiting[macID]; len(kept) != directStepsKept || kept[0].MS != 5 {
		t.Fatalf("%d kept, from %d", len(kept), kept[0].MS)
	}
}
