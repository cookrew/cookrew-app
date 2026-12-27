package seal2

import (
	"context"
	"io"
	"net/http"
	"slices"
	"testing"
	"testing/synctest"
	"time"
)

type queuedPost struct {
	seqs   []uint64
	answer chan int
}

// Hold each POST until the test answers it or its real deadline runs out. Use
// the link's sender without the session's idle tick: in the retry test the
// downlink could still be live while every POST times out.
func requeueLine(t *testing.T) (*Link, <-chan queuedPost, <-chan string) {
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	posts := make(chan queuedPost, 64)
	closed := make(chan string, 1)
	k := Carrier{URL: func(path string) string { return "http://fixture.invalid" + path }, RetryEvery: time.Millisecond}
	k.Do = func(req *http.Request) (*http.Response, error) {
		body, err := io.ReadAll(req.Body)
		if err != nil {
			return nil, err
		}
		records, err := (&RecordReader{}).Push(body)
		if err != nil {
			return nil, err
		}
		post := queuedPost{answer: make(chan int, 1)}
		for _, r := range records {
			post.seqs = append(post.seqs, r.Seq)
		}
		posts <- post
		select {
		case status := <-post.answer:
			return &http.Response{StatusCode: status, Body: http.NoBody}, nil
		case <-req.Context().Done():
			return nil, req.Context().Err()
		}
	}
	l := &Link{k: k, ctx: ctx, inFlight: map[*upPost]struct{}{}}
	l.Conn = NewConn(ConnOptions{
		Session: NewSession("fixture", make([]byte, 32), make([]byte, 32), ToResponder),
		Send:    func([]byte, uint64, bool) {},
		OnClose: func(why string, _ bool) { closed <- why },
	})
	return l, posts, closed
}

// Only sequence and size matter to this fixture; the held line never opens a record.
func queueFixture(l *Link, seq uint64, size int, urgent bool) {
	l.send(EncodeRecord(Record{Seq: seq, Box: make([]byte, size)}), seq, urgent)
}

func nextQueuedPost(t *testing.T, posts <-chan queuedPost) queuedPost {
	t.Helper()
	select {
	case post := <-posts:
		return post
	case <-time.After(upTimeout / 4):
		t.Fatal("no new POST arrived")
		return queuedPost{}
	}
}

func TestReturnedUploadRecordsKeepQueueOrder(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		l, posts, _ := requeueLine(t)
		for seq := range 3 {
			queueFixture(l, uint64(seq), 96<<10, false)
		}
		first := nextQueuedPost(t, posts)
		if !slices.Equal(first.seqs, []uint64{0, 1, 2}) {
			t.Fatalf("first POST: %v", first.seqs)
		}
		const total = Window + 43
		for seq := 3; seq < total; seq++ {
			queueFixture(l, uint64(seq), 32, false)
		}
		time.Sleep(upTimeout)
		for want := uint64(0); want < total; {
			post := nextQueuedPost(t, posts)
			for _, seq := range post.seqs {
				if seq != want {
					t.Fatalf("sent record %d, want %d", seq, want)
				}
				want++
			}
			post.answer <- http.StatusNoContent
		}
	})
}

func TestReturnedUrgentRecordOpensBesideAPost(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		l, posts, _ := requeueLine(t)
		queueFixture(l, 0, 2048, true)
		queueFixture(l, 1, 144<<10, false)
		queueFixture(l, 2, 144<<10, false)
		if post := nextQueuedPost(t, posts); !slices.Equal(post.seqs, []uint64{0, 1, 2}) {
			t.Fatalf("first POST: %v", post.seqs)
		}
		time.Sleep(upTimeout / 2)
		queueFixture(l, 3, 2048, true)
		if post := nextQueuedPost(t, posts); !slices.Equal(post.seqs, []uint64{3}) {
			t.Fatalf("second POST: %v", post.seqs)
		}
		time.Sleep(upTimeout / 2)
		// The second POST has half its time left; it is deliberately unanswered.
		if post := nextQueuedPost(t, posts); !slices.Equal(post.seqs, []uint64{0}) {
			t.Fatalf("urgent retry: %v", post.seqs)
		}
	})
}

func TestReturnedUploadRecordsKeepTheirRetryCount(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		l, posts, closed := requeueLine(t)
		for seq := range 3 {
			queueFixture(l, uint64(seq), 96<<10, false)
		}
		if post := nextQueuedPost(t, posts); !slices.Equal(post.seqs, []uint64{0, 1, 2}) {
			t.Fatalf("first POST: %v", post.seqs)
		}
		time.Sleep((upTries + 2) * (upTimeout + time.Second))
		synctest.Wait()
		select {
		case why := <-closed:
			if why != "the line up stopped answering" {
				t.Fatalf("link closed for %q", why)
			}
		default:
			t.Fatal("the link did not close when its retries ran out")
		}
		if len(posts) != upTries {
			t.Fatalf("%d retries, want %d after the original timed-out batch", len(posts), upTries)
		}
		for len(posts) != 0 {
			if post := <-posts; !slices.Equal(post.seqs, []uint64{0}) {
				t.Fatalf("retry was not split: %v", post.seqs)
			}
		}
	})
}
