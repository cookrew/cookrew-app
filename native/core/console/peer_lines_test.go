package console

import (
	"bufio"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/console/consoletest"
	"github.com/cookrew/cookrew-app/native/core/ownerlink"
	"github.com/cookrew/cookrew-app/native/core/rtcplane"
)

// standInDaemon is a computer's daemon (parity/oracle/fake-daemon.mjs) with this app's end of its lines.
type standInDaemon struct {
	t     *testing.T
	lines *PeerLines
	wmu   sync.Mutex
	in    interface{ Write([]byte) (int, error) }
	mu    sync.Mutex
	n     int
	asked map[int]chan map[string]any
}

func (d *standInDaemon) say(m map[string]any) {
	raw, err := json.Marshal(ownerlink.Encode(m))
	if err != nil {
		d.t.Error(err)
		return
	}
	d.wmu.Lock()
	defer d.wmu.Unlock()
	_, _ = d.in.Write(append(raw, '\n'))
}

func (d *standInDaemon) ask(m map[string]any) map[string]any {
	d.t.Helper()
	answer := make(chan map[string]any, 1)
	d.mu.Lock()
	d.n++
	m["n"] = d.n
	d.asked[d.n] = answer
	d.mu.Unlock()
	d.say(m)
	select {
	case said := <-answer:
		return said
	case <-time.After(15 * time.Second):
		d.t.Fatalf("no answer to %v", m["t"])
		return nil
	}
}

func (d *standInDaemon) relayed() float64 {
	d.t.Helper()
	calls, _ := d.ask(map[string]any{"t": "relayed"})["calls"].(float64)
	return calls
}

// upload sends a body through the session and holds the far computer's word of it against its hash.
func (d *standInDaemon) upload(size int) {
	d.t.Helper()
	file := bytes.Repeat([]byte("the quick brown fox "), size/20+1)[:size]
	sum := sha256.Sum256(file)
	said := d.ask(map[string]any{"t": "fetch", "method": "POST", "path": "/api/artifacts/file", "body": file})
	text, _ := said["text"].(string)
	if said["status"] != 200.0 || !strings.Contains(text, hex.EncodeToString(sum[:])) || !strings.Contains(text, fmt.Sprintf(`"size":%d`, size)) {
		d.t.Fatalf("a body of %d bytes: %v %s", size, said["status"], text)
	}
}

func startDaemon(t *testing.T, mac, machine string) *standInDaemon {
	t.Helper()
	_, here, _, _ := runtime.Caller(0)
	config, _ := json.Marshal(map[string]any{"mac": mac, "machine": machine})
	cmd := exec.Command("node", filepath.Join(filepath.Dir(here), "../../parity/oracle/fake-daemon.mjs"), string(config))
	in, _ := cmd.StdinPipe()
	out, _ := cmd.StdoutPipe()
	cmd.Stderr = consoletest.LogWriter{T: t}
	if err := cmd.Start(); err != nil {
		t.Skipf("node: %v", err)
	}
	d := &standInDaemon{t: t, in: in, asked: map[int]chan map[string]any{}}
	d.lines = NewPeerLines(func(m map[string]any) { d.say(map[string]any{"t": "port", "data": m}) })
	d.lines.every = 100 * time.Millisecond
	d.lines.Direct = func(ctx context.Context, machine string, public bool, knock DirectKnock) (DirectLine, error) {
		return rtcDirect(ctx, machine, public, knock, rtcplane.Options{Loopback: true}, rtcplane.Dial)
	}
	ready := make(chan struct{})
	ended := make(chan struct{})
	go func() {
		defer close(ended)
		sc := bufio.NewScanner(out)
		sc.Buffer(nil, 64<<20)
		for sc.Scan() {
			var raw any
			if json.Unmarshal(sc.Bytes(), &raw) != nil {
				continue
			}
			m, _ := ownerlink.Decode(raw).(map[string]any)
			switch m["t"] {
			case "ready":
				close(ready)
			case "port":
				data, _ := m["data"].(map[string]any)
				d.lines.Handle(data)
			default:
				n, _ := m["n"].(float64)
				d.mu.Lock()
				answer := d.asked[int(n)]
				delete(d.asked, int(n))
				d.mu.Unlock()
				if answer != nil {
					answer <- m
				}
			}
		}
	}()
	t.Cleanup(func() {
		d.lines.Close()
		in.Close()
		<-ended
		_ = cmd.Wait()
	})
	select {
	case <-ready:
	case <-time.After(20 * time.Second):
		t.Fatal("the daemon did not start")
	}
	return d
}

func (d *standInDaemon) line() DirectLine {
	d.lines.mu.Lock()
	defer d.lines.mu.Unlock()
	for _, s := range d.lines.sessions {
		s.mu.Lock()
		line := s.line
		s.mu.Unlock()
		if line != nil {
			return line
		}
	}
	return nil
}

// The whole road between two computers: the daemon's session opens through the relay, this app
// finds a line to the other computer's real WebRTC end, the session's requests ride it, and the
// relay carries none of them until the line is let go.
func TestADaemonsSessionRidesADirectLineOfTheApps(t *testing.T) {
	mac, machine := consoletest.StartSandbox(t, map[string]any{"rtc": true, "machineId": macID, "grant": "g", "fleet": map[string]any{}, "gauges": map[string]any{}})
	d := startDaemon(t, mac, machine)

	// Not in use: carried by the relay, and nobody knocks.
	d.upload(1000)
	time.Sleep(400 * time.Millisecond)
	if machineSaid, _ := linkRows(t, mac); len(machineSaid) != 0 || d.line() != nil {
		t.Fatalf("a session nobody uses was given a line: %+v", machineSaid)
	}

	if via := d.lines.Via(machine); via != "" {
		t.Errorf("on the relay the session is said to ride %q", via)
	}
	d.say(map[string]any{"t": "use"})
	waitFor(t, "a line", func() bool { return d.line() != nil })
	if via := d.lines.Via(strings.ToUpper(machine)); via == "" || via != d.line().Via() || d.lines.Via(macID+"0") != "" {
		t.Errorf("the line is named %q", via)
	}
	time.Sleep(300 * time.Millisecond) // the long read moves, and a post on its way through the relay ends
	before := d.relayed()
	for range 10 {
		d.upload(3000)
	}
	d.upload(900_000)
	if after := d.relayed(); after != before {
		t.Fatalf("on the line the relay still carried %v of the session's calls", after-before)
	}

	// The line dies by itself: what is asked next goes through the relay at once, and another line is found.
	first := d.line()
	first.Close()
	began := time.Now()
	d.upload(3000)
	if took := time.Since(began); took > 2*time.Second {
		t.Errorf("the first ask after the line died took %v", took)
	}
	if d.relayed() == before {
		t.Error("the relay carried nothing while there was no line")
	}
	waitFor(t, "another line", func() bool { line := d.line(); return line != nil && line != first })

	// No longer used: let go after its rest, and the session goes on.
	d.say(map[string]any{"t": "unuse"})
	waitFor(t, "the line let go", func() bool { return d.line() == nil })
	if via := d.lines.Via(machine); via != "" {
		t.Errorf("back on the relay the session is said to ride %q", via)
	}
	d.upload(3000)

	// The other computer's record holds both ends' word of it.
	waitFor(t, "both halves of the record", func() bool {
		machineSaid, viewer := linkRows(t, mac)
		opened, ended := 0, 0
		for _, row := range machineSaid {
			if row.Step == "opened" {
				opened++
			}
		}
		for _, row := range viewer {
			if row.Step == "ended" {
				ended++
			}
		}
		return opened == 2 && ended >= 1
	})
}

// The app carries the session's own calls and nothing else, on the line they were meant for.
func TestAPeerLineCarriesTheSessionsCallsAlone(t *testing.T) {
	var mu sync.Mutex
	var said []string
	lines := NewPeerLines(func(m map[string]any) {
		mu.Lock()
		said = append(said, fmt.Sprint(m["t"], " ", m["req"]))
		mu.Unlock()
	})
	saw := func(what string) func() bool {
		return func() bool { mu.Lock(); defer mu.Unlock(); return strings.Contains(strings.Join(said, "|"), what) }
	}
	line := &fakeDirect{mac: "http://127.0.0.1:1", done: make(chan struct{})}
	lines.Direct = func(context.Context, string, bool, DirectKnock) (DirectLine, error) { return line, nil }
	lines.Handle(map[string]any{"t": "session", "id": 1.0, "machine": macID})
	waitFor(t, "the line", saw("took"))
	open := func(req, n float64, path string) {
		lines.Handle(map[string]any{"t": "open", "id": 1.0, "line": n, "req": req, "method": "GET", "path": path})
	}
	open(10, 1, "/api/workspace")
	open(11, 9, "/~seal/up")
	waitFor(t, "both refused", func() bool { return saw("error 10")() && saw("error 11")() })
	if line.carried.Load() != 0 {
		t.Fatalf("%d calls went over the line", line.carried.Load())
	}
	lines.Close()
	waitFor(t, "the line let go with the port", saw("left"))
}
