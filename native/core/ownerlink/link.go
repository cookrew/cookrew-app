package ownerlink

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"sync"
)

// ErrClosed is returned once the link has ended.
var ErrClosed = errors.New("ownerlink: closed")

// RemoteError is a handler's failure as the daemon reported it.
type RemoteError struct{ Message string }

func (e *RemoteError) Error() string { return e.Message }

// EventFunc receives the daemon's events (webContents.send on the owner
// window). It runs on the link's reading goroutine: keep it short.
type EventFunc func(channel string, args []any)

// AskFunc answers the daemon's own requests (owner-link.ts · ask): a screen
// frame, a window's picture, a question only a person can answer. It runs on
// its own goroutine per ask, so it may take a moment; an error is the
// daemon's error, word for word.
type AskFunc func(channel string, args []any) (any, error)

type result struct {
	value any
	err   error
}

// Link is the owner's end of the line. Safe for concurrent use.
type Link struct {
	rw      io.ReadWriteCloser
	onEvent EventFunc

	amu   sync.Mutex
	onAsk AskFunc

	wmu sync.Mutex // one writer at a time: lines must not interleave

	mu      sync.Mutex
	nextID  int64
	pending map[int64]chan result
	err     error

	done chan struct{}
}

// New starts a link over rw. onEvent may be nil.
func New(rw io.ReadWriteCloser, onEvent EventFunc) *Link {
	l := &Link{rw: rw, onEvent: onEvent, pending: map[int64]chan result{}, done: make(chan struct{})}
	go l.read()
	return l
}

// SetAsk makes the owner answer the daemon's asks (nil answers none).
func (l *Link) SetAsk(fn AskFunc) {
	l.amu.Lock()
	l.onAsk = fn
	l.amu.Unlock()
}

// Done is closed when the link ends; Err then says why.
func (l *Link) Done() <-chan struct{} { return l.done }

// Err is why the link ended, or nil while it is open.
func (l *Link) Err() error {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.err
}

// Close ends the link; calls in flight fail with ErrClosed.
func (l *Link) Close() error {
	l.finish(ErrClosed)
	return l.rw.Close()
}

// Invoke calls an ipcMain.handle channel and waits for its answer.
func (l *Link) Invoke(ctx context.Context, channel string, args ...any) (any, error) {
	if args == nil {
		args = []any{}
	}
	ch := make(chan result, 1)
	l.mu.Lock()
	if l.err != nil {
		l.mu.Unlock()
		return nil, l.err
	}
	l.nextID++
	id := l.nextID
	l.pending[id] = ch
	l.mu.Unlock()

	if err := l.write(map[string]any{"t": "invoke", "id": id, "channel": channel, "args": args}); err != nil {
		l.forget(id)
		return nil, err
	}
	select {
	case r := <-ch:
		return r.value, r.err
	case <-ctx.Done():
		l.forget(id)
		return nil, ctx.Err()
	}
}

// Send reaches ipcMain.on listeners; nothing comes back.
func (l *Link) Send(channel string, args ...any) error {
	if args == nil {
		args = []any{}
	}
	return l.write(map[string]any{"t": "send", "channel": channel, "args": args})
}

// Window re-emits a lifecycle event of the real window (focus, blur…) on the
// daemon's owner window. target is "window" or "contents".
func (l *Link) Window(target, name string, args ...any) error {
	if target != "window" && target != "contents" {
		return fmt.Errorf("ownerlink: bad window target %q", target)
	}
	if args == nil {
		args = []any{}
	}
	return l.write(map[string]any{"t": "window", "target": target, "name": name, "args": args})
}

func (l *Link) write(frame map[string]any) error {
	line, err := encodeLine(frame)
	if err != nil {
		return err
	}
	if len(line) > MaxLine {
		return fmt.Errorf("ownerlink: frame of %d bytes is over the limit", len(line))
	}
	if err := l.Err(); err != nil {
		return err
	}
	l.wmu.Lock()
	defer l.wmu.Unlock()
	if _, err := l.rw.Write(line); err != nil {
		l.finish(err)
		return err
	}
	return nil
}

func (l *Link) forget(id int64) {
	l.mu.Lock()
	delete(l.pending, id)
	l.mu.Unlock()
}

func (l *Link) finish(err error) {
	l.mu.Lock()
	if l.err != nil {
		l.mu.Unlock()
		return
	}
	l.err = err
	pending := l.pending
	l.pending = map[int64]chan result{}
	l.mu.Unlock()
	for _, ch := range pending {
		ch <- result{err: ErrClosed}
	}
	close(l.done)
}

func (l *Link) read() {
	sc := bufio.NewScanner(l.rw)
	sc.Buffer(make([]byte, 0, 64*1024), MaxLine+1)
	for sc.Scan() {
		line := sc.Bytes()
		if len(line) == 0 {
			continue
		}
		v, err := decodeLine(line)
		if err != nil {
			continue // not a frame; the daemon never sends one, so skip it
		}
		frame, ok := v.(map[string]any)
		if !ok {
			continue
		}
		switch frame["t"] {
		case "ask":
			go l.answer(frame)
		case "result":
			l.deliver(frame)
		case "event":
			channel, _ := frame["channel"].(string)
			args, _ := frame["args"].([]any)
			if channel != "" && l.onEvent != nil {
				l.onEvent(channel, args)
			}
		}
	}
	err := sc.Err()
	if err == nil {
		err = ErrClosed
	}
	l.finish(err)
}

func (l *Link) deliver(frame map[string]any) {
	idf, ok := frame["id"].(float64)
	if !ok {
		return
	}
	id := int64(idf)
	l.mu.Lock()
	ch := l.pending[id]
	delete(l.pending, id)
	l.mu.Unlock()
	if ch == nil {
		return
	}
	if okv, _ := frame["ok"].(bool); okv {
		ch <- result{value: frame["value"]}
		return
	}
	msg, _ := frame["error"].(string)
	ch <- result{err: &RemoteError{Message: msg}}
}

// answer runs one of the daemon's asks and replies with what the owner's hands
// gave it (owner-link.ts · reply): the value, or the error in words.
func (l *Link) answer(frame map[string]any) {
	id, ok := frame["id"].(float64)
	if !ok {
		return
	}
	l.amu.Lock()
	fn := l.onAsk
	l.amu.Unlock()
	channel, _ := frame["channel"].(string)
	args, _ := frame["args"].([]any)
	reply := map[string]any{"t": "reply", "id": id, "ok": true}
	if fn == nil || channel == "" {
		reply["ok"] = false
		reply["error"] = "the owner has no hands for that"
	} else {
		value, err := fn(channel, args)
		if err != nil {
			reply["ok"] = false
			reply["error"] = err.Error()
		} else if value == nil {
			reply["value"] = nil
		} else {
			reply["value"] = value
		}
	}
	if err := l.write(reply); err != nil {
		return
	}
}
