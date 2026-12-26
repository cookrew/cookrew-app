package source

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"reflect"
	"sync"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/api"
)

type grownContract struct {
	Turns []struct {
		Block map[string]any
		Final bool
		Total int
	}
	Whole, Light []struct {
		Event string
		Data  json.RawMessage
	}
}

func readGrown(t *testing.T) grownContract {
	t.Helper()
	raw, err := os.ReadFile("testdata/tail-grown.json")
	if err != nil {
		t.Fatal(err)
	}
	var c grownContract
	if err := json.Unmarshal(raw, &c); err != nil {
		t.Fatal(err)
	}
	return c
}

// tailServer is a machine that sends these frames to whoever asks with grow=1, and to anyone else
// the last turn whole.
func tailServer(t *testing.T, frames func(send func(event string, data []byte)), last []byte) (*Remote, func() []string) {
	t.Helper()
	var mu sync.Mutex
	var asked []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		grow := r.URL.Query().Get("grow") == "1"
		mu.Lock()
		asked = append(asked, "grow="+r.URL.Query().Get("grow")+" light="+r.URL.Query().Get("light"))
		mu.Unlock()
		w.Header().Set("Content-Type", "text/event-stream")
		send := func(event string, data []byte) {
			fmt.Fprintf(w, "event: %s\ndata: %s\n\n", event, data)
			w.(http.Flusher).Flush()
		}
		if grow {
			frames(send)
		} else {
			send("tail", last)
		}
		<-r.Context().Done()
	}))
	t.Cleanup(srv.Close)
	client := api.NewConsole(nil)
	client.Enter(api.Scope{Base: srv.URL})
	return &Remote{API: client}, func() []string {
		mu.Lock()
		defer mu.Unlock()
		return append([]string(nil), asked...)
	}
}

func followed(t *testing.T, r *Remote, light bool, n int) []json.RawMessage {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	var got []json.RawMessage
	r.FollowTail(ctx, "t1", light, func(raw json.RawMessage) {
		if got = append(got, raw); len(got) == n {
			cancel()
		}
	})
	if len(got) != n {
		t.Fatalf("%d frames, want %d", len(got), n)
	}
	return got
}

// After every frame the follower is given the turn the machine has: words, steps and all else.
func TestAGrownTailIsTheWholeTurnAfterEveryFrame(t *testing.T) {
	c := readGrown(t)
	for name, frames := range map[string][]struct {
		Event string
		Data  json.RawMessage
	}{"whole": c.Whole, "light": c.Light} {
		t.Run(name, func(t *testing.T) {
			r, asked := tailServer(t, func(send func(string, []byte)) {
				for _, f := range frames {
					var line bytes.Buffer
					json.Compact(&line, f.Data)
					send(f.Event, line.Bytes())
				}
			}, nil)
			for i, raw := range followed(t, r, name == "light", len(frames)) {
				var got struct {
					Block map[string]any
					Final bool
					Total int
				}
				if err := json.Unmarshal(raw, &got); err != nil {
					t.Fatal(err)
				}
				want := c.Turns[i]
				if got.Final != want.Final || got.Total != want.Total {
					t.Fatalf("frame %d: final %v of %d, want %v of %d", i, got.Final, got.Total, want.Final, want.Total)
				}
				if name == "light" { // the steps' words are not here: their number and tools are
					got.Block = shapeOf(got.Block)
					want.Block = shapeOf(want.Block)
				}
				if !reflect.DeepEqual(got.Block, want.Block) {
					t.Fatalf("frame %d (%s):\n%v\nwant\n%v", i, frames[i].Event, got.Block, want.Block)
				}
			}
			if a := asked(); len(a) != 1 {
				t.Fatalf("connected %v", a)
			}
		})
	}
}

func shapeOf(block map[string]any) map[string]any {
	out := map[string]any{}
	for k, v := range block {
		out[k] = v
	}
	delete(out, "light")
	delete(out, "results")
	for _, list := range []string{"activity", "thoughts"} {
		items, _ := out[list].([]any)
		var bare []any
		for _, item := range items {
			step := item.(map[string]any)
			bare = append(bare, map[string]any{"tool": step["tool"], "at": step["at"], "calls": step["calls"]})
		}
		out[list] = bare
	}
	return out
}

// A frame about something this viewer does not hold is not guessed at: it connects again, for
// whole turns only.
func TestAFrameThatDoesNotFitAsksForTheTurnWhole(t *testing.T) {
	whole := `{"block":{"id":"u1","reply":"One","activity":[]},"final":false,"ordinal":1,"total":1}`
	last := `{"block":{"id":"u1","reply":"One and two","activity":[]},"final":true,"ordinal":1,"total":1}`
	for name, frame := range map[string]string{
		"another count":  `{"id":"u1","final":true,"total":1,"reply":"two","holds":{"reply":11,"activity":0,"thoughts":0}}`,
		"another turn":   `{"id":"u2","final":true,"total":1,"holds":{"reply":3,"activity":0,"thoughts":0}}`,
		"no such step":   `{"id":"u1","final":true,"total":1,"steps":{"4":{}},"holds":{"reply":3,"activity":0,"thoughts":0}}`,
		"not a frame":    `[]`,
		"a missing step": `{"id":"u1","final":true,"total":1,"holds":{"reply":3,"activity":1,"thoughts":0}}`,
	} {
		t.Run(name, func(t *testing.T) {
			r, asked := tailServer(t, func(send func(string, []byte)) {
				send("tail", []byte(whole))
				send("grown", []byte(frame))
			}, []byte(last))
			got := followed(t, r, true, 2)
			if string(got[0]) != whole || string(got[1]) != last {
				t.Fatalf("told %s", got)
			}
			if want := []string{"grow=1 light=1", "grow= light=1"}; !reflect.DeepEqual(asked(), want) {
				t.Fatalf("connected %v, want %v", asked(), want)
			}
		})
	}
	t.Run("before any turn", func(t *testing.T) {
		r, _ := tailServer(t, func(send func(string, []byte)) {
			send("grown", []byte(`{"id":"u1","holds":{}}`))
		}, []byte(last))
		followed(t, r, true, 1)
	})
}
