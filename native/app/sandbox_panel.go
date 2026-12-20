package app

import (
	"context"
	"encoding/json"
	"slices"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// The cloud sandbox orders (new-thing/sandbox-panel.ts · createSandboxPanel):
// providers once, orders refreshed while one is moving, one act at a time,
// and the one line under the list (a refusal, a slow end, what a Remove did).

const (
	sandboxRefresh     = 3 * time.Second
	sandboxStarting    = time.Second // an order on its way to ready is read every second
	sandboxSlowRefresh = 30 * time.Second
	endingSlow         = 5 * time.Minute
	noticeFor          = 10 * time.Second
	tryAgain           = "That did not work. Try again."
)

type sandboxPanel struct {
	providers     []providerOffer
	orders        []sandboxOrder
	dismissed     []string
	busy          string
	problem       string
	offersProblem string
	loadedOffers  bool
	loadingOffers bool
	notice        string
	slow          string
	reading       bool
	revision      int
	endedByMe     map[string]string
	endingSince   map[string]time.Time
	watching      bool
	// confirm is the Remove the sheet asks about (sandbox_remove_confirm.go); nil when none.
	confirm *sandboxConfirm
	// awaiting is the order this app just placed, opened once ready; ready is the note
	// for one that became ready after the person moved on (sandbox_ready_open.go).
	awaiting *sandboxAwait
	ready    *sandboxReady
}

// cloudAnswer reads {ok, value} | {ok:false, why} | {ok:false, reason} (desktopSandboxes · answer, answerOf).
func cloudAnswer(raw json.RawMessage, err error, value any) (why string) {
	if err != nil {
		return tryAgain
	}
	var a struct {
		OK     bool            `json:"ok"`
		Value  json.RawMessage `json:"value"`
		Why    *string         `json:"why"`
		Reason *string         `json:"reason"`
	}
	if json.Unmarshal(raw, &a) != nil {
		return tryAgain
	}
	if a.OK {
		json.Unmarshal(a.Value, value)
		return ""
	}
	if a.Reason != nil && a.Why == nil {
		return "This window cannot order sandboxes."
	}
	if w := shownSentence(a.Why); w != "" {
		return w
	}
	return tryAgain
}

func moving(o sandboxOrder) bool {
	return o.State == "queued" || o.State == "starting" || o.State == "joined" || o.State == "ending"
}

func starting(o sandboxOrder) bool {
	return o.State == "queued" || o.State == "starting" || o.State == "joined"
}

func (s *Store) sandboxes() (*sandboxPanel, source.CloudSandboxes) {
	src, ok := s.src.(source.CloudSandboxes)
	if s.Clouds != nil {
		src, ok = s.Clouds, true // the console's (ConsoleDeviceCanvas.tsx · consoleCloudSandboxes)
	}
	if !ok {
		return nil, nil
	}
	if s.teams.sandboxes == nil {
		s.teams.sandboxes = &sandboxPanel{endedByMe: map[string]string{}, endingSince: map[string]time.Time{}, dismissed: s.keptDismissed()}
	}
	return s.teams.sandboxes, src
}

// watchSandboxes reads the orders and keeps reading while one is moving.
func (s *Store) watchSandboxes() {
	p, _ := s.sandboxes()
	if p == nil || p.watching || s.account.status.Username == "" {
		return
	}
	p.watching = true
	s.refreshSandboxes(p)
}

func (s *Store) sandboxSay(p *sandboxPanel, notice string) {
	p.notice = notice
	if notice != "" {
		time.AfterFunc(noticeFor, func() {
			s.update(func() {
				if p.notice == notice {
					p.notice = ""
				}
			})
		})
	}
}

func (s *Store) setOrders(p *sandboxPanel, answered []sandboxOrder) {
	var orders []sandboxOrder
	for _, o := range answered {
		if o.State != "ended" {
			orders = append(orders, o)
		}
	}
	now := time.Now()
	since := map[string]time.Time{}
	p.slow = ""
	for _, o := range orders {
		if o.State == "ending" {
			at, ok := p.endingSince[o.ID]
			if !ok {
				at = now
			}
			since[o.ID] = at
			if now.Sub(at) > endingSlow {
				p.slow = sandboxWords("slowEnd")
			}
		}
	}
	p.endingSince = since
	notice := ""
	for id, name := range p.endedByMe {
		if !slices.ContainsFunc(orders, func(o sandboxOrder) bool { return o.ID == id }) {
			notice = sandboxEnded(name)
			delete(p.endedByMe, id)
		}
	}
	previous := p.orders
	p.orders = orders
	s.pruneDismissed(p, answered)
	for _, o := range orders {
		if o.DeviceID == nil {
			continue
		}
		// Prime the desktop guest entry while the sandbox starts. Unlike
		// ready-machine discovery, it never occupies runAccount's retry loop.
		joined := o.State == "joined" && !slices.ContainsFunc(previous, func(prior sandboxOrder) bool {
			return prior.ID == o.ID && prior.State == "joined" && prior.DeviceID != nil && *prior.DeviceID == *o.DeviceID
		})
		if joined {
			s.warmSandboxGuest(*o.DeviceID)
		}
		if o.State == "ready" {
			s.machineArriving(*o.DeviceID)
		}
	}
	if notice != "" {
		s.sandboxSay(p, notice)
	}
	s.sandboxArrived(p)
}

func (s *Store) refreshSandboxes(p *sandboxPanel) {
	_, src := s.sandboxes()
	if p.reading || src == nil {
		return
	}
	p.reading = true
	started := p.revision
	later(s, 30*time.Second, src.SandboxOrders, func(raw json.RawMessage, err error) {
		p.reading = false
		var orders []sandboxOrder
		if cloudAnswer(raw, err, &orders) == "" && started == p.revision && p.busy == "" {
			s.setOrders(p, orders)
		}
		s.scheduleSandboxes(p)
	})
}

func (s *Store) scheduleSandboxes(p *sandboxPanel) {
	if !p.watching || p.busy != "" || !slices.ContainsFunc(p.orders, moving) {
		return
	}
	wait := sandboxRefresh
	if slices.ContainsFunc(p.orders, starting) {
		wait = sandboxStarting
	}
	if p.slow != "" {
		wait = sandboxSlowRefresh
	}
	time.AfterFunc(wait, func() { s.update(func() { s.refreshSandboxes(p) }) })
}

func (s *Store) loadSandboxProviders(p *sandboxPanel) {
	_, src := s.sandboxes()
	if p.loadingOffers || src == nil {
		return
	}
	p.loadingOffers = true
	later(s, 30*time.Second, src.SandboxProviders, func(raw json.RawMessage, err error) {
		p.loadingOffers = false
		var rows []providerOffer
		if why := cloudAnswer(raw, err, &rows); why != "" {
			p.offersProblem, p.loadedOffers = why, true
			return
		}
		p.providers, p.offersProblem, p.loadedOffers = rows, "", true
	})
}

// sandboxAct is act: one at a time; the answer's order replaces its row.
func (s *Store) sandboxAct(p *sandboxPanel, key, id string, work func(context.Context, source.CloudSandboxes) (json.RawMessage, error), then func(order *sandboxOrder, why string)) {
	_, src := s.sandboxes()
	if p.busy != "" || src == nil {
		return
	}
	p.revision++
	p.notice, p.busy, p.problem = "", key, ""
	later(s, time.Minute, func(ctx context.Context) (json.RawMessage, error) { return work(ctx, src) }, func(raw json.RawMessage, err error) {
		var order *sandboxOrder
		why := cloudAnswer(raw, err, &order)
		if why == "" {
			gone := id
			if order != nil {
				gone = order.ID
			}
			rest := slices.DeleteFunc(slices.Clone(p.orders), func(o sandboxOrder) bool { return o.ID == gone })
			if order != nil {
				rest = append([]sandboxOrder{*order}, rest...)
			}
			s.setOrders(p, rest)
		}
		p.busy, p.problem = "", why
		s.scheduleSandboxes(p)
		then(order, why)
	})
}

// aheadOrderID is the row of an order the registry has not answered yet (owner 12-20: the screen
// moves first): "Starting…" stands from the press, and the registry's own row takes its place.
const aheadOrderID = "ahead-order"

// orderSandbox orders a sandbox. Its Starting row stands at once and made runs with it; refused
// (when set) hears a refusal, after the row is gone.
func (s *Store) orderSandbox(p *sandboxPanel, provider, task string, made func(), refused func()) {
	task = jsTrim(task)
	if _, src := s.sandboxes(); p.busy != "" || src == nil {
		return
	}
	ahead := sandboxOrder{ID: aheadOrderID, State: "starting"}
	ahead.Provider.DeviceID = provider
	p.orders = append([]sandboxOrder{ahead}, slices.DeleteFunc(slices.Clone(p.orders), isAheadOrder)...)
	mark := s.focusMark()
	made()
	s.sandboxAct(p, "order", "", func(ctx context.Context, src source.CloudSandboxes) (json.RawMessage, error) {
		return src.SandboxOrder(ctx, provider, task)
	}, func(order *sandboxOrder, why string) {
		p.orders = slices.DeleteFunc(slices.Clone(p.orders), isAheadOrder)
		if why != "" {
			s.loadSandboxProviders(p)
			s.refreshSandboxes(p)
			if refused != nil {
				refused()
			}
			return
		}
		s.awaitSandbox(p, order, mark)
	})
}

func isAheadOrder(o sandboxOrder) bool { return o.ID == aheadOrderID }

// retrySandbox orders a failed sandbox again, from the same server with the same
// first task, in one press; once the new order is in, the failed row goes (its
// Dismiss, kept). A refusal stays on the sandboxes' line and the failed row stays.
func (s *Store) retrySandbox(p *sandboxPanel, o sandboxOrder) {
	if o.State != "failed" || o.Provider.DeviceID == "" {
		return
	}
	task := ""
	if o.FirstTask != nil {
		task = *o.FirstTask
	}
	failed := o.ID
	kept := p.dismissed
	s.orderSandbox(p, o.Provider.DeviceID, task, func() { s.dismissOrder(p, failed) }, func() {
		p.dismissed = kept // refused: the failed row stays
		s.keepDismissed(kept)
	})
}

func (s *Store) endSandbox(p *sandboxPanel, id string) {
	name := "Cloud sandbox"
	for _, o := range p.orders {
		if o.ID == id {
			if n := shownSentence(&o.Name); n != "" {
				name = n
			}
		}
	}
	s.sandboxAct(p, "end:"+id, id, func(ctx context.Context, src source.CloudSandboxes) (json.RawMessage, error) {
		return src.SandboxEnd(ctx, id)
	}, func(order *sandboxOrder, why string) {
		switch {
		case why != "":
			s.loadSandboxProviders(p)
			s.refreshSandboxes(p)
		case order == nil:
			delete(p.endedByMe, id)
			s.sandboxSay(p, sandboxAlreadyEnded(name))
			s.refreshSandboxes(p)
		case order.State == "ended":
			s.sandboxSay(p, sandboxEnded(name))
		default:
			p.endedByMe[id] = shownOr(order.Name, "Cloud sandbox")
		}
	})
}

func shownOr(s, otherwise string) string {
	if v := shownSentence(&s); v != "" {
		return v
	}
	return otherwise
}
