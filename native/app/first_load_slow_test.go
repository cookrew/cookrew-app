package app

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/api"
	"github.com/cookrew/cookrew-app/native/core/source"
)

// A canvas that is still coming is waited for past a try's limit, and asked for once. One whose
// machine stops in the middle of it ends, says so as before, and is asked for again.
func TestAFirstCanvasEndsForSilenceNotForItsLength(t *testing.T) {
	limit, retry := firstLoadLimit, firstLoadRetry
	firstLoadLimit, firstLoadRetry = 200*time.Millisecond, time.Millisecond
	t.Cleanup(func() { firstLoadLimit, firstLoadRetry = limit, retry })
	for name, stops := range map[string]bool{"slow": false, "stops in the middle": true} {
		t.Run(name, func(t *testing.T) {
			var mu sync.Mutex
			asks := 0
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path != "/api/workspace" {
					fmt.Fprint(w, `{"activeId":"w","workspaces":[]}`)
					return
				}
				mu.Lock()
				asks++
				first := asks == 1
				mu.Unlock()
				fmt.Fprint(w, `{"id":"w","name":"Slow",`)
				w.(http.Flusher).Flush()
				if stops && first {
					<-r.Context().Done()
					return
				}
				for range 16 { // longer in all than a try, and than the silence
					time.Sleep(50 * time.Millisecond)
					fmt.Fprint(w, " ")
					w.(http.Flusher).Flush()
				}
				fmt.Fprint(w, `"nodes":[],"connections":[]}`)
			}))
			defer server.Close()
			client := api.NewConsole(nil)
			client.Enter(api.Scope{Base: server.URL})
			client.ReadSilence = 500 * time.Millisecond
			s := &Store{}
			said := ""
			serial := serialUpdates()
			ctx, cancel := context.WithTimeout(t.Context(), testSlow*20*time.Second)
			defer cancel()
			s.firstLoad(ctx, &source.Remote{API: client}, func(fn func()) {
				serial(func() {
					fn()
					if s.Err != "" {
						said = s.Err
					}
				})
			}, 0, 0)
			want := 1
			if stops {
				want = 2
			}
			if s.Workspace == nil || asks != want || s.Err != "" {
				t.Fatalf("loaded %v after %d asks, says %q", s.Workspace != nil, asks, s.Err)
			}
			if stops != strings.Contains(said, "deadline exceeded") {
				t.Fatalf("the person was told %q", said)
			}
		})
	}
}
