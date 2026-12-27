package api

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/base64"
	"errors"
	"fmt"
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
		"truncated":    member[:len(member)-1],
		"extra member": append(bytes.Clone(member), member...),
		"too long":     snapshotMember(t, `"`+strings.Repeat("x", InflatedEventMax-1)+`"`),
	} {
		t.Run(name, func(t *testing.T) {
			if _, err := unpackOpening(snapshotData(wire)); !errors.Is(err, errOpeningSnapshot) {
				t.Fatalf("accepted invalid member, error %v", err)
			}
		})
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

func TestOpeningReaderBoundsTheWireFrameBeforeDecoding(t *testing.T) {
	for _, frame := range []string{
		"data: " + strings.Repeat("x", 128<<10) + "\n\n",
		strings.Repeat("data: "+strings.Repeat("x", 1000)+"\n", 128) + "\n",
	} {
		err := readEventsWith(strings.NewReader(frame), func(Event) error {
			t.Error("oversize event was dispatched")
			return nil
		}, nil, 80<<10)
		if !errors.Is(err, errOpeningSnapshot) {
			t.Errorf("wire frame: %v", err)
		}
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
