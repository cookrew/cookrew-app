package seal2

// WHOSE TURN IT IS TO SEAL (turns.ts, with the reasons): start-time fair queueing, in bytes. A
// writer here waits in its own goroutine where the other end's data waits in a queue, so what
// stands in line is the writer. Its place is behind the bytes its stream has had; a stream that
// was away starts where the line is now.
type turns struct {
	now     int64
	had     map[uint32]int64
	waiting []*turn
}

type turn struct {
	stream uint32
	from   int64
}

func (t *turns) wait(stream uint32) *turn {
	w := &turn{stream: stream, from: max(t.now, t.had[stream])}
	t.waiting = append(t.waiting, w)
	return w
}

// next is the turn that may seal: the one furthest behind, the earlier of two alike.
func (t *turns) next() *turn {
	var first *turn
	for _, w := range t.waiting {
		if first == nil || w.from < first.from {
			first = w
		}
	}
	return first
}

// done ends a wait: size is what was sealed, 0 for a writer that gave up.
func (t *turns) done(w *turn, size int) {
	for i, one := range t.waiting {
		if one == w {
			t.waiting = append(t.waiting[:i], t.waiting[i+1:]...)
			break
		}
	}
	if size == 0 {
		return
	}
	t.now = w.from
	for id, from := range t.had {
		if from <= t.now {
			delete(t.had, id)
		}
	}
	if t.had == nil {
		t.had = map[uint32]int64{}
	}
	t.had[w.stream] = w.from + int64(size)
}
