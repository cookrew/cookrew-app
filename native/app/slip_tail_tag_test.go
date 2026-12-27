package app

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/api"
	"github.com/cookrew/cookrew-app/native/core/source"
)

// Run the feed's page bookkeeping through the actual remote source, including a bodyless 304.
type taggedTailSource struct {
	*tailSource
	remote *source.Remote
}

func (s taggedTailSource) RevalidateTurnTail(ctx context.Context, id string, n int, tag string) (source.ValidatedTurnTail, error) {
	return s.remote.RevalidateTurnTail(ctx, id, n, tag)
}

func (s taggedTailSource) WholeTurn(ctx context.Context, id string, index int) (source.TurnRecord, error) {
	return s.remote.WholeTurn(ctx, id, index)
}

func TestSlipRevalidatesOnlyTheTailItHolds(t *testing.T) {
	const newest, round = `W/"last-turn"`, `W/"round"`
	type ask struct{ limit, tag string }
	asks := make(chan ask, 8)
	var n int
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		q := ask{r.URL.Query().Get("limit"), r.URL.Query().Get("etag")}
		asks <- q
		n++
		switch n {
		case 1:
			w.Header().Set("ETag", newest)
			_, _ = w.Write([]byte(`{"turns":[{"index":4,"reply":"Newest"}],"total":4}`))
		case 2:
			w.Header().Set("ETag", round)
			_, _ = w.Write([]byte(`{"turns":[{"index":3,"prompt":"First","reply":"Older"},{"index":4,"prompt":"Second","reply":"Newest"}],"total":4}`))
		case 3:
			w.WriteHeader(http.StatusNotModified)
		case 4:
			// The machine changed, or no longer sends validators. This answer replaces the page.
			_, _ = w.Write([]byte(`{"turns":[{"index":5,"prompt":"Third","reply":"Changed"}],"total":5}`))
		}
	}))
	defer server.Close()
	client := api.NewConsole(nil)
	client.Enter(api.Scope{Base: server.URL})
	s, desk := tailStore(t, taggedTailSource{&tailSource{accountSource: &accountSource{}}, &source.Remote{API: client}})
	a := FleetAgent{ID: "a", Phase: "offline"}
	s.slipLastTurns(a)
	desk.land()
	if got := <-asks; got != (ask{"1", ""}) {
		t.Fatalf("cold read: %+v", got)
	}
	s.slipTurns(a)
	desk.land()
	if got := <-asks; got != (ask{"8", ""}) {
		t.Fatalf("widened read reused another page's tag: %+v", got)
	}
	h := s.slips.hist[a.ID]
	if h.got != 8 || !h.more || len(h.records) != 2 {
		t.Fatalf("wrong held page: %+v", h)
	}
	a.Phase = "thinking"
	s.slipTurns(a)
	desk.land()
	if got := <-asks; got != (ask{"8", round}) {
		t.Fatalf("revalidation: %+v", got)
	}
	if h.got != 8 || !h.more || h.tag != round || len(h.records) != 2 || h.records[1].Reply != "Newest" {
		t.Fatalf("304 replaced the held page: %+v", h)
	}
	a.Phase = "replied"
	s.slipTurns(a)
	desk.land()
	if got := <-asks; got != (ask{"8", round}) {
		t.Fatalf("changed read: %+v", got)
	}
	if len(h.records) != 1 || h.records[0].Reply != "Changed" || h.tag != "" {
		t.Fatalf("new response did not replace the page and its tag: %+v", h)
	}
}

// Restarting a read at a previously used stamp cannot make its earlier answer current again.
func TestSlipKeepsNewestReadAcrossRepeatedStamp(t *testing.T) {
	arrived := make(chan chan string, 3)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		answer := make(chan string, 1)
		select {
		case arrived <- answer:
		case <-r.Context().Done():
			return
		}
		select {
		case text := <-answer:
			w.Header().Set("ETag", `W/"`+text+`"`)
			_, _ = w.Write([]byte(`{"turns":[{"index":4,"reply":"` + text + `"}],"total":4}`))
		case <-r.Context().Done():
		}
	}))
	defer server.Close()
	client := api.NewConsole(nil)
	client.Enter(api.Scope{Base: server.URL})
	s, desk := tailStore(t, taggedTailSource{&tailSource{accountSource: &accountSource{}}, &source.Remote{API: client}})
	a := FleetAgent{ID: "a", Phase: "thinking"}
	ask := func(phase string) chan string {
		t.Helper()
		a.Phase = phase
		s.slipLastTurns(a)
		select {
		case answer := <-arrived:
			return answer
		case <-time.After(5 * time.Second):
			t.Fatal("turn-page request did not arrive")
			return nil
		}
	}
	first := ask("replied") // a feed's first page is let come: the race is between those after it
	first <- "first"
	desk.land()
	early, middle, latest := ask("thinking"), ask("waiting"), ask("thinking")
	latest <- "latest"
	desk.land()
	early <- "early"
	desk.land()
	middle <- "middle"
	desk.land()
	h := s.slips.hist[a.ID]
	if len(h.records) != 1 || h.records[0].Reply != "latest" || h.tag != `W/"latest"` {
		t.Fatalf("an earlier read replaced the page: %+v", h)
	}
	inFlight := ask("replied")
	// A read acknowledgement invalidates the stamp while a request is out.
	h.at = "-"
	inFlight <- "outdated"
	desk.land()
	if len(h.records) != 1 || h.records[0].Reply != "latest" || h.tag != `W/"latest"` {
		t.Fatalf("a read invalidated by acknowledgement replaced the page: %+v", h)
	}
}
