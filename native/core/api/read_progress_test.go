package api

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestGrowingReadWaitsForBytesNotForTheWholeAnswer(t *testing.T) {
	const silence = 500 * time.Millisecond // a byte comes every tenth of it
	for _, mode := range []string{"progress", "stalled body", "stalled headers", "total limit"} {
		t.Run(mode, func(t *testing.T) {
			stopped := make(chan struct{})
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				defer close(stopped)
				if mode != "stalled headers" {
					fmt.Fprint(w, `{"words":"`)
					w.(http.Flusher).Flush()
				}
				if mode == "stalled body" || mode == "stalled headers" {
					<-r.Context().Done()
					return
				}
				for range 16 {
					select {
					case <-r.Context().Done():
						return
					case <-time.After(silence / 10):
						fmt.Fprint(w, "word ")
						w.(http.Flusher).Flush()
					}
				}
				fmt.Fprint(w, `"}`)
			}))
			defer server.Close()
			c := NewConsole(nil)
			c.Enter(Scope{Base: server.URL})
			c.ReadSilence = silence
			limit := 10 * silence
			if mode == "total limit" {
				limit = silence
			}
			ctx, cancel := context.WithTimeout(t.Context(), limit)
			defer cancel()
			got, err := c.GetTaggedGrowing(ctx, "/", "")
			if mode == "progress" {
				if err != nil || len(got.Body) == 0 {
					t.Fatalf("slow answer did not land: %v", err)
				}
			} else if !errors.Is(err, context.DeadlineExceeded) || len(got.Body) != 0 {
				t.Fatalf("got %d bytes and %v, want the existing deadline error", len(got.Body), err)
			}
			select {
			case <-stopped:
			case <-time.After(silence * 4):
				t.Fatal("the canceled request did not end")
			}
		})
	}
}
