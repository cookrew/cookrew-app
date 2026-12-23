package app

import (
	"context"
	"encoding/json"
	"time"

	"github.com/cookrew/cookrew-app/native/core/console"
	"github.com/cookrew/cookrew-app/native/core/source"
)

// The unlock sheet (UnlockSheet.tsx), set up unlock (UnlockGrantSheet.tsx)
// and approve another device (UnlockGrantPrompt.tsx), over the flows in
// unlock_flow.go.

// unlockDoorSource is a way to the Mac's door: the Mac's own page asks it
// directly (remoteUnlockBegin, remoteUnlock). Away from it the same routes go
// over the relay, which seals them with the Mac's connect code (the Mac answers
// nothing else).
type unlockDoorSource interface {
	UnlockBegin(ctx context.Context) (json.RawMessage, error)
	Unlock(ctx context.Context, sealed string) (json.RawMessage, error)
}

// grantApprover is approving another device: the Mac's own page or the sealed session only.
type grantApprover interface {
	GrantPending(ctx context.Context) (json.RawMessage, error)
	GrantDecide(ctx context.Context, id string, allow bool) (json.RawMessage, error)
}

// unlockForgetter is a door that takes a remembered box's id back.
type unlockForgetter interface {
	UnlockForget(ctx context.Context, id string) (json.RawMessage, error)
}

// directDoor asks the Mac's door over src. paired: src is the session the Mac's
// connect code seals, where the Mac can keep a remembered password's id.
type directDoor struct {
	src    unlockDoorSource
	paired bool
}

// road is the context a door's asks go with: a paired door's leave only inside the
// session the connect code seals (console.CodeSealed), or not at all.
func (d directDoor) road(ctx context.Context) context.Context {
	if d.paired {
		return console.CodeSealed(ctx)
	}
	return ctx
}

func (d directDoor) Begin(ctx context.Context) (unlockBegin, error) {
	var b unlockBegin
	raw, err := d.src.UnlockBegin(d.road(ctx))
	if err == nil {
		err = json.Unmarshal(raw, &b)
	}
	return b, err
}

func (d directDoor) Send(ctx context.Context, sealed string) (unlockAnswer, error) {
	var a unlockAnswer
	raw, err := d.src.Unlock(d.road(ctx), sealed)
	if err == nil {
		err = json.Unmarshal(raw, &a)
	}
	return a, err
}

func (d directDoor) SealedV2() bool { return d.paired }

func (d directDoor) Forget(ctx context.Context, id string) (bool, error) {
	f, ok := d.src.(unlockForgetter)
	if !d.paired || !ok {
		return false, nil
	}
	var said struct {
		OK bool `json:"ok"`
	}
	raw, err := f.UnlockForget(d.road(ctx), id)
	if err == nil {
		err = json.Unmarshal(raw, &said)
	}
	return said.OK, err
}

type shownKey struct {
	key, trust          string
	saved, rememberable bool
	words               []string
}

type unlockSheetState struct {
	way      string // opening ready needs-code failed
	stale    bool
	changed  bool
	failed   string
	deps     *unlockDeps
	ownPage  bool
	shown    *shownKey
	busy     bool
	err      string
	password string
	pasted   string
	remember bool
	done     func()
}

func (s *Store) openUnlockSheet(done func()) {
	u := &unlockSheetState{done: done}
	s.use.unlock = u
	s.unlockWay(u)
}

func (s *Store) closeUnlockSheet(unlocked bool) {
	u := s.use.unlock
	s.use.unlock = nil
	if unlocked && u != nil && u.done != nil {
		u.done()
	}
}

// unlockWay is useUnlockWay: how this device reaches the door.
func (s *Store) unlockWay(u *unlockSheetState) {
	u.deps, u.shown = nil, nil
	src, door := s.src.(unlockDoorSource)
	switch {
	case door && s.useWhere() == "here":
		u.way, u.ownPage = "ready", true
		u.deps = &unlockDeps{door: directDoor{src: src}, vault: s.useVault(), plainRemember: true}
		s.prepareUnlock(u)
	case s.heldCode() == "":
		u.way = "needs-code"
	case door:
		// Away with the Mac's connect code: the relay carries this sealed, and the Mac
		// answers nothing else. Once the relay sends this Mac nothing outside that session
		// (pairedCode), pairing is where the Mac was checked: its key is taken as it comes,
		// with no words to compare, and Remember keeps a box only the Mac opens, for as
		// long as the app runs (unlock_kept.go). The password is never kept here.
		u.way, u.ownPage = "ready", false
		code := s.pairedCode()
		u.deps = &unlockDeps{door: directDoor{src: src, paired: code != ""}, vault: s.useVault(), codeID: codeLabel(code), paired: code != ""}
		s.prepareUnlock(u)
	default:
		u.way, u.failed = "failed", unlockNeedsSeal
	}
}

func (s *Store) prepareUnlock(u *unlockSheetState) {
	deps := *u.deps
	go func() {
		ctx, cancel := context.WithTimeout(s.ctx, 20*time.Second)
		defer cancel()
		p, err := prepareUnlock(ctx, deps)
		var words []string
		if err == nil && p.Kind == "ready" {
			words, err = wordsOfKey(p.Key)
		}
		s.update(func() {
			if s.use.unlock != u {
				return
			}
			switch {
			case err != nil:
				u.err = err.Error()
			case p.Kind == "done":
				s.closeUnlockSheet(true)
			case p.Kind == "error":
				u.err = p.Message
			default:
				u.shown = &shownKey{key: p.Key, trust: p.Trust, saved: p.Saved, rememberable: p.Rememberable, words: words}
			}
		})
	}()
}

func (s *Store) unlockNow(u *unlockSheetState) {
	if u.deps == nil || u.shown == nil {
		// Nothing to send yet: the way there failed, and this press is the retry.
		u.err = ""
		s.unlockWay(u)
		return
	}
	deps, shown := *u.deps, *u.shown
	var pw *string
	if !shown.saved {
		p := u.password
		pw = &p
	}
	remember := u.remember && rememberOffered(u.ownPage, shown.rememberable)
	u.busy, u.err = true, ""
	go func() {
		ctx, cancel := context.WithTimeout(s.ctx, 30*time.Second)
		defer cancel()
		r, err := runUnlock(ctx, deps, shown.key, pw, remember)
		var words []string
		if err == nil && r.Kind == "changed" {
			words, err = wordsOfKey(r.Key)
		}
		s.update(func() {
			if s.use.unlock != u {
				return
			}
			u.busy, u.password = false, ""
			switch {
			case err != nil:
				// The session may be what failed: the next try gets a new one.
				u.err = err.Error()
				s.unlockWay(u)
			case r.Kind == "done":
				s.closeUnlockSheet(true)
			case r.Kind == "changed":
				// The words of the key now on offer: the reader judges that one, not the one they saw.
				u.shown = &shownKey{key: r.Key, trust: "changed", words: words}
			default:
				u.err = r.Message
				s.prepareUnlock(u)
			}
		})
	}()
}

func (s *Store) unlockUseCode(u *unlockSheetState) {
	code := connectCodeFromInput(u.pasted)
	if code == "" {
		u.err = "That link has no pairing code in it."
		return
	}
	s.keepCode(code)
	u.err = ""
	s.unlockWay(u)
}

func (s *Store) unlockForget(u *unlockSheetState) {
	if u.deps == nil {
		return
	}
	deps := *u.deps
	go func() {
		ctx, cancel := context.WithTimeout(s.ctx, 20*time.Second)
		defer cancel()
		told := forgetRemembered(ctx, deps)
		s.update(func() {
			if s.use.unlock == u {
				u.err = afterForget(told)
				s.prepareUnlock(u)
			}
		})
	}()
}

func (s *Store) unlockTrustNew(u *unlockSheetState) {
	// Exactly the key the reader judged, with no second fetch that could offer another.
	if u.deps != nil && u.shown != nil {
		u.deps.vault.repin(u.deps.machine, u.shown.key)
		u.shown.trust, u.shown.saved = "same", false
	}
}

func (u *unlockSheetState) props(setUp bool) unlockSheetProps {
	p := unlockSheetProps{NeedsCode: u.way == "needs-code", Stale: u.way == "needs-code" && u.stale, Changed: u.way == "needs-code" && u.changed,
		SetUp: setUp, Error: u.err}
	if u.shown != nil {
		p.Trust, p.Words, p.Saved = u.shown.trust, u.shown.words, u.shown.saved
		p.CanRemember = rememberOffered(u.ownPage, u.shown.rememberable)
		p.RememberRun = !u.ownPage && u.shown.rememberable
	} else {
		p.CanRemember = u.ownPage
	}
	p.Busy = u.busy || (u.way != "needs-code" && u.shown == nil && u.err == "" && u.way != "failed")
	if p.Error == "" && u.way == "failed" {
		p.Error = u.failed
	}
	return p
}

// ---- set up unlock from here

type grantSheetState struct {
	phase   grantPhase
	attempt int
	done    func()
}

// grantPollEvery is UnlockGrantSheet.tsx · POLL_MS (a var: tests wait less).
var grantPollEvery = 2 * time.Second

func (s *Store) openGrantSheet(done func()) {
	g := &grantSheetState{done: done}
	s.use.grant = g
	s.startGrantSheet(g)
}

func (s *Store) closeGrantSheet() {
	g := s.use.grant
	s.use.grant = nil
	if g != nil && g.phase.Kind == "done" && g.done != nil {
		g.done()
	}
}

func (s *Store) startGrantSheet(g *grantSheetState) {
	g.attempt++
	attempt := g.attempt
	g.phase = grantPhase{Kind: "starting"}
	api, ok := s.src.(source.UnlockGrants)
	if !ok {
		g.phase = grantPhase{Kind: "failed", Message: "This page cannot set up unlock."}
		return
	}
	alive := func() bool { return s.use.grant == g && g.attempt == attempt }
	fail := func(msg string) {
		s.update(func() {
			if alive() {
				g.phase = grantPhase{Kind: "failed", Message: msg}
			}
		})
	}
	go func() {
		ctx := s.ctx
		session, refusal, err := startGrant(ctx, api)
		switch {
		case err != nil:
			fail(err.Error())
			return
		case session == nil:
			fail(refusal)
			return
		}
		s.update(func() {
			if alive() {
				g.phase = grantPhase{Kind: "waiting", Words: session.Words}
			}
		})
		for {
			select {
			case <-ctx.Done():
				return
			case <-time.After(grantPollEvery):
			}
			// Asked on the UI thread: the sheet may have closed or started again.
			still := make(chan bool, 1)
			s.update(func() { still <- alive() })
			select {
			case ok := <-still:
				if !ok {
					return
				}
			case <-ctx.Done():
				return
			}
			p, err := pollGrant(ctx, api, session)
			if err != nil {
				fail(err.Error())
				return
			}
			if p.Kind == "waiting" {
				continue
			}
			if p.Kind != "done" {
				fail(p.Message)
				return
			}
			s.update(func() {
				if !alive() {
					return
				}
				// keepGrant: the code for the sealed session, and the Mac's unlock key, checked by the same words.
				s.keepCode(p.Code)
				v := s.useVault()
				switch v.trust("", session.UnlockKey) {
				case "new":
					v.pin("", session.UnlockKey)
				case "changed":
					v.repin("", session.UnlockKey)
				}
				g.phase = grantPhase{Kind: "done", By: p.By}
			})
			return
		}
	}()
}

// ---- approve another device (away, and only by a trusted way)

type promptState struct {
	waiting int
	asks    []grantPending
	later   map[string]bool
	busy    bool
	err     string
	asked   int
}

func (s *Store) setGrantsWaiting(n int) {
	p := &s.use.prompt
	p.waiting = n
	ap, ok := s.src.(grantApprover)
	if n == 0 || !ok || s.useWhere() == "here" || s.useReach() != "ready" {
		p.asks = nil
		return
	}
	p.asked++
	mine := p.asked
	s.useCall(ap.GrantPending, func(m map[string]any, err error) {
		if mine != p.asked || err != nil || m == nil {
			return
		}
		p.asks = nil
		if m["ok"] == true {
			b, _ := json.Marshal(m["pending"])
			json.Unmarshal(b, &p.asks)
		}
	})
}

// promptAsk is the ask shown now: the first not put away and not run out.
func (s *Store) promptAsk() *grantPending {
	p := &s.use.prompt
	if _, ok := s.src.(grantApprover); !ok {
		return nil
	}
	now := nowMs()
	for i := range p.asks {
		if a := &p.asks[i]; !p.later[a.ID] && a.Until > now {
			return a
		}
	}
	return nil
}

func (s *Store) decideGrant(ask grantPending, allow bool) {
	ap, ok := s.src.(grantApprover)
	p := &s.use.prompt
	if !ok || p.busy {
		return
	}
	p.busy, p.err = true, ""
	s.useCall(func(ctx context.Context) (json.RawMessage, error) { return ap.GrantDecide(ctx, ask.ID, allow) }, func(m map[string]any, err error) {
		p.busy = false
		switch {
		case err != nil:
			p.err = err.Error()
		case refusalOf(m) != "":
			p.err = refusalOf(m)
		default:
			kept := p.asks[:0]
			for _, a := range p.asks {
				if a.ID != ask.ID {
					kept = append(kept, a)
				}
			}
			p.asks = kept
		}
	})
}

func (s *Store) putGrantAway(ask grantPending) {
	p := &s.use.prompt
	if p.later == nil {
		p.later = map[string]bool{}
	}
	p.err, p.later[ask.ID] = "", true
}
