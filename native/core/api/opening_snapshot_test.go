package api

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"math/rand"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func snapshotMember(t *testing.T, json string) []byte {
	t.Helper()
	var out bytes.Buffer
	w := gzip.NewWriter(&out)
	w.Header.Extra = []byte{'C', 'R', 2, 0, 0, 0}
	if _, err := w.Write([]byte(json)); err != nil {
		t.Fatal(err)
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	return out.Bytes()
}

func snapshotData(member []byte) []byte {
	return []byte(`"` + base64.StdEncoding.EncodeToString(member) + `"`)
}

func TestOpeningFleetPartsReachTheExistingConsumer(t *testing.T) {
	const first = `{"type":"snapshot","more":true}`
	const rest = `{"type":"rest"}`
	for _, packFirst := range []bool{true, false} {
		var got []Event
		emit := openingEvents(OpeningFleet, func(e Event) { got = append(got, e) })
		frame := Event{Name: "message", Data: []byte(first)}
		if packFirst {
			frame = Event{Name: "snapshot-gzip", Data: snapshotData(snapshotMember(t, first))}
		}
		if err := emit(frame); err != nil {
			t.Fatal(err)
		}
		if err := emit(Event{Name: "rest-gzip", Data: snapshotData(snapshotMember(t, rest))}); err != nil {
			t.Fatal(err)
		}
		if len(got) != 2 || got[0].Name != "message" || got[1].Name != "message" || string(got[0].Data) != first || string(got[1].Data) != rest {
			t.Fatalf("fleet parts: %+v", got)
		}
		if err := emit(frameOfMember(t, "snapshot-gzip", first)); !errors.Is(err, errOpeningSnapshot) {
			t.Fatalf("late snapshot: %v", err)
		}
	}
}

func frameOfMember(t *testing.T, name, json string) Event {
	t.Helper()
	return Event{Name: name, Data: snapshotData(snapshotMember(t, json))}
}

func TestOpeningSnapshotHasAWholeBoundedMember(t *testing.T) {
	member := snapshotMember(t, `{"nodes":[]}`)
	for name, wire := range map[string][]byte{
		"truncated":                         member[:len(member)-1],
		"extra member":                      append(bytes.Clone(member), member...),
		"too long":                          snapshotMember(t, `"`+unlikeLetters(OpeningMax)+`"`),
		"far more than it took on the line": snapshotMember(t, `"`+strings.Repeat("x", 4<<20)+`"`),
	} {
		t.Run(name, func(t *testing.T) {
			if _, err := unpackOpening(snapshotData(wire)); !errors.Is(err, errOpeningSnapshot) {
				t.Fatalf("accepted invalid member, error %v", err)
			}
		})
	}
}

// unlikeLetters is n letters of base64 with nothing in them that repeats.
func unlikeLetters(n int) string {
	b := make([]byte, n*3/4+3)
	rand.New(rand.NewSource(1)).Read(b)
	return base64.StdEncoding.EncodeToString(b)[:n]
}

// A document larger than any seen, whose words repeat as a canvas's do.
func TestALargeOpeningIsWithinItsBudget(t *testing.T) {
	var b strings.Builder
	b.WriteString(`[""`)
	for i := 0; b.Len() < 8<<20; i++ {
		fmt.Fprintf(&b, `,{"id":"card-%08x","kind":"note","title":"A note of the workspace","x":%d,"y":%d}`, i*2654435761, i*37%4000, i*91%3000)
	}
	b.WriteString("]")
	member := snapshotMember(t, b.String())
	plain, err := unpackOpening(snapshotData(member))
	if err != nil || string(plain) != b.String() {
		t.Fatalf("%d bytes from %d on the line: %v", b.Len(), len(member), err)
	}
}

func TestAnInvalidOpeningRetriesInThePlainFormat(t *testing.T) {
	var asked []string
	reads := make(chan string, 4)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		word := r.URL.Query().Get("opening")
		select {
		case reads <- word:
		default:
		}
		w.Header().Set("Content-Type", "text/event-stream")
		if word == "gzip" {
			fmt.Fprint(w, "retry: 1\nevent: workspace-gzip\ndata: \"AAAA\"\n\nevent: workspace\ndata: {\"bad\":true}\n\n")
			return
		}
		fmt.Fprint(w, "event: workspace\ndata: {\"nodes\":[]}\n\n")
	}))
	defer srv.Close()
	c := NewConsole(nil)
	c.Enter(Scope{Base: srv.URL})
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	var got Event
	c.Events(ctx, StreamOptions{Path: "/api/events", Opening: OpeningWorkspace, OnEvent: func(e Event) {
		got = e
		cancel()
	}})
	for len(reads) != 0 {
		asked = append(asked, <-reads)
	}
	if len(asked) != 2 || asked[0] != "gzip" || asked[1] != "" || got.Name != "workspace" || string(got.Data) != `{"nodes":[]}` {
		t.Fatalf("queries %q, event %s %s", asked, got.Name, got.Data)
	}
}

// letterA never ends.
type letterA struct{ read int }

func (r *letterA) Read(p []byte) (int, error) {
	for i := range p {
		p[i] = 'a'
	}
	r.read += len(p)
	return len(p), nil
}

// On every stream, asked for packed or not: an event is bounded as it comes, in one line or in many, and a stream
// is not read again and again for it.
func TestAnEventThatNeverEndsEndsTheStream(t *testing.T) {
	never := func(Event) { t.Error("it was handed on") }
	endless := &letterA{}
	if err := readEvents(io.MultiReader(strings.NewReader("data: "), endless), never, nil); !errors.Is(err, errEventTooLong) || endless.read > EventMax+(1<<20) {
		t.Errorf("a line: %v after %d bytes", err, endless.read)
	}
	if err := readEvents(strings.NewReader(strings.Repeat("data: "+strings.Repeat("x", 1<<20)+"\n", 33)+"\n"), never, nil); !errors.Is(err, errEventTooLong) {
		t.Errorf("many lines: %v", err)
	}
	var got int
	if err := readEvents(strings.NewReader(strings.Repeat("data: "+strings.Repeat("x", 1<<20)+"\n\n", 40)), func(Event) { got++ }, nil); err != nil || got != 40 {
		t.Errorf("many events: %d, %v", got, err)
	}

	var dials atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		dials.Add(1)
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = io.CopyN(w, &letterA{}, EventMax+(1<<20))
	}))
	defer srv.Close()
	c := NewConsole(nil)
	c.Enter(Scope{Base: srv.URL})
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	c.Events(ctx, StreamOptions{Path: "/api/events", OnEvent: never})
	if dials.Load() != 1 {
		t.Errorf("read %d times in 2 s", dials.Load())
	}
}

func TestAnInterruptedFleetOpeningRestartsWithAFreshFirstPart(t *testing.T) {
	const first = `{"type":"snapshot","more":true}`
	const rest = `{"type":"rest","mark":"full"}`
	firstWire := snapshotData(snapshotMember(t, first))
	restWire := snapshotData(snapshotMember(t, rest))
	var dials atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("opening") != "gzip" || r.URL.Query().Get("have") != "" {
			t.Errorf("retry asked for %q", r.URL.RawQuery)
		}
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprintf(w, "retry: 1\nevent: snapshot-gzip\ndata: %s\n\n", firstWire)
		if dials.Add(1) == 2 {
			fmt.Fprintf(w, "event: rest-gzip\ndata: %s\n\n", restWire)
		}
	}))
	defer srv.Close()
	c := NewConsole(nil)
	c.Enter(Scope{Base: srv.URL})
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	var got []string
	c.Events(ctx, StreamOptions{Path: "/api/fleet/stream", Opening: OpeningFleet, KeepInitialSnapshot: true,
		Query: func(bool) string { return "fleet=1&parts=1&have=" },
		OnEvent: func(e Event) {
			got = append(got, string(e.Data))
			if len(got) == 3 {
				cancel()
			}
		},
	})
	if !slices.Equal(got, []string{first, first, rest}) || dials.Load() != 2 {
		t.Fatalf("opening did not start fresh: %v over %d dials", got, dials.Load())
	}
}
