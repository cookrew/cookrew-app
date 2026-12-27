package seal2

import (
	"context"
	"errors"
	"fmt"
	"io"
	"sync"
)

// StreamError is how a stream ended other than cleanly (stream.ts · Seal2StreamError).
type StreamError struct {
	Code   int
	Reason string
	Remote bool
}

func (e *StreamError) Error() string {
	return fmt.Sprintf("the sealed stream ended: %s (%d)", e.Reason, e.Code)
}

// Head is a stream's answer: for kind "http", the status and response headers.
type Head struct {
	Status int
	Fields Fields
}

// Stream is one stream of a session (stream.ts · createStream): credit-paced
// writes, a reader that grants credit back as it reads, END and ABORT.
type Stream struct {
	ID     uint32
	Kind   string
	Fields Fields

	c                *Conn
	mu               sync.Mutex
	cond             *sync.Cond
	sendCredit       int64
	receiveAllowance int64
	uncredited       int64
	queue            [][]byte
	headSeen         bool
	headSent         bool
	localEnded       bool
	remoteEnded      bool
	failure          *StreamError
	head             Head
	headCh           chan struct{}
	done             chan struct{}
	retired          bool
}

func newStream(c *Conn, id uint32, kind string, fields Fields, here bool) *Stream {
	s := &Stream{ID: id, Kind: kind, Fields: fields, c: c, sendCredit: StreamWindow, receiveAllowance: StreamWindow,
		headSeen: !here, headSent: here, headCh: make(chan struct{}), done: make(chan struct{})}
	s.cond = sync.NewCond(&s.mu)
	if !here {
		close(s.headCh)
	}
	return s
}

// WaitHead waits for the far end's head.
func (s *Stream) WaitHead(ctx context.Context) (Head, error) {
	select {
	case <-s.headCh:
	case <-ctx.Done():
		s.Abort(AbortCancel, "the caller stopped")
		return Head{}, ctx.Err()
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.failure != nil && !s.headSeenBeforeFailure() {
		return Head{}, s.failure
	}
	return s.head, nil
}

func (s *Stream) headSeenBeforeFailure() bool { return s.head.Status != 0 }

// Done is closed once the stream is over, either way.
func (s *Stream) Done() <-chan struct{} { return s.done }

// Err is why the stream failed, or nil.
func (s *Stream) Err() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.failure == nil {
		return nil
	}
	return s.failure
}

// finishIfDone retires a stream both ends have finished. Called with mu held.
func (s *Stream) finishIfDone() bool {
	if s.failure != nil || !s.localEnded || !s.remoteEnded || !s.headSeen || !s.headSent || s.retired {
		return false
	}
	s.retired = true
	close(s.done)
	return true
}

func (s *Stream) fail(e *StreamError) {
	s.mu.Lock()
	if s.failure != nil || s.retired {
		s.mu.Unlock()
		return
	}
	s.failure = e
	s.queue = nil
	select {
	case <-s.headCh:
	default:
		close(s.headCh)
	}
	s.retired = true
	close(s.done)
	s.cond.Broadcast()
	s.mu.Unlock()
	s.c.Drained() // a writer waiting its turn waits no longer
	s.c.retire(s.ID)
}

// Abort ends the stream both ways, telling the far end.
func (s *Stream) Abort(code int, reason string) {
	s.mu.Lock()
	over := s.failure != nil || s.retired
	s.mu.Unlock()
	if over {
		return
	}
	s.c.send(Frame{Kind: KindAbort, Stream: s.ID, Code: code, Reason: reason})
	s.fail(&StreamError{Code: code, Reason: reason})
}

// Read reads the far end's data; io.EOF after its END.
func (s *Stream) Read(p []byte) (int, error) {
	s.mu.Lock()
	for len(s.queue) == 0 && !s.remoteEnded && s.failure == nil {
		s.cond.Wait()
	}
	if s.failure != nil {
		err := s.failure
		s.mu.Unlock()
		return 0, err
	}
	if len(s.queue) == 0 {
		s.mu.Unlock()
		return 0, io.EOF
	}
	n := copy(p, s.queue[0])
	if n == len(s.queue[0]) {
		s.queue = s.queue[1:]
	} else {
		s.queue[0] = s.queue[0][n:]
	}
	s.uncredited += int64(n)
	var grant int64
	if !s.remoteEnded && s.uncredited >= min(CreditStep, StreamWindow/2) {
		grant = s.uncredited
		s.receiveAllowance += grant
		s.uncredited = 0
	}
	s.mu.Unlock()
	if grant > 0 {
		s.c.send(Frame{Kind: KindCredit, Stream: s.ID, Bytes: uint32(grant)})
	}
	return n, nil
}

// Write sends data as the far end's credit allows.
func (s *Stream) Write(p []byte) (int, error) {
	written := 0
	for written < len(p) {
		s.mu.Lock()
		if !s.headSent {
			s.mu.Unlock()
			return written, errors.New("respond before writing to a stream the far end opened")
		}
		if s.localEnded {
			s.mu.Unlock()
			return written, errors.New("this side of the stream has ended")
		}
		for s.sendCredit <= 0 && s.failure == nil {
			s.cond.Wait()
		}
		if s.failure != nil {
			err := s.failure
			s.mu.Unlock()
			return written, err
		}
		size := min(int64(len(p)-written), s.sendCredit, DataMax)
		s.sendCredit -= size
		s.mu.Unlock()
		sent := int64(s.c.sendData(s, p[written:written+int(size)]))
		written += int(sent)
		if sent < size {
			s.mu.Lock()
			s.sendCredit += size - sent
			s.cond.Broadcast()
			s.mu.Unlock()
		}
		if sent == 0 { // it ended while this waited
			if err := s.Err(); err != nil {
				return written, err
			}
			return written, errors.New("the sealed session has ended")
		}
	}
	return written, nil
}

// CloseWrite ends this side's direction.
func (s *Stream) CloseWrite() error {
	s.mu.Lock()
	if s.failure != nil {
		err := s.failure
		s.mu.Unlock()
		return err
	}
	if !s.headSent {
		s.mu.Unlock()
		return errors.New("respond before ending a stream the far end opened")
	}
	if s.localEnded {
		s.mu.Unlock()
		return nil
	}
	s.localEnded = true
	s.mu.Unlock()
	s.c.send(Frame{Kind: KindEnd, Stream: s.ID})
	s.mu.Lock()
	done := s.finishIfDone()
	s.mu.Unlock()
	if done {
		s.c.retire(s.ID)
	}
	return nil
}

// Respond sends the head of a stream the far end opened.
func (s *Stream) Respond(status int, fields Fields) error {
	s.mu.Lock()
	if s.failure != nil {
		err := s.failure
		s.mu.Unlock()
		return err
	}
	if s.headSent {
		s.mu.Unlock()
		return errors.New("this stream has its head already")
	}
	s.headSent = true
	s.mu.Unlock()
	s.c.send(Frame{Kind: KindHead, Stream: s.ID, Status: status, Fields: fields})
	s.mu.Lock()
	done := s.finishIfDone()
	s.mu.Unlock()
	if done {
		s.c.retire(s.ID)
	}
	return nil
}

func (s *Stream) violation(reason string) { s.Abort(AbortProtocol, reason) }

func (s *Stream) onHead(status int, fields Fields) {
	s.mu.Lock()
	if s.headSeen {
		s.mu.Unlock()
		s.violation("a second head")
		return
	}
	s.headSeen = true
	s.head = Head{status, fields}
	close(s.headCh)
	done := s.finishIfDone()
	s.mu.Unlock()
	if done {
		s.c.retire(s.ID)
	}
}

func (s *Stream) onData(data []byte) {
	s.mu.Lock()
	switch {
	case !s.headSeen:
		s.mu.Unlock()
		s.violation("data before the head")
		return
	case s.remoteEnded:
		s.mu.Unlock()
		s.violation("data after the end")
		return
	case int64(len(data)) > s.receiveAllowance:
		s.mu.Unlock()
		s.Abort(AbortFlow, "sent past its credit")
		return
	}
	s.receiveAllowance -= int64(len(data))
	s.queue = append(s.queue, data)
	s.cond.Broadcast()
	s.mu.Unlock()
}

func (s *Stream) onEnd() {
	s.mu.Lock()
	if !s.headSeen {
		s.mu.Unlock()
		s.violation("an end before the head")
		return
	}
	if s.remoteEnded {
		s.mu.Unlock()
		s.violation("a second end")
		return
	}
	s.remoteEnded = true
	s.cond.Broadcast()
	done := s.finishIfDone()
	s.mu.Unlock()
	if done {
		s.c.retire(s.ID)
	}
}

func (s *Stream) onCredit(n uint32) {
	s.mu.Lock()
	if s.sendCredit+int64(n) > 1<<32 {
		s.mu.Unlock()
		s.violation("credit past any window")
		return
	}
	s.sendCredit += int64(n)
	s.cond.Broadcast()
	s.mu.Unlock()
}
