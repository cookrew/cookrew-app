package source

import (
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

type partsFrame struct {
	Event string
	Data  json.RawMessage
}

// partsServer is a machine that sends parts to whoever asks with keep=1, and the last activity whole
// to anybody else.
func partsServer(t *testing.T, parts []partsFrame, whole []partsFrame) (*Remote, func() []string) {
	t.Helper()
	var mu sync.Mutex
	var asked []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		frames := whole
		if r.URL.Path != "/api/events" {
			frames = nil
		} else {
			mu.Lock()
			asked = append(asked, "keep="+r.URL.Query().Get("keep"))
			mu.Unlock()
			if r.URL.Query().Get("keep") == "1" {
				frames = parts
			}
		}
		for _, f := range frames {
			fmt.Fprintf(w, "event: %s\ndata: %s\n\n", f.Event, f.Data)
		}
		w.(http.Flusher).Flush()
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

// heard is the first n activities a source tells.
func heard(t *testing.T, r *Remote, n int) []map[string]any {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	var mu sync.Mutex
	var got []map[string]any
	r.Follow(ctx, func(c Change) {
		if c.Kind != ActivityChanged {
			return
		}
		mu.Lock()
		defer mu.Unlock()
		var one map[string]any
		if err := json.Unmarshal(c.Payload, &one); err != nil {
			t.Errorf("not an activity: %v", err)
		}
		if got = append(got, one); len(got) == n {
			cancel()
		}
	})
	mu.Lock()
	defer mu.Unlock()
	if len(got) != n {
		t.Fatalf("heard %d activities, want %d", len(got), n)
	}
	return got
}

// After every frame the app is handed the activity the machine has, whole.
func TestActivityPartsMakeTheWholeActivity(t *testing.T) {
	raw, err := os.ReadFile("testdata/activity-parts.json")
	if err != nil {
		t.Fatal(err)
	}
	var contract struct {
		Activities []map[string]any
		Frames     []partsFrame
	}
	if err := json.Unmarshal(raw, &contract); err != nil {
		t.Fatal(err)
	}
	r, asked := partsServer(t, contract.Frames, nil)
	for i, got := range heard(t, r, len(contract.Activities)) {
		if !reflect.DeepEqual(got, contract.Activities[i]) {
			t.Fatalf("frame %d (%s %s):\n%v\nwant\n%v", i, contract.Frames[i].Event, contract.Frames[i].Data, got, contract.Activities[i])
		}
	}
	if got := asked(); !reflect.DeepEqual(got, []string{"keep=1"}) {
		t.Fatalf("dialled %v", got)
	}
}

// A part that does not follow what is held is not laid on it: the stream is dialled again, for whole ones.
func TestAPartThatDoesNotFollowAsksForWholeOnes(t *testing.T) {
	first := partsFrame{"activity", json.RawMessage(`{"terminalId":"t1","phase":"thinking","prompt":"Go"}`)}
	last := partsFrame{"activity", json.RawMessage(`{"terminalId":"t1","phase":"replied","prompt":"Go","reply":"Done."}`)}
	for name, part := range map[string]string{
		"one was missed":            `{"terminalId":"t1","n":2,"set":{"phase":"waiting"}}`,
		"the same one again":        `{"terminalId":"t1","n":0,"set":{"phase":"waiting"}}`,
		"an agent never told whole": `{"terminalId":"t2","n":1,"set":{"phase":"waiting"}}`,
		"no count":                  `{"terminalId":"t1","set":{"phase":"waiting"}}`,
		"not a part":                `[]`,
	} {
		t.Run(name, func(t *testing.T) {
			r, asked := partsServer(t, []partsFrame{first, {"activity-part", json.RawMessage(part)}, {"activity-part", json.RawMessage(`{"terminalId":"t1","n":1,"set":{"phase":"idle"}}`)}}, []partsFrame{last})
			got := heard(t, r, 2)
			if got[0]["phase"] != "thinking" || got[1]["phase"] != "replied" {
				t.Fatalf("told %v", got)
			}
			if want := []string{"keep=1", "keep="}; !reflect.DeepEqual(asked(), want) {
				t.Fatalf("dialled %v, want %v", asked(), want)
			}
		})
	}
}

// A machine that knows no parts sends whole ones, and a room's member asks for none: the address of
// their stream is held to its boot nonce.
func TestWholeActivitiesAreHeardAsTheyCome(t *testing.T) {
	two := []partsFrame{{"activity", json.RawMessage(`{"terminalId":"t1","phase":"thinking"}`)}, {"activity", json.RawMessage(`{"terminalId":"t1","phase":"idle"}`)}}
	older, asked := partsServer(t, two, two)
	if got := heard(t, older, 2); got[1]["phase"] != "idle" || len(asked()) != 1 {
		t.Fatalf("an older machine: told %v, dialled %v", got, asked())
	}
	member, asked := partsServer(t, nil, two)
	member.RoomLoose = true
	if got := heard(t, member, 2); got[1]["phase"] != "idle" || !reflect.DeepEqual(asked(), []string{"keep="}) {
		t.Fatalf("a member: told %v, dialled %v", got, asked())
	}
}
