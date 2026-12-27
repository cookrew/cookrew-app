package seal2

import (
	"errors"
	"fmt"
	"sync"
	"time"
)

// Conn is one end of a session's streams (connection.ts · createSeal2Connection):
// it seals frames into records for the carrier, delivers what arrives in
// order, keeps what it sent until acknowledged, and pings and acks.
type Conn struct {
	session *Session
	mine    uint32 // 1 for the initiator's odd ids, 0 for the responder's even

	// Out takes each sealed record's wire, in order. It must not block for long.
	out      func(wire []byte, seq uint64, urgent bool)
	onStream func(*Stream)
	onClose  func(why string, clean bool)
	backlog  func() int
	ahead    func() int

	// sendMu orders sealing with sending, and guards what was sent.
	sendMu   sync.Mutex
	room     *sync.Cond
	turns    turns
	kept     []kept
	retained int
	sealed   uint64
	acked    uint64

	mu            sync.Mutex
	streams       map[uint32]*Stream
	nextOwn       uint32
	highestTheirs uint32
	inbox         *inbox
	heardFrames   []Frame
	wantsAck      bool
	ackTimer      *time.Timer
	closed        bool
	leaving       bool
	theyLeave     bool
	goodbye       string
	lastHeard     time.Time
	lastPing      time.Time
	lastData      time.Time // a request or answer frame, either way
	lastBusy      time.Time // two of them close together
	recvMu        sync.Mutex
	openMu        sync.Mutex
}

type kept struct {
	seq  uint64
	wire []byte
}

// ConnOptions are what a connection is made with.
type ConnOptions struct {
	Session   *Session
	Initiator bool
	Send      func(wire []byte, seq uint64, urgent bool)
	// Backlog is bytes on their way and not gone yet (the carrier's queue).
	Backlog func() int
	// Ahead is the most of a stream's data to seal now, 0 until Drained is called (ahead.go). Nil: as
	// much as the streams' credit and HighWater allow.
	Ahead    func() int
	OnStream func(*Stream)
	OnClose  func(why string, clean bool)
}

// NewConn starts a connection on a finished handshake's session.
func NewConn(o ConnOptions) *Conn {
	c := &Conn{session: o.Session, out: o.Send, onStream: o.OnStream, onClose: o.OnClose, backlog: o.Backlog, ahead: o.Ahead,
		streams: map[uint32]*Stream{}, lastHeard: time.Now(), lastPing: time.Now(), lastBusy: time.Now()}
	if c.backlog == nil {
		c.backlog = func() int { return 0 }
	}
	c.room = sync.NewCond(&c.sendMu)
	if o.Initiator {
		c.mine, c.nextOwn = 1, 1
	} else {
		c.nextOwn = 2
	}
	c.inbox = &inbox{session: o.Session, held: map[uint64][]byte{}, deliver: func(plain []byte) {
		f, ok := DecodeFrame(plain)
		if !ok {
			c.heardFrames = append(c.heardFrames, Frame{Kind: 0})
			return
		}
		if f.Kind != KindAck {
			c.wantsAck = true
		}
		c.heardFrames = append(c.heardFrames, f)
	}}
	return c
}

// ID is the session's id.
func (c *Conn) ID() string { return c.session.ID }

// Closed says whether the session has ended.
func (c *Conn) Closed() bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.closed
}

// Expecting is the next sequence number this end waits for.
func (c *Conn) Expecting() uint64 {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.inbox.next
}

// send seals a frame at once and hands it to the carrier.
func (c *Conn) send(f Frame) {
	c.sendMu.Lock()
	broken := c.seal(f)
	c.sendMu.Unlock()
	if broken != "" {
		c.Close(broken)
	}
}

// seal is send under sendMu; it says why the session cannot go on, or "".
func (c *Conn) seal(f Frame) (broken string) {
	plain, err := EncodeFrame(f)
	if err != nil {
		return ""
	}
	urgent := f.Kind != KindAck && f.Kind != KindCredit && f.Kind != KindPing && f.Kind != KindGoaway
	c.mu.Lock()
	closed := c.closed
	if urgent {
		c.carried(time.Now())
	}
	c.mu.Unlock()
	if closed {
		return ""
	}
	if c.retained+len(plain) > HardLimit {
		return "the far end fell too far behind"
	}
	rec, err := c.session.Seal(plain)
	if err != nil {
		return fmt.Sprintf("sealing failed: %v", err)
	}
	wire := EncodeRecord(rec)
	c.kept = append(c.kept, kept{rec.Seq, wire})
	c.retained += len(wire)
	c.sealed = rec.Seq + 1
	// Handed over in sequence: the carrier sends records in the order they were sealed.
	c.out(wire, rec.Seq, urgent)
	return ""
}

// Replay is every kept record from seq on, for a carrier that lost them.
func (c *Conn) Replay(from uint64) [][]byte {
	c.sendMu.Lock()
	defer c.sendMu.Unlock()
	var out [][]byte
	for _, k := range c.kept {
		if k.seq >= from {
			out = append(out, k.wire)
		}
	}
	return out
}

// Drained tells writers waiting for room that the carrier's queue went down.
func (c *Conn) Drained() {
	c.sendMu.Lock()
	c.room.Broadcast()
	c.sendMu.Unlock()
}

// sendData seals the next of a stream's data once the line has room for it and it is the stream's
// turn, and says how much of it that was: 0 when the stream or the session ended first.
func (c *Conn) sendData(s *Stream, data []byte) int {
	c.sendMu.Lock()
	mine := c.turns.wait(s.ID)
	size, broken := 0, ""
	for !c.Closed() && s.Err() == nil {
		if c.turns.next() == mine {
			if piece := c.roomFor(); piece > 0 {
				size = min(len(data), piece)
				broken = c.seal(Frame{Kind: KindData, Stream: s.ID, Data: data[:size]})
				break
			}
		}
		c.room.Wait()
	}
	c.turns.done(mine, size)
	// The next in line may have room too.
	c.room.Broadcast()
	c.sendMu.Unlock()
	if broken != "" {
		c.Close(broken)
	}
	return size
}

// roomFor is the most of a stream's data to seal now, 0 while the line has enough. Under sendMu.
func (c *Conn) roomFor() int {
	if c.retained+c.backlog() > HighWater {
		return 0
	}
	if c.ahead == nil {
		return DataMax
	}
	return c.ahead()
}

func (c *Conn) acknowledged(next uint64) {
	c.sendMu.Lock()
	defer c.sendMu.Unlock()
	if next > c.sealed || next <= c.acked {
		return
	}
	c.acked = next
	i := 0
	for i < len(c.kept) && c.kept[i].seq < next {
		c.retained -= len(c.kept[i].wire)
		i++
	}
	c.kept = c.kept[i:]
	c.room.Broadcast()
}

// OpenStream opens a stream of a kind with its fields (this end's ids, rising).
func (c *Conn) OpenStream(kind string, fields Fields) (*Stream, error) {
	if !IsStreamKind(kind) {
		return nil, errors.New("not a stream kind: " + kind)
	}
	// An id and its OPEN go out together: the far end ends a session whose ids do not rise.
	c.openMu.Lock()
	defer c.openMu.Unlock()
	c.mu.Lock()
	if c.closed {
		c.mu.Unlock()
		return nil, errors.New("the sealed session has ended")
	}
	if c.leaving || c.theyLeave {
		c.mu.Unlock()
		return nil, errors.New("the sealed session is going away")
	}
	own := 0
	for id := range c.streams {
		if id%2 == c.mine {
			own++
		}
	}
	if own >= MaxStreams {
		c.mu.Unlock()
		return nil, errors.New("too many sealed streams open")
	}
	id := c.nextOwn
	c.nextOwn += 2
	s := newStream(c, id, kind, fields, true)
	c.streams[id] = s
	c.mu.Unlock()
	c.send(Frame{Kind: KindOpen, Stream: id, Type: kind, Fields: fields})
	return s, nil
}

func (c *Conn) retire(id uint32) {
	c.mu.Lock()
	delete(c.streams, id)
	c.mu.Unlock()
	c.maybeLeave()
}

func (c *Conn) maybeLeave() {
	c.mu.Lock()
	leave := (c.leaving || c.theyLeave) && len(c.streams) == 0 && !c.closed
	why := c.goodbye
	c.mu.Unlock()
	if leave {
		c.close(why, true)
	}
}

// Receive takes records off the carrier, in any order; each is delivered once.
func (c *Conn) Receive(records []Record) []InboxAnswer {
	c.recvMu.Lock()
	defer c.recvMu.Unlock()
	var answers []InboxAnswer
	c.mu.Lock()
	for _, r := range records {
		if c.closed {
			break
		}
		a := c.inbox.accept(r)
		answers = append(answers, a)
		if a == Taken {
			c.lastHeard = time.Now()
		}
		if a == Duplicate {
			c.wantsAck = true
		}
		if a == Forged {
			break
		}
	}
	frames := c.heardFrames
	c.heardFrames = nil
	c.mu.Unlock()
	for _, f := range frames {
		if f.Kind == 0 {
			c.Close("protocol: a frame that is not one")
			break
		}
		c.heard(f)
	}
	c.mu.Lock()
	ack := c.wantsAck && !c.closed
	c.wantsAck = false
	if ack && c.ackTimer == nil {
		c.ackTimer = time.AfterFunc(AckDelayMs*time.Millisecond, c.sendAck)
	}
	c.mu.Unlock()
	return answers
}

func (c *Conn) sendAck() {
	c.mu.Lock()
	c.ackTimer = nil
	next := c.inbox.next
	c.mu.Unlock()
	c.send(Frame{Kind: KindAck, Next: next})
}

func (c *Conn) heard(f Frame) {
	c.mu.Lock()
	if c.closed {
		c.mu.Unlock()
		return
	}
	switch f.Kind {
	case KindAck, KindCredit, KindPing, KindGoaway:
	default:
		c.carried(time.Now())
	}
	switch f.Kind {
	case KindOpen:
		c.mu.Unlock()
		c.opened(f)
		return
	case KindAck:
		c.mu.Unlock()
		c.acknowledged(f.Next)
		return
	case KindPing:
		c.mu.Unlock()
		return
	case KindGoaway:
		c.theyLeave, c.goodbye = true, f.Reason
		c.mu.Unlock()
		c.maybeLeave()
		return
	}
	s := c.streams[f.Stream]
	c.mu.Unlock()
	if s == nil {
		return
	}
	switch f.Kind {
	case KindHead:
		s.onHead(f.Status, f.Fields)
	case KindData:
		s.onData(f.Data)
	case KindEnd:
		s.onEnd()
	case KindCredit:
		s.onCredit(f.Bytes)
	case KindAbort:
		s.fail(&StreamError{Code: f.Code, Reason: f.Reason, Remote: true})
	}
}

func (c *Conn) opened(f Frame) {
	c.mu.Lock()
	id := f.Stream
	if id%2 == c.mine || id <= c.highestTheirs {
		c.mu.Unlock()
		c.Close("protocol: a stream id out of turn")
		return
	}
	c.highestTheirs = id
	theirs := 0
	for open := range c.streams {
		if open%2 != c.mine {
			theirs++
		}
	}
	refuse := func(code int, reason string) {
		c.mu.Unlock()
		c.send(Frame{Kind: KindAbort, Stream: id, Code: code, Reason: reason})
	}
	switch {
	case c.leaving:
		refuse(AbortRefused, "going away")
		return
	case theirs >= MaxStreams:
		refuse(AbortBusy, "too many streams")
		return
	case c.onStream == nil:
		refuse(AbortUnknownKind, "no streams here")
		return
	}
	s := newStream(c, id, f.Type, f.Fields, false)
	c.streams[id] = s
	c.mu.Unlock()
	c.onStream(s)
}

// carried notes a request or answer frame, under mu.
func (c *Conn) carried(at time.Time) {
	if at.Sub(c.lastData) < QuietGapMs*time.Millisecond {
		c.lastBusy = at
	}
	c.lastData = at
}

// pingDue says whether to ping now, under mu.
func (c *Conn) pingDue(now time.Time) bool {
	if now.Sub(c.lastBusy) <= QuietAfterMs*time.Millisecond {
		return now.Sub(c.lastPing) >= PingMs*time.Millisecond
	}
	// What was heard was acked, which says this end is alive as well as a ping does.
	return now.Sub(c.lastPing) >= QuietPingMs*time.Millisecond && now.Sub(c.lastHeard) >= QuietPingMs*time.Millisecond
}

// Tick is the clock: silence ends the session; a ping goes out every PingMs.
func (c *Conn) Tick(now time.Time) {
	c.mu.Lock()
	if c.closed {
		c.mu.Unlock()
		return
	}
	if now.Sub(c.lastHeard) > SilentMs*time.Millisecond {
		c.mu.Unlock()
		c.Close("the far end went silent")
		return
	}
	ping := c.pingDue(now)
	if ping {
		c.lastPing = now
	}
	c.mu.Unlock()
	c.Drained()
	if ping {
		c.send(Frame{Kind: KindPing})
	}
}

// Goaway opens no more streams, and closes once those open are done.
func (c *Conn) Goaway(reason string) {
	c.mu.Lock()
	if c.closed || c.leaving {
		c.mu.Unlock()
		return
	}
	c.leaving, c.goodbye = true, reason
	c.mu.Unlock()
	c.send(Frame{Kind: KindGoaway, Code: AbortNone, Reason: reason})
	c.maybeLeave()
}

// Close ends the session at once; every stream fails.
func (c *Conn) Close(why string) { c.close(why, false) }

func (c *Conn) close(why string, clean bool) {
	c.mu.Lock()
	if c.closed {
		c.mu.Unlock()
		return
	}
	c.closed = true
	if c.ackTimer != nil {
		c.ackTimer.Stop()
	}
	streams := make([]*Stream, 0, len(c.streams))
	for _, s := range c.streams {
		streams = append(streams, s)
	}
	c.streams = map[uint32]*Stream{}
	c.mu.Unlock()
	for _, s := range streams {
		s.fail(&StreamError{Code: AbortEnded, Reason: "the session ended: " + why})
	}
	c.sendMu.Lock()
	c.kept, c.retained = nil, 0
	c.room.Broadcast()
	c.sendMu.Unlock()
	if c.onClose != nil {
		c.onClose(why, clean)
	}
}
