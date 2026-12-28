package app

import (
	"bufio"
	"encoding/json"
	"fmt"
	"image"
	"net/http"
	"os/exec"
	"strings"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/api"
	"github.com/cookrew/cookrew-app/native/core/h264dec"
	"github.com/cookrew/cookrew-app/native/core/source"
)

// slowDec is a decoder that takes a phone's time over each picture.
type slowDec struct{ took time.Duration }

func (d slowDec) Decode([]byte) (*image.RGBA, error) {
	time.Sleep(d.took)
	return image.NewRGBA(image.Rect(0, 0, 64, 48)), nil
}
func (slowDec) Close() {}

// castMac runs parity/oracle/cast-bridge.mjs: the Mac's real bridged session and H.264 sender.
func castMac(t *testing.T, config map[string]any) string {
	t.Helper()
	raw, _ := json.Marshal(config)
	cmd := exec.Command("node", "../parity/oracle/cast-bridge.mjs", string(raw))
	in, _ := cmd.StdinPipe()
	out, _ := cmd.StdoutPipe()
	if err := cmd.Start(); err != nil {
		t.Skipf("node: %v", err)
	}
	t.Cleanup(func() {
		in.Close()
		cmd.Process.Kill()
		cmd.Wait()
	})
	line, err := bufio.NewReader(out).ReadString('\n')
	var said struct{ Port int }
	if err != nil || json.Unmarshal([]byte(line), &said) != nil || said.Port == 0 {
		t.Fatalf("the cast's Mac said %q (%v)", line, err)
	}
	return fmt.Sprintf("http://127.0.0.1:%d", said.Port)
}

type castMacLog struct {
	Posts []map[string]any `json:"posts"`
	Heard []string         `json:"heard"`
	Last  int              `json:"last"`
}

func (l castMacLog) acks() (apart, queued, receipts int, newest float64) {
	for _, p := range l.Posts {
		if n, ok := p["v"].(float64); ok {
			apart++
			newest = max(newest, n)
		}
		if _, ok := p["a"]; ok {
			receipts++
		}
		texts, _ := p["m"].([]any)
		for _, text := range texts {
			if s, _ := text.(string); strings.HasPrefix(s, `{"t":"vack"`) {
				queued++
				var m struct{ N float64 }
				json.Unmarshal([]byte(s), &m)
				newest = max(newest, m.N)
			}
		}
	}
	return
}

// watchCast shows a card's cast from base with a decoder of the test's, until the Mac has sent its
// chunks and heard the newest acknowledged; what the Mac was posted, and how long the watch took.
func watchCast(t *testing.T, base string, dec h264dec.Decoder, chunks int) (castMacLog, time.Duration) {
	t.Helper()
	prev := newCastDecoder
	t.Cleanup(func() { newCastDecoder = prev })
	started := time.Now()
	var log castMacLog
	log, _ = followCast(t, base, func() (h264dec.Decoder, error) { return dec, nil }, func(*castView) bool {
		log = castMacSaid(t, base)
		_, _, _, newest := log.acks()
		return log.Last >= chunks && int(newest) >= log.Last
	})
	return log, time.Since(started)
}

func castMacSaid(t *testing.T, base string) (log castMacLog) {
	t.Helper()
	res, err := http.Get(base + "/__log")
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	json.NewDecoder(res.Body).Decode(&log)
	return log
}

// followCast shows a card's cast from base until enough says so; what the Mac was sent, and the view.
func followCast(t *testing.T, base string, dec func() (h264dec.Decoder, error), enough func(*castView) bool) (castMacLog, *castView) {
	t.Helper()
	newCastDecoder = dec
	c := api.NewConsole(func() string { return "session" })
	c.Enter(api.Scope{Base: base})
	s, _ := nativeStore(t, "https://docs.example/start", nil)
	s.src = &source.Remote{API: c}
	updates := make(chan func(), 1024)
	s.update = func(fn func()) { updates <- fn }
	v := s.openCast("c1", "", nil)
	t.Cleanup(s.closeCast)
	look := time.NewTicker(50 * time.Millisecond)
	defer look.Stop()
	for deadline := time.After(testSlow * 20 * time.Second); ; {
		select {
		case fn := <-updates:
			fn()
		case <-look.C:
			if enough(v) {
				return castMacSaid(t, base), v
			}
		case <-deadline:
			log := castMacSaid(t, base)
			t.Fatalf("not enough: the Mac sent %d chunks and was posted %v", log.Last, log.Posts)
		}
	}
}

// One H.264 chunk costs the line one acknowledgement at most, apart from the input's messages and
// at most every 120 ms; before, each cost a queued message and a receipt the Mac does not read.
func TestAnH264ChunkCostsAtMostOneAcknowledgement(t *testing.T) {
	if !h264dec.Available() {
		t.Skip("no H.264 decoder on this system: the view keeps JPEG")
	}
	const chunks = 30
	base := castMac(t, map[string]any{"chunks": chunks, "everyMs": 33, "upMs": 100})
	log, took := watchCast(t, base, slowDec{14 * time.Millisecond}, chunks)
	apart, queued, receipts, _ := log.acks()
	t.Logf("%d chunks in %v: %d POSTs, %d with v, %d acknowledgements queued with input, %d paint receipts", log.Last, took.Round(time.Millisecond), len(log.Posts), apart, queued, receipts)
	if queued != 0 {
		t.Errorf("%d acknowledgements queued with the input", queued)
	}
	if receipts != 0 {
		t.Errorf("%d paint receipts for pictures that came as chunks", receipts)
	}
	if most := int(took/(120*time.Millisecond)) + 2; apart > most {
		t.Errorf("%d acknowledgement POSTs in %v, want %d at most", apart, took, most)
	}
	for _, text := range log.Heard {
		if strings.HasPrefix(text, `{"t":"vkey"`) {
			t.Errorf("a whole chain asked for a key frame")
		}
	}
}

// A Mac whose hello does not offer `v` is told as before, in the messages it reads.
func TestAnOlderMacHearsAcknowledgementsAsMessages(t *testing.T) {
	if !h264dec.Available() {
		t.Skip("no H.264 decoder on this system: the view keeps JPEG")
	}
	base := castMac(t, map[string]any{"chunks": 8, "everyMs": 33, "acks": false})
	log, _ := watchCast(t, base, slowDec{}, 8)
	if apart, queued, _, _ := log.acks(); apart != 0 || queued == 0 {
		t.Fatalf("%d as v, %d as messages", apart, queued)
	}
}

// The chunk is acknowledged as it arrives, before the decoder has it.
func TestAChunkIsAcknowledgedBeforeItIsDecoded(t *testing.T) {
	var log sentLog
	acked := -1
	cv := newCastVideo(newCastDecoder, log.send)
	cv.newDecoder = func() (h264dec.Decoder, error) { return decodeFunc(func() { acked = len(log.msgs) }), nil }
	if cv.push(chunk(1, true)) == nil || acked != 1 || log.kinds()[0] != "vack" {
		t.Fatalf("sent %v, %d of them before decoding", log.kinds(), acked)
	}
}

type decodeFunc func()

func (f decodeFunc) Decode([]byte) (*image.RGBA, error) {
	f()
	return image.NewRGBA(image.Rect(0, 0, 4, 2)), nil
}
func (decodeFunc) Close() {}
