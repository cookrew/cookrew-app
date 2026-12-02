package ownerlink

import (
	"bufio"
	"errors"
	"net"
	"sync"
	"testing"
	"time"
)

// The daemon's own asks (owner-link.ts · ask): the owner's end answers them,
// with what its hands gave or the error in words — bytes included.
func TestAsk(t *testing.T) {
	ours, theirs := net.Pipe()
	l := New(ours, nil)
	defer l.Close()
	l.SetAsk(func(channel string, args []any) (any, error) {
		switch channel {
		case "$shell:capture":
			return map[string]any{"png": []byte{0x89, 'P', 'N', 'G'}}, nil
		case "$shell:refuse":
			return nil, errors.New("no screen to capture")
		}
		return nil, errors.New("nothing hears " + channel)
	})
	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		defer theirs.Close()
		sc := bufio.NewScanner(theirs)
		for _, q := range []struct {
			id      float64
			channel string
		}{{1, "$shell:capture"}, {2, "$shell:refuse"}, {3, "$shell:nowhere"}} {
			line, _ := encodeLine(map[string]any{"t": "ask", "id": q.id, "channel": q.channel, "args": []any{map[string]any{"op": "frames"}}})
			theirs.Write(line)
		}
		replies := map[float64]map[string]any{}
		for len(replies) < 3 && sc.Scan() {
			v, err := decodeLine(sc.Bytes())
			if err != nil {
				continue
			}
			f, _ := v.(map[string]any)
			if f["t"] != "reply" {
				continue
			}
			id, _ := f["id"].(float64)
			replies[id] = f
		}
		if len(replies) != 3 {
			t.Errorf("replies %v", replies)
			return
		}
		value, _ := replies[1]["value"].(map[string]any)
		if replies[1]["ok"] != true {
			t.Errorf("capture refused: %v", replies[1])
		} else if png, ok := value["png"].([]byte); !ok || len(png) != 4 {
			t.Errorf("bytes did not cross: %#v", replies[1])
		}
		if replies[2]["ok"] != false || replies[2]["error"] != "no screen to capture" {
			t.Errorf("a refusal: %v", replies[2])
		}
		if replies[3]["ok"] != false {
			t.Errorf("an unheard ask: %v", replies[3])
		}
	}()
	waited := make(chan struct{})
	go func() { wg.Wait(); close(waited) }()
	select {
	case <-waited:
	case <-time.After(10 * time.Second):
		t.Fatal("the asks were never answered")
	}
}

// An ask with nobody to answer it gets an error, not silence.
func TestAskWithNoHands(t *testing.T) {
	ours, theirs := net.Pipe()
	l := New(ours, nil)
	defer l.Close()
	go func() {
		line, _ := encodeLine(map[string]any{"t": "ask", "id": 7.0, "channel": "$shell:capture", "args": []any{}})
		theirs.Write(line)
		sc := bufio.NewScanner(theirs)
		if !sc.Scan() {
			return
		}
		v, _ := decodeLine(sc.Bytes())
		f, _ := v.(map[string]any)
		if f["ok"] != false || f["error"] != "the owner has no hands for that" {
			t.Errorf("no hands: %v", f)
		}
		theirs.Close()
	}()
	select {
	case <-l.Done():
	case <-time.After(10 * time.Second):
		t.Fatal("no answer")
	}
}
