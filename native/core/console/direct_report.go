package console

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/cookrew/cookrew-app/native/core/rtcplane"
)

// WHAT THIS END SAW OF A DIRECT LINE: why a dial opened none, how long an open
// one lasted, its round trips. The machine writes what it saw of each knock into
// a file of its own (rtc-links-log.ts); these steps go there too, over the
// sealed session, so that one file holds both halves. Kinds, counts and words
// from the lists below: never an address, an SDP or a device's name. The
// machine refuses anything else.

const (
	// directStepsKept is how many steps wait for a machine that cannot be told now, the newest ones.
	directStepsKept  = 40
	directTellWithin = 20 * time.Second
	// An open line's round trips are told after its first minute and then as often as
	// rtcplane keeps them (64 pongs, one every 10 s): an app that is ended says no goodbye.
	directSampleFirst = time.Minute
	directSampleEvery = 10 * time.Minute
)

// directStep is one step, as the machine reads it (rtc-links-log.ts · readRtcReport).
type directStep struct {
	Step       string `json:"step"` // missed, open, ended
	Ago        int64  `json:"ago"`  // seconds before it was told
	Stage      string `json:"stage,omitempty"`
	Why        string `json:"why,omitempty"`
	Status     int    `json:"status,omitempty"`
	MS         int64  `json:"ms,omitempty"`
	ICE        string `json:"ice,omitempty"`
	Connection string `json:"connection,omitempty"`
	Via        string `json:"via,omitempty"`
	S          int64  `json:"s,omitempty"`
	RTT50      int64  `json:"rtt50,omitempty"`
	RTTMax     int64  `json:"rttMax,omitempty"`

	at time.Time
}

// refusedKnock is a machine's answer to a knock other than 200.
type refusedKnock struct{ status int }

func (e *refusedKnock) Error() string {
	return "console: the machine refused the knock (" + http.StatusText(e.status) + ")"
}

// missedDial is a dial that opened no line: each stage it tried, and the last one's error.
type missedDial struct {
	stages []directStep
	err    error
}

func (e *missedDial) Error() string { return e.err.Error() }
func (e *missedDial) Unwrap() error { return e.err }

// missedStep is what one stage's error says.
func missedStep(stage string, began time.Time, err error) directStep {
	now := time.Now()
	s := directStep{Step: "missed", Stage: stage, Why: whyMissed(err), MS: now.Sub(began).Milliseconds(), at: now}
	var refused *refusedKnock
	if errors.As(err, &refused) {
		s.Status = refused.status
	}
	var never *rtcplane.NeverOpenedError
	if errors.As(err, &never) {
		s.ICE, s.Connection = stateWord(never.ICE), stateWord(never.Connection)
	}
	return s
}

// stateWord is a state of ICE or of the connection as the WebRTC library (a browser's, in
// the console) says it, or "" for a word the machine does not know: one such would have it
// refuse everything told with it.
func stateWord(state string) string {
	switch state {
	case "new", "checking", "connecting", "connected", "completed", "disconnected", "failed", "closed":
		return state
	}
	return ""
}

// whyMissed names why no line opened. The first five are the words the app has
// a sentence for (shared/path-badge.ts · DirectHeld).
func whyMissed(err error) string {
	var refused *refusedKnock
	var unbound *rtcplane.UnboundError
	switch {
	case errors.Is(err, rtcplane.ErrNoBinding):
		return "old-mac"
	case errors.As(err, &unbound):
		return "unproved"
	case errors.As(err, &refused) && (refused.status == http.StatusUnauthorized || refused.status == http.StatusForbidden):
		return "unpaired"
	case errors.Is(err, ErrNotCodeSealed):
		return "sealing"
	case errors.Is(err, rtcplane.ErrNeverOpened):
		return "ice"
	case errors.Is(err, context.DeadlineExceeded):
		return "timeout"
	case errors.Is(err, rtcplane.ErrNoAnswer):
		return "no answer"
	}
	return "failed"
}

var heldWords = []string{"old-mac", "unproved", "unpaired", "sealing", "ice"}

// HeldOf says why the session to the machine a relay address reaches stays on
// the relay, in the words of shared/path-badge.ts · DirectHeld; "" when it is
// not on the relay, is not a machine's, or nothing is known.
func (r *Relay) HeldOf(u string) string {
	machine := r.machineAt(u)
	if machine == "" || r.Direct == nil || r.directLine(machine) != nil || r.DeviceSealed(machine) {
		return ""
	}
	if code, held := r.Kept.Get(CodeKey(machine)); !held || !codeShape.MatchString(code) {
		return "unpaired"
	}
	if !r.SealedWith(machine) {
		return "sealing"
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.helds[machine]
}

// setHeld keeps why the machine's session stays on the relay.
func (r *Relay) setHeld(machine, why string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.helds == nil {
		r.helds = map[string]string{}
	}
	r.helds[machine] = why
}

// missed keeps why a dial opened no line, and tells the machine.
func (d *directSearch) missed(began time.Time, err error) {
	if err == nil {
		err = errors.New("console: no line and no error")
	}
	var stages []directStep
	var dial *missedDial
	if errors.As(err, &dial) {
		stages = dial.stages
	} else {
		stages = []directStep{missedStep("", began, err)}
	}
	why := whyMissed(err)
	if !slices.Contains(heldWords, why) {
		why = ""
	}
	d.held(why)
	// A knock refused for the key is not told: the same gate would refuse the telling, and
	// the machine wrote the refusal itself.
	d.tell(slices.DeleteFunc(slices.Clone(stages), func(s directStep) bool { return s.Why == "unpaired" })...)
}

// lineStep is an open line's step: what it runs on, for how long, and its round trips.
func lineStep(step string, line DirectLine, since time.Time) directStep {
	now := time.Now()
	s := directStep{Step: step, Via: viaKind(line.Via()), S: int64(now.Sub(since).Seconds()), at: now}
	if timed, ok := line.(interface {
		RTT() (p50, max time.Duration, ok bool)
	}); ok {
		if p50, most, ok := timed.RTT(); ok {
			s.RTT50, s.RTTMax = p50.Milliseconds(), most.Milliseconds()
		}
	}
	return s
}

func viaKind(via string) string {
	switch network := rtcplane.Classify(via); network {
	case rtcplane.LAN, rtcplane.Tailnet, rtcplane.STUN, rtcplane.TURN:
		return strings.ToLower(string(network))
	}
	return "unknown"
}

// whyEnded names the end of a line that ended by itself; a reason not known here is "other", never its text.
func whyEnded(line DirectLine) string {
	ended, ok := line.(interface{ Err() error })
	var closed *rtcplane.ClosedError
	if !ok || !errors.As(ended.Err(), &closed) {
		return "other"
	}
	switch closed.Reason {
	case "silent", "disconnected", "failed", "closed", "channel closed", "closed here":
		return closed.Reason
	case rtcplane.StallReason:
		return "stalled"
	}
	return "other"
}

// tell sends steps to the machine they are about, over a session it has already.
func (r *Relay) tell(machine string, steps ...directStep) {
	// Never a session opened for its sake.
	now := !r.Resting() && r.SealedWith(machine)
	r.steps.tell(machine, now, func(ctx context.Context, body []byte) error {
		_, _, err := r.ownAsk(ctx, machine, "/api/rtc/report", body)
		return err
	}, steps...)
}

// stepQueue holds the steps no machine has been told yet, by machine.
type stepQueue struct {
	mu      sync.Mutex
	waiting map[string][]directStep
}

// forget drops them all.
func (q *stepQueue) forget() {
	q.mu.Lock()
	q.waiting = nil
	q.mu.Unlock()
}

func (q *stepQueue) put(machine string, before, after []directStep) {
	if q.waiting == nil {
		q.waiting = map[string][]directStep{}
	}
	q.waiting[machine] = newestSteps(append(slices.Clone(before), after...))
}

// tell sends steps with those that waited, if it may now; what cannot be sent
// waits for the next. It does not hold its caller.
func (q *stepQueue) tell(machine string, now bool, send func(ctx context.Context, body []byte) error, steps ...directStep) {
	q.mu.Lock()
	q.put(machine, q.waiting[machine], steps)
	q.mu.Unlock()
	if !now {
		return
	}
	go func() {
		q.mu.Lock()
		waiting := q.waiting[machine]
		delete(q.waiting, machine)
		q.mu.Unlock()
		if len(waiting) == 0 {
			return
		}
		at := time.Now()
		told := make([]directStep, len(waiting))
		for i, s := range waiting {
			s.Ago = max(0, int64(at.Sub(s.at).Seconds()))
			told[i] = s
		}
		body, _ := json.Marshal(map[string]any{"steps": told})
		ctx, cancel := context.WithTimeout(context.Background(), directTellWithin)
		defer cancel()
		// Any answer is an end to it: a machine from before this has no such route.
		if send(ctx, body) != nil {
			q.mu.Lock()
			q.put(machine, waiting, q.waiting[machine])
			q.mu.Unlock()
		}
	}()
}

func newestSteps(steps []directStep) []directStep {
	return slices.Clone(steps[max(0, len(steps)-directStepsKept):])
}
