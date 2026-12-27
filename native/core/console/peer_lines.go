package console

import (
	"bytes"
	"context"
	"errors"
	"io"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// PeerLines are the direct lines of the daemon's own sessions to the account's
// other computers (src/main/peer-lines.ts, which says what crosses the port). The
// daemon holds each session and seals it with this computer's key; the app is its
// wire: it looks for a line (directSearch), and carries the session's requests over
// it. All that passes here is sealed: this end can lose it and not read it.
type PeerLines struct {
	// Direct opens a line and Network names the network, as Relay has them.
	Direct  DirectDial
	Network func() string

	// send says one message to the daemon. Safe from any goroutine; it may block.
	send  func(map[string]any)
	steps stepQueue
	// every shortens the waits in tests.
	every time.Duration

	mu       sync.Mutex
	sessions map[float64]*peerSession
}

// NewPeerLines makes the app's end; send says one message to the daemon.
func NewPeerLines(send func(map[string]any)) *PeerLines {
	return &PeerLines{send: send, sessions: map[float64]*peerSession{}}
}

// peerSession is one session of the daemon's, as the app was told of it.
type peerSession struct {
	lines   *PeerLines
	id      float64
	machine string
	public  atomic.Bool
	rest    restState
	over    chan struct{}

	mu    sync.Mutex
	line  DirectLine
	lineN int // the line's number; each is a new one
	lastN int // the last number given: a line, or a knock
	asks  map[int]chan map[string]any
	calls map[float64]context.CancelFunc
}

// Done, Closed and Rehome are the session as the search reads it. The daemon moves
// the session itself, when it is told of a line and of its end.
func (s *peerSession) Done() <-chan struct{} { return s.over }
func (s *peerSession) Closed() bool {
	select {
	case <-s.over:
		return true
	default:
		return false
	}
}
func (s *peerSession) Rehome() {}

// Handle takes one message of the daemon's. It runs where the owner link is read and
// never waits: what answers does so on a goroutine of its own.
func (p *PeerLines) Handle(m map[string]any) {
	id, _ := m["id"].(float64)
	if m["t"] == "session" {
		p.begin(id, m)
		return
	}
	p.mu.Lock()
	s := p.sessions[id]
	if m["t"] == "over" {
		delete(p.sessions, id)
	}
	p.mu.Unlock()
	if s == nil {
		return
	}
	switch m["t"] {
	case "over":
		close(s.over)
	case "used":
		used, _ := m["used"].(bool)
		public, _ := m["public"].(bool)
		s.public.Store(public)
		s.rest.set(!used)
	case "knocked":
		s.mu.Lock()
		n, _ := m["ask"].(float64)
		waiting := s.asks[int(n)]
		delete(s.asks, int(n))
		s.mu.Unlock()
		if waiting != nil {
			waiting <- m // it has room for the one answer
		}
	case "drop":
		s.mu.Lock()
		n, _ := m["line"].(float64)
		line := s.line
		if s.lineN != int(n) {
			line = nil
		}
		s.mu.Unlock()
		if line != nil {
			go line.Close() // the search sees its end
		}
	case "open":
		s.open(m)
	case "cancel":
		req, _ := m["req"].(float64)
		s.mu.Lock()
		cancel := s.calls[req]
		s.mu.Unlock()
		if cancel != nil {
			cancel()
		}
	}
}

// Close ends everything: the daemon's port is gone.
func (p *PeerLines) Close() {
	p.mu.Lock()
	sessions := p.sessions
	p.sessions = map[float64]*peerSession{}
	p.mu.Unlock()
	for _, s := range sessions {
		close(s.over)
	}
}

// Via names the direct line the daemon's session to a computer rides now, as Relay.DirectVia does;
// "" on the relay. A line the daemon does not take, or leaves, is dropped here at its word.
func (p *PeerLines) Via(machine string) string {
	p.mu.Lock()
	defer p.mu.Unlock()
	for _, s := range p.sessions {
		if !strings.EqualFold(s.machine, machine) {
			continue
		}
		s.mu.Lock()
		line := s.line
		s.mu.Unlock()
		if line != nil {
			return line.Via()
		}
	}
	return ""
}

func (p *PeerLines) begin(id float64, m map[string]any) {
	machine, _ := m["machine"].(string)
	public, _ := m["public"].(bool)
	if !IsMachineID(machine) || p.Direct == nil {
		return
	}
	s := &peerSession{lines: p, id: id, machine: strings.ToLower(machine), over: make(chan struct{}),
		asks: map[int]chan map[string]any{}, calls: map[float64]context.CancelFunc{}}
	s.public.Store(public)
	p.mu.Lock()
	if p.sessions[id] != nil {
		p.mu.Unlock()
		return
	}
	p.sessions[id] = s
	p.mu.Unlock()
	search := &directSearch{
		machine: s.machine, session: s, rest: &s.rest, dial: p.Direct, network: p.Network, public: s.public.Load,
		knock: func(ctx context.Context, body []byte) (int, []byte, error) { return s.ask(ctx, "offer", body) },
		took:  s.took,
		left:  s.left,
		held:  func(string) {},
		tell: func(steps ...directStep) {
			p.steps.tell(s.machine, !s.rest.resting() && !s.Closed(), func(ctx context.Context, body []byte) error {
				_, _, err := s.ask(ctx, "report", body)
				return err
			}, steps...)
		},
		every: p.every,
	}
	go search.run()
}

func (s *peerSession) say(m map[string]any) {
	m["id"] = s.id
	s.lines.send(m)
}

var errNoKnock = errors.New("console: the daemon could not send it inside its session")

// ask has the daemon send this end's word to the machine, inside the session.
func (s *peerSession) ask(ctx context.Context, kind string, body []byte) (int, []byte, error) {
	answer := make(chan map[string]any, 1)
	s.mu.Lock()
	s.lastN++
	n := s.lastN
	s.asks[n] = answer
	s.mu.Unlock()
	defer func() {
		s.mu.Lock()
		delete(s.asks, n)
		s.mu.Unlock()
	}()
	s.say(map[string]any{"t": "knock", "ask": n, "kind": kind, "body": string(body)})
	select {
	case m := <-answer:
		status, _ := m["status"].(float64)
		if status == 0 {
			return 0, nil, errNoKnock
		}
		said, _ := m["body"].(string)
		return int(status), []byte(said), nil
	case <-ctx.Done():
		return 0, nil, ctx.Err()
	case <-s.over:
		return 0, nil, errNoKnock
	}
}

func (s *peerSession) took(line DirectLine) {
	s.mu.Lock()
	s.lastN++
	s.line, s.lineN = line, s.lastN
	n := s.lineN
	s.mu.Unlock()
	s.say(map[string]any{"t": "took", "line": n})
}

func (s *peerSession) left(line DirectLine) {
	s.mu.Lock()
	n := s.lineN
	s.line, s.lineN = nil, 0
	s.mu.Unlock()
	// Said before it is closed, so that the session is off it when its requests end.
	s.say(map[string]any{"t": "left", "line": n})
	line.Close()
}

// open carries one request of the session over the line it was meant for.
func (s *peerSession) open(m map[string]any) {
	req, _ := m["req"].(float64)
	n, _ := m["line"].(float64)
	ctx, cancel := context.WithCancel(context.Background())
	s.mu.Lock()
	line := s.line
	if s.lineN != int(n) {
		line = nil
	}
	s.calls[req] = cancel
	s.mu.Unlock()
	go func() {
		defer func() {
			cancel()
			s.mu.Lock()
			delete(s.calls, req)
			s.mu.Unlock()
		}()
		if err := s.carry(ctx, line, req, m); err != nil {
			s.say(map[string]any{"t": "error", "req": req})
			return
		}
		s.say(map[string]any{"t": "end", "req": req})
	}()
}

// peerPiece is the most of an answer said in one message.
const peerPiece = 32 * 1024

func (s *peerSession) carry(ctx context.Context, line DirectLine, req float64, m map[string]any) error {
	method, _ := m["method"].(string)
	path, _ := m["path"].(string)
	body, _ := m["body"].([]byte)
	headers, _ := m["headers"].(map[string]any)
	// The session's own calls and nothing else ever goes this way.
	if line == nil || !strings.HasPrefix(path, "/~seal/") {
		return errors.New("console: no such line, or not the session's own call")
	}
	out, err := http.NewRequestWithContext(ctx, method, "http://machine.invalid"+path, bytes.NewReader(body))
	if err != nil {
		return err
	}
	for name, value := range headers {
		if text, ok := value.(string); ok {
			out.Header.Set(name, text)
		}
	}
	res, err := line.Do(out)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	s.say(map[string]any{"t": "head", "req": req, "status": res.StatusCode})
	for {
		piece := make([]byte, peerPiece)
		n, err := res.Body.Read(piece)
		if n > 0 {
			s.say(map[string]any{"t": "chunk", "req": req, "data": piece[:n]})
		}
		if err == io.EOF {
			return nil
		}
		if err != nil {
			return err
		}
	}
}
