package noteline

import (
	"context"
	"reflect"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/api"
)

func n(tag string, at int64) Note { return Note{Tag: tag, At: at} }

func tags(ns []Note) []string {
	var out []string
	for _, x := range ns {
		out = append(out, x.Tag)
	}
	return out
}

func TestTheFirstLookTellsNothingAndTheNextTellsWhatWasMissed(t *testing.T) {
	b, show, again, over := Book{}.Stand(Standing{Boot: "x", Notes: []Note{n("agent:a", 5)}})
	if show != nil || again != nil || over != nil || b.At != 5 {
		t.Fatalf("first look: show %v again %v over %v book %+v", show, again, over, b)
	}
	// The line dropped; two came while it was away.
	b, show, _, _ = b.Stand(Standing{Boot: "x", Notes: []Note{n("agent:a", 5), n("agent:b", 7), n("agent:c", 9)}})
	if got := tags(show); !reflect.DeepEqual(got, []string{"agent:b", "agent:c"}) || b.At != 9 {
		t.Fatalf("missed: %v book %+v", got, b)
	}
	// One was read elsewhere while it was away again, one still stands.
	b, show, again, over = b.Stand(Standing{Boot: "x", Notes: []Note{n("agent:a", 5), n("agent:c", 9)}})
	if show != nil || !reflect.DeepEqual(tags(again), []string{"agent:c"}) || !reflect.DeepEqual(over, []string{"agent:b"}) {
		t.Fatalf("read elsewhere: show %v again %v over %v", show, again, over)
	}
	if !reflect.DeepEqual(b.Shown, []string{"agent:c"}) {
		t.Fatalf("shown %v", b.Shown)
	}
}

func TestAMachineThatHadNothingAtFirstIsHeardFromItsFirstNote(t *testing.T) {
	b, _, _, _ := Book{}.Stand(Standing{Boot: "x"})
	_, show, _, _ := b.Stand(Standing{Boot: "x", Notes: []Note{n("agent:a", 1700000000000)}})
	if len(show) != 1 {
		t.Fatalf("show %v", show)
	}
}

func TestAMachineStartedAgainEndsNothingByForgettingIt(t *testing.T) {
	b := Book{Boot: "x", At: 9, Shown: []string{"agent:c"}}
	b, _, _, over := b.Stand(Standing{Boot: "y"})
	if over != nil || !reflect.DeepEqual(b.Shown, []string{"agent:c"}) {
		t.Fatalf("over %v shown %v", over, b.Shown)
	}
	if b, was := b.Clear("agent:c"); !was || len(b.Shown) != 0 {
		t.Fatalf("clear: %v %+v", was, b)
	}
}

func TestANoteIsHeardOnce(t *testing.T) {
	b := Book{Boot: "x", At: 5}
	b, news := b.Hear(n("agent:a", 6))
	if !news {
		t.Fatal("news not heard")
	}
	if _, twice := b.Hear(n("agent:a", 6)); twice {
		t.Fatal("heard twice")
	}
	b, _ = b.Hear(n("agent:a", 8))
	if !reflect.DeepEqual(b.Shown, []string{"agent:a"}) || b.Looked().Shown != nil || b.Looked().At != 8 {
		t.Fatalf("book %+v", b)
	}
}

func TestTheNetworkChangingDialsAnewAtOnce(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	dials := make(chan struct{}, 8)
	heard := make(chan string, 8)
	l := &Line{
		Dial: func(ctx context.Context, emit func(api.Event), opened func()) error {
			opened()
			emit(api.Event{Name: "standing", Data: []byte(`{"boot":"x","notes":[]}`)})
			emit(api.Event{Name: "note", Data: []byte(`{"tag":"agent:a","at":3}`)})
			dials <- struct{}{}
			<-ctx.Done()
			return ctx.Err()
		},
		On: Heard{Note: func(n Note) { heard <- n.Tag }},
	}
	go l.Run(ctx)
	wait := func(what string) {
		t.Helper()
		select {
		case <-dials:
		case <-time.After(time.Second):
			t.Fatal(what)
		}
	}
	wait("never dialled")
	if got := <-heard; got != "agent:a" {
		t.Fatalf("heard %q", got)
	}
	l.Kick(false) // the alarm: a line that speaks is left alone
	select {
	case <-dials:
		t.Fatal("a live line was dialled again")
	case <-time.After(50 * time.Millisecond):
	}
	l.Kick(true)
	wait("not dialled anew")
}
