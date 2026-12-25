package app

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/audio"
)

// Voice in the box (use-spoken-replies.ts, reply-voice.ts, use-dictation.ts):
// 🔊 reads the box's agent's replies aloud in the Mac's local voice
// (POST /api/speak, chunk by chunk); the mic opens the Mac's ear (listen:start)
// and the words it hears land in the draft of the agent they were meant for.

type promptVoice struct {
	on, reading bool
	gen         int
	was         struct{ id, phase string }
	player      *audio.Player
}

type promptEar struct {
	asked, avail bool
	phase        string // idle hearing closing
	heard        string
	aim          string // the draft the words go to
	aimSet       bool
	// lent is the hearing a machine drawn inside this window has open with this window's ear
	// (lentEar): what the ear says is that machine's, until a final or an error.
	lent func(json.RawMessage)
}

// heardActivity reads a reply aloud as the box's agent finishes one (shouldSpeak).
func (s *Store) heardActivity(a Activity) {
	v := &s.pr.voice
	to, _ := s.promptTo()
	was := v.was
	if a.TerminalID != to {
		if was.id != to {
			v.was.id, v.was.phase = to, ""
		}
		return
	}
	v.was.id, v.was.phase = to, a.Phase
	if v.on && was.id == to && a.Phase == "replied" && was.phase != "replied" && a.Reply != nil && *a.Reply != "" {
		s.readAloud(*a.Reply)
	}
}

func (s *Store) toggleSpeak() {
	v := &s.pr.voice
	if v.on && v.reading {
		s.stopReading()
		return
	}
	v.on = !v.on
	if v.on {
		s.readAloud("Spoken replies on")
	} else {
		s.stopReading()
	}
}

func (s *Store) stopReading() {
	v := &s.pr.voice
	v.gen++
	v.reading = false
	if v.player != nil {
		v.player.Stop()
		v.player = nil
	}
}

// readAloud asks the local voice for each chunk in turn and plays it; a newer reading stops this one.
func (s *Store) readAloud(text string) {
	pr, ok := s.src.(source.Prompting)
	if !ok {
		return
	}
	s.stopReading()
	v := &s.pr.voice
	gen := v.gen
	chunks := speechChunks(speakableText(text, speakMax))
	if len(chunks) == 0 {
		return
	}
	v.reading = true
	lang := "en"
	for _, c := range chunks {
		if hasCjk(c) {
			lang = "zh"
		}
	}
	go func() {
		ctx, cancel := context.WithCancel(s.ctx)
		defer cancel()
		fail := ""
		if okv, err := pr.SpeakAvailable(ctx); err != nil || !okv {
			fail = "Spoken replies need the Mac's local voice, which is not installed."
		}
		for i := 0; fail == "" && i < len(chunks); i++ {
			id := fmt.Sprintf("reply-%d-%d", gen, i)
			cctx, ccancel := context.WithTimeout(ctx, 60*time.Second)
			b, _, err := pr.SpeakAudio(cctx, id, chunks[i], lang)
			ccancel()
			if err != nil {
				fail = "The reply could not be read aloud: " + err.Error()
				break
			}
			snd, err := decodeSpoken(b) // spoken_native.go, spoken_js.go
			if err != nil {
				fail = "The reply could not be read aloud: " + err.Error()
				break
			}
			done := make(chan struct{})
			stillOn := true
			s.update(func() {
				if s.pr.voice.gen != gen {
					stillOn = false
					close(done)
					return
				}
				p := snd.NewPlayer()
				p.OnEnd(func() { close(done) })
				s.pr.voice.player = p
				p.Play()
			})
			<-done
			if !stillOn {
				return
			}
		}
		s.update(func() {
			if s.pr.voice.gen != gen {
				return
			}
			s.pr.voice.reading, s.pr.voice.player = false, nil
			if fail != "" {
				s.promptError(fail)
			}
		})
	}()
}

// PhoneEar is a phone's own recognizer (native/speech). heard gets its events in the Mac's
// ear's shape (listen:event: partial, final, error), from any goroutine, until a final or an
// error: the phone's words take the desk's road into the draft, and leave as typed words do.
type PhoneEar interface {
	Available(ctx context.Context) (bool, error)
	Start(ctx context.Context, heard func(json.RawMessage)) error
	Stop(ctx context.Context) error
}

// phoneEar is a PhoneEar as the box's ear, its events brought to the store.
type phoneEar struct {
	PhoneEar
	heard func(json.RawMessage)
}

func (p phoneEar) ListenAvailable(ctx context.Context) (bool, error) { return p.Available(ctx) }
func (p phoneEar) ListenStop(ctx context.Context) error              { return p.Stop(ctx) }
func (p phoneEar) ListenStart(ctx context.Context) (bool, error) {
	err := p.Start(ctx, p.heard)
	return err == nil, err
}

// lentEar is a window's own ear (its machine's: the microphone of the desk the person sits
// at) as a machine drawn inside that window hears with it. The words are said here and land in
// that machine's draft, as a phone's own recognizer's do (PhoneEar): before, the same prompt
// box had no mic once the window showed another machine. One ear, one box at a time.
type lentEar struct{ win *Store }

var errEarInUse = errors.New("the microphone is already listening")

// onUI runs fn on the window's own goroutine and waits for it, or at once where there is none (a test's store).
func (l lentEar) onUI(fn func()) {
	if l.win.update == nil {
		fn()
		return
	}
	done := make(chan struct{})
	l.win.update(func() { fn(); close(done) })
	select {
	case <-done:
	case <-time.After(10 * time.Second):
	}
}

func (l lentEar) Available(ctx context.Context) (bool, error) {
	ear, ok := l.win.ear()
	if !ok {
		return false, nil
	}
	return ear.ListenAvailable(ctx)
}

func (l lentEar) Start(ctx context.Context, heard func(json.RawMessage)) error {
	ear, ok := l.win.ear()
	if !ok {
		return errors.New("this window has no microphone")
	}
	taken := false
	l.onUI(func() {
		e := &l.win.pr.ear
		if taken = l.win.listening() || e.lent != nil; !taken {
			e.lent = heard
		}
	})
	if taken {
		return errEarInUse
	}
	started, err := ear.ListenStart(ctx)
	if err == nil && started {
		return nil
	}
	l.onUI(func() { l.win.pr.ear.lent = nil })
	if err == nil {
		err = errors.New("no ear answered")
	}
	return err
}

func (l lentEar) Stop(ctx context.Context) error {
	ear, ok := l.win.ear()
	if !ok {
		return nil
	}
	return ear.ListenStop(ctx)
}

// earTakeBack ends a hearing the machine inside this window had open: that machine is let go
// of, and the ear is not left listening for a box nobody sees.
func (s *Store) earTakeBack() {
	if s.pr.ear.lent == nil {
		return
	}
	s.pr.ear.lent = nil
	if ear, ok := s.ear(); ok && s.ctx != nil {
		go ear.ListenStop(s.ctx)
	}
}

// ear is the box's ear: the phone's own where it has one, else the source's (the Mac's).
func (s *Store) ear() (source.Ear, bool) {
	if s.PhoneEar != nil {
		return phoneEar{s.PhoneEar, func(raw json.RawMessage) { s.update(func() { s.onListen(raw) }) }}, true
	}
	ear, ok := s.src.(source.Ear)
	return ear, ok
}

// askEar asks once whether the ear is there: no ear, no mic.
func (s *Store) askEar() {
	e := &s.pr.ear
	ear, ok := s.ear()
	if e.asked || !ok || s.ctx == nil {
		return
	}
	e.asked = true
	go func() {
		ctx, cancel := context.WithTimeout(s.ctx, 10*time.Second)
		defer cancel()
		yes, err := ear.ListenAvailable(ctx)
		s.update(func() { s.pr.ear.avail = err == nil && yes })
	}()
}

func (s *Store) listening() bool { return s.pr.ear.phase != "" && s.pr.ear.phase != "idle" }

// toggleEar opens the ear for the agent in the box, or closes it: the words land once it closes.
func (s *Store) toggleEar(to string) {
	ear, ok := s.ear()
	if !ok {
		return
	}
	e := &s.pr.ear
	if s.listening() {
		e.phase = "closing"
		go ear.ListenStop(s.ctx)
		return
	}
	s.pr.err = ""
	e.phase, e.heard, e.aim, e.aimSet = "hearing", "", to, true
	go func() {
		ctx, cancel := context.WithTimeout(s.ctx, 10*time.Second)
		defer cancel()
		started, err := ear.ListenStart(ctx)
		if err == nil && started {
			return
		}
		why := "The microphone did not start."
		if err != nil {
			why = "The microphone did not start: " + err.Error()
		}
		s.update(func() { s.earDone("", why) })
	}()
}

// onListen is the Mac's ear speaking (listen:event).
func (s *Store) onListen(raw json.RawMessage) {
	var ev struct {
		Kind, Text, Message string
	}
	if json.Unmarshal(raw, &ev) != nil {
		return
	}
	if lent := s.pr.ear.lent; lent != nil {
		// The ear is lent to the machine drawn inside this window: the words are that machine's.
		if ev.Kind == "final" || ev.Kind == "error" {
			s.pr.ear.lent = nil
		}
		lent(raw)
		return
	}
	if !s.listening() {
		return
	}
	switch ev.Kind {
	case "partial":
		s.pr.ear.heard = ev.Text
	case "final":
		s.earDone(ev.Text, "")
	case "error":
		s.earDone("", ev.Message)
	}
}

// earDone closes the ear: the words go into the draft they were meant for, as it is now.
func (s *Store) earDone(words, why string) {
	e := &s.pr.ear
	aim := e.aim
	e.phase, e.heard, e.aimSet = "idle", "", false
	if jsTrim(words) != "" {
		d := s.promptDraft(aim)
		*d = withHeard(*d, words)
	}
	if why != "" {
		s.promptError(why)
	}
}
