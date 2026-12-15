package app

import (
	"context"
	"encoding/json"
	"math"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/cookrew/cookrew-app/native/core/console"
	"github.com/egoist/mygo/ui"
)

// console.cookrew.dev/pair (console/ConsolePairPage.tsx · console-pair.ts): the
// phone's half of New device → A phone. The code a computer showed is typed
// here:
//
//	join     the code joins this browser to the account as a phone the computer
//	         is asked to keep, signed with this browser's own key
//	find     the account's computers are asked which one has a code on offer
//	claim    that computer is claimed with a fresh key and a committed secret
//	words    both screens show six words; the owner says on the computer if they
//	         are the same
//	result   the computer's answer: a box only this page can open, with the
//	         address that used to be the QR
//
// The cryptography is p5_phone_pair.go; this is the order and the page.

// p5PairStage is PairStage.
type p5PairStage struct {
	kind      string // checking, joining, finding, words, done, problem
	words     []string
	url       string
	message   string
	action    string // retry, new-code, sign-out
	waitUntil float64
}

// p5PairPage is the page's state on the ConsoleApp.
type p5PairPage struct {
	code   string
	stage  *p5PairStage
	busy   bool
	busyAt time.Time
	// wait is how long a rate refusal still holds, drawn ticking (useSecondsLeft).
	wait int
}

var p5PairStepLine = map[string]string{
	"checking": p5PageChecking, "joining": p5PageJoining, "finding": p5PageFinding, "done": p5PageDone,
}

// p5PairDeps is ConsolePairDeps, over this page's console.
type p5PairDeps struct {
	registry      console.Registry
	who           func() p5BrowserWho
	freshDevice   func() error
	device        func() (console.Device, error)
	joined        func(token string, exp float64, username, deviceID string)
	machines      func(ctx context.Context) ([]console.AccountMachine, string)
	machine       func(id string) console.HTTP
	consoleOrigin string
	now           func() float64
	sleep         func(ms int)
	tell          func(p5PairStage)
}

func (a *ConsoleApp) p5PairDeps() p5PairDeps {
	return p5PairDeps{
		registry: a.C.Registry,
		who: func() p5BrowserWho {
			state := a.C.Session.Get()
			if state.Status == console.StatusIn {
				return p5BrowserWho{in: true, username: state.Username}
			}
			return p5BrowserWho{}
		},
		freshDevice: func() error {
			a.C.ForgetMinted()
			_, err := a.C.DeviceKey(a.ctx)
			return err
		},
		device: func() (console.Device, error) { return a.C.DeviceKey(a.ctx) },
		joined: func(token string, exp float64, username, deviceID string) {
			a.C.Session.Joined(token, exp, username, deviceID)
		},
		machines: func(ctx context.Context) ([]console.AccountMachine, string) {
			answer := a.C.Accounts.Read(ctx, "", 0)
			if !answer.OK {
				return nil, answer.Reason
			}
			return answer.Machines, ""
		},
		machine:       func(id string) console.HTTP { return a.C.Relay.MachineHTTP(id) },
		consoleOrigin: a.pairOrigin(),
		now:           func() float64 { return float64(time.Now().UnixMilli()) },
		sleep:         func(ms int) { time.Sleep(time.Duration(ms) * time.Millisecond) },
		tell:          func(st p5PairStage) { a.p5Pair.stage = &st },
	}
}

// p5BrowserWho is BrowserWho: who this browser is signed in as.
type p5BrowserWho struct {
	in       bool
	username string
}

// pairWithCode is pairWithCode: the whole ceremony, telling each stage as it comes.
func p5PairWithCode(ctx context.Context, deps p5PairDeps, typed string) p5PairStage {
	end := func(st p5PairStage) p5PairStage {
		deps.tell(st)
		return st
	}
	problem := func(message, action string, waitUntil ...float64) p5PairStage {
		st := p5PairStage{kind: "problem", message: message, action: action}
		if len(waitUntil) > 0 {
			st.waitUntil = waitUntil[0]
		}
		return st
	}
	code, ok := p5CanonicalCode(typed)
	if !ok {
		return end(problem(p5PageShape, "retry"))
	}
	now := deps.now
	if now == nil {
		now = func() float64 { return float64(time.Now().UnixMilli()) }
	}
	sleep := deps.sleep
	if sleep == nil {
		sleep = func(ms int) { time.Sleep(time.Duration(ms) * time.Millisecond) }
	}
	deps.tell(p5PairStage{kind: "checking"})
	who := deps.who()
	// Signed in already: this browser is a device of its account, and the relay
	// names it to that account's computers. It claims the computer with the code
	// and never spends it at the registry.
	if !who.in {
		deps.tell(p5PairStage{kind: "joining"})
		if refused, done := p5PairJoin(ctx, deps, code, now); done {
			return end(*refused)
		}
	}
	deps.tell(p5PairStage{kind: "finding"})
	machineID, reason := p5PairArmedMachine(ctx, deps)
	switch machineID {
	case "":
		if reason == "offline" {
			return end(problem(p5PageOffline, "retry"))
		}
		if reason == "ended" {
			return end(problem(p5PageEnded, "sign-out"))
		}
		// Signed in, the code was spent nowhere: it stays in the field for a sign-out and a second try.
		if who.in {
			return end(problem(p5PageNoComputerAs(who.username), "retry"))
		}
		return end(problem(p5PageNoComputer, "new-code"))
	}
	http := deps.machine(machineID)
	if http == nil {
		return end(problem(p5PageNoComputer, "new-code"))
	}
	priv, phone, err := p5PairNewKey()
	if err != nil {
		return end(problem(p5PageOffline, "retry"))
	}
	secret := p5PairRandom(p5PairSecretBytes)
	claimed := http.Post(ctx, p5PairClaim, map[string]any{
		"code": code, "pub": p5PairB64(phone), "commit": p5PairB64(p5PairCommitOf(phone, secret)),
	})
	mac, nonce, machine, readOK := p5PairReadClaimAnswer(claimed.Body)
	if claimed.Status != 200 || !readOK || machine != machineID {
		var said struct {
			Reason string `json:"reason"`
		}
		json.Unmarshal(claimed.Body, &said)
		return end(p5PairClaimRefusal(said.Reason))
	}
	// The words are shown whatever the reveal is answered: a relay that saw the
	// secret must not get to refuse a pairing whose words it did not like.
	http.Post(ctx, p5PairReveal, map[string]any{"secret": p5PairB64(secret)})
	in := p5PairWordsInput{phone: phone, mac: mac, nonce: nonce, secret: secret}
	words, err := p5PairWordsOf(in)
	if err != nil {
		return end(problem(p5PageClaimFail, "new-code"))
	}
	deps.tell(p5PairStage{kind: "words", words: words})

	until := now() + p5PairResultWaitMs
	for now() < until {
		sleep(p5PairResultPollMs)
		result := http.Post(ctx, p5PairResult, map[string]any{})
		// Signed out under it, or removed from the account: never "not the same",
		// which nobody may have pressed.
		if result.Status == 401 {
			return end(problem(p5PageRemoved, "new-code"))
		}
		var body struct {
			State string          `json:"state"`
			Box   json.RawMessage `json:"box"`
		}
		json.Unmarshal(result.Body, &body)
		switch body.State {
		case "waiting", "":
			continue
		case "refused":
			return end(problem(p5PageRefused, "new-code"))
		case "ready":
			h := p5PairOpenHandoff(priv, in, machineID, body.Box)
			addr := ""
			if h != nil {
				addr = p5PairHandoffAddress(h, deps.consoleOrigin)
			}
			if addr == "" {
				return end(problem(p5PageUnreadable, "new-code"))
			}
			return end(p5PairStage{kind: "done", url: addr})
		default:
			return end(problem(p5PageClaimFail, "new-code"))
		}
	}
	return end(problem(p5PageTimedOut, "new-code"))
}

// p5PairJoin is join: the code spent at the registry, this browser signed in as
// a phone. done is true when it ends the ceremony.
func p5PairJoin(ctx context.Context, deps p5PairDeps, code string, now func() float64) (*p5PairStage, bool) {
	problem := func(message, action string, waitUntil ...float64) *p5PairStage {
		st := p5PairStage{kind: "problem", message: message, action: action}
		if len(waitUntil) > 0 {
			st.waitUntil = waitUntil[0]
		}
		return &st
	}
	if deps.freshDevice != nil {
		_ = deps.freshDevice()
	}
	device, err := deps.device()
	if err != nil {
		return problem(p5PageOffline, "retry"), true
	}
	payload := device.Payload()
	// A phone, whatever this browser called itself before: the code is a phone's.
	payload.Kind = "phone"
	message := "cookrew-join/1 " + code + " " + strings.ToLower(payload.ID)
	proof, err := device.Sign([]byte(message))
	if err != nil {
		return problem(p5PageOffline, "retry"), true
	}
	answer := deps.registry(ctx, "POST", "/v2/join", map[string]any{
		"code": code, "device": payload, "proof": p5PairB64(proof),
	}, nil)
	if answer.Status == 201 {
		var body struct {
			Token    string  `json:"token"`
			Exp      float64 `json:"exp"`
			Username string  `json:"username"`
			DeviceID string  `json:"deviceId"`
		}
		if json.Unmarshal(answer.Body, &body) == nil && body.Token != "" && body.Exp != 0 &&
			body.Username != "" && body.DeviceID == payload.ID {
			deps.joined(body.Token, body.Exp, body.Username, payload.ID)
			return nil, false
		}
	}
	var said struct {
		Error string `json:"error"`
	}
	json.Unmarshal(answer.Body, &said)
	switch {
	case answer.Status == 0:
		return problem(p5PageOffline, "retry"), true
	case answer.Status == 429:
		return problem(p5PageRate(p5PairRateWaitMs/1000), "retry", now()+p5PairRateWaitMs), true
	case said.Error == "password_change_required":
		return problem(p5PageLocked, "new-code"), true
	case answer.Status == 400:
		return problem(p5PageUsedUp, "new-code"), true
	}
	return problem(p5PageBadCode, "retry"), true
}

// p5PairArmedMachine is armedMachine: the computer with a code on offer, asked
// one by one. "" with reason "none", "offline" (nobody could be asked) or
// "ended" (the session was refused).
func p5PairArmedMachine(ctx context.Context, deps p5PairDeps) (string, string) {
	machines, reason := deps.machines(ctx)
	if reason != "" {
		if reason == "signed-out" || reason == "refused" {
			return "", "ended"
		}
		return "", "offline"
	}
	for _, row := range machines {
		if !row.Online || row.Sandbox != nil {
			continue
		}
		http := deps.machine(row.ID)
		if http == nil {
			continue
		}
		answer := http.Post(ctx, p5PairArmed, map[string]any{})
		var heard struct {
			Armed   bool   `json:"armed"`
			Machine string `json:"machine"`
		}
		if answer.Status == 200 && json.Unmarshal(answer.Body, &heard) == nil && heard.Armed && heard.Machine == row.ID {
			return row.ID, ""
		}
	}
	return "", "none"
}

// p5PairClaimRefusal is claimRefusal: the computer's refusal of a claim, as what to do next.
func p5PairClaimRefusal(reason string) p5PairStage {
	problem := func(message, action string) p5PairStage {
		return p5PairStage{kind: "problem", message: message, action: action}
	}
	switch reason {
	case "wrong":
		return problem(p5PageWrongHere, "retry")
	case "burned":
		return problem(p5PageBurned, "new-code")
	case "paused":
		return problem(p5PagePaused, "retry")
	}
	return problem(p5PageClaimFail, "new-code")
}

// p5PairGo is the page's Pair press: the code in the address's fragment is read
// first, then the ceremony runs off the UI thread.
func (a *ConsoleApp) p5PairGo() {
	p := &a.p5Pair
	if p.busy {
		return
	}
	p.busy = true
	p.stage = nil
	code := p.code
	deps := a.p5PairDeps()
	deps.tell = func(st p5PairStage) { a.update(func() { a.p5Pair.stage = &st }) }
	go func() {
		last := p5PairWithCode(a.ctx, deps, code)
		a.update(func() {
			a.p5Pair.busy = false
			a.p5Pair.stage = &last
			// The address the QR used to carry: the computer's console page.
			if last.kind == "done" {
				if u, err := url.Parse(last.url); err == nil {
					next := console.ParseRoute(u.Path, u.RawQuery)
					// The connect code rides the address's fragment: kept for that machine, filed
					// when it is entered (handed-code.ts), so its sessions go sealed from here on.
					console.TakeHandedCode(u.Fragment, next, a.C.Pending())
					a.closePair()
					a.update(func() { a.C.Router.Go(next) })
				}
				return
			}
			// A code that cannot work again is cleared, so the next one is typed into an empty field.
			if last.kind == "problem" && last.action == "new-code" {
				a.p5Pair.code = ""
			}
		})
	}()
}

// p5PairSignOut ends this browser's sign-in, then reads who it is again.
func (a *ConsoleApp) p5PairSignOut() {
	a.p5Pair.busy = true
	go func() {
		a.C.Session.SignOut(a.ctx)
		a.update(func() {
			a.C.Session.Boot(a.ctx)
			a.p5Pair.busy = false
			a.p5Pair.stage = nil
		})
	}()
}

// consolePairPage draws ConsolePairView, which is one element wearing both
// classes: .cd-page (20 in at the sides and top, 28 below) and .cd-signin (a
// grid, align-content centre, justify-items start, gap 14, 520 wide). Each row's
// height is Chrome's, margins and all, so the column centres where it does.
func (a *ConsoleApp) consolePairPage(c *ui.Context, k Ink) {
	p5PairDraw(c, a.consoleInk(c.Theme().Dark), &a.p5Pair, a.C.Session.Get(), a.Fragment, func() { a.Fragment = "" }, a.p5PairGo, a.p5PairSignOut)
}

// p5PairDraw is the page as drawn, from what it is told (ConsolePairView): the
// session, the code, and the two acts.
func p5PairDraw(c *ui.Context, k Ink, p *p5PairPage, who console.SessionState, fragment string, take func(), goPair, signOut func()) {
	if !p.busy && p.stage == nil && p.code == "" && fragment != "" {
		if code, ok := p5CanonicalCode(fragment); ok {
			p.code = code
		}
		take()
	}
	// A code is shown in capitals (console.css · .cd-pair-code text-transform): the
	// page keeps what is typed that way, as the field's value.
	if up := strings.ToUpper(p.code); up != p.code {
		p.code = up
	}
	// The page's column: 480 on a desk (.cd-signin, 520 with 20 in at the sides), and the
	// window less those 20s on a phone, which is narrower than the page (12-09, S24: the
	// column began left of the screen and every line was cut).
	pageW, _ := innerSize(c)
	inner := float32(min(480, max(200, pageW-40)))
	asking := p.stage == nil || p.stage.kind == "problem"
	_, shaped := p5CanonicalCode(p.code)
	// The page is the one element wearing .cd-page and .cd-signin: 520 wide with 20
	// in at the sides and 28 under, a grid 14 apart whose rows are Chrome's (a row
	// includes its own margins). Each row is a box of that exact height, so the
	// column centres as Chrome's does; a row that is not drawn keeps its place
	// among its siblings and takes no room.
	// The rows, in order: Chrome lays the grid's first row at a fractional y — 20 into
	// the window less 28 under, the column of rows centred — and every row keeps that
	// fraction, each line rasterized on the pixel it rounds to. So each row is placed
	// at its own rounded top rather than stacked from a snapped one (which puts the
	// rows a pixel off by turns). A row that is not drawn keeps its place among its
	// siblings and takes no room.
	type pairRow struct {
		h, top float32
		draw   func()
	}
	var rows []pairRow
	prow := func(drawn bool, h, top float32, draw func()) {
		if !drawn {
			rows = append(rows, pairRow{})
			return
		}
		rows = append(rows, pairRow{h: h, top: top, draw: draw})
	}
	// .cd-mark: 600 34/1.1 Iowan, 37.4 high.
	prow(true, 37.4, 0, func() {
		ui.Text(c, p5PageHead).Font(k.face()).FontSize(34).FontWeight(600).LetterSpacing(.34).LineHeight(37.4/34).TextColor(k.Ink).NoWrap().Height(37.4).Translate(0, -6)
	})
	// .cd-pair-who: a line 40 high beside Sign out, 14 under the mark.
	whoH := float32(20.3)
	if asking {
		whoH = 40
	}
	prow(who.Status == console.StatusIn, 14+whoH, 14, func() {
		// The renderer puts a space between the sentence and Sign out (3.65 at 14), not a gap.
		spaceW, _ := c.MeasureText(0, ui.Span{Text: "M M", Font: k.face(), Size: 14})
		narrowW, _ := c.MeasureText(0, ui.Span{Text: "MM", Font: k.face(), Size: 14})
		ui.Row(c).Gap(spaceW - narrowW).Height(whoH).AlignItems(ui.Start).Children(func() {
			// The sentence sits centred in the row, as it does beside the button in Chrome.
			ui.Box(c).Height(whoH).Justify(ui.Center).Children(func() {
				ui.Text(c, p5PageAs(who.Username)).Font(k.face()).FontSize(14).FixedLineHeight(20.3).TextColor(k.InkSoft).NoWrap()
			})
			if asking {
				cdQuiet(c, k, p5PageNotYou, p.busy, signOut)
			} else {
				steadyGap(c)
			}
		})
	})
	// .cd-lead: 16/1.45, its 6 under the row, 14 under the row above.
	leadH := p5PairLines(c, k.face(), p5PageLead, 16, inner)*23.2 + 6
	leadBox := p5PairLines(c, k.face(), p5PageLead, 16, inner) * 23.2
	prow(asking, 14+leadH, 14, func() {
		ui.Box(c).Width(inner).Height(leadBox).Children(func() {
			ui.Text(c, p5PageLead).Font(k.face()).FontSize(16).LineHeight(23.2/16).TextColor(k.InkSoft).Wrap().Width(inner).Translate(0, -1)
		})
	})
	// The code's field: 24 mono in a 2px line, 10/12 in; 52.8 high.
	prow(asking, 66.8, 14, func() {
		field := imeTextInputBase(c.Key("p5-pair-code"), &p.code).Label(p5PageCodeLabel).Placeholder("ABCD-EFGH").
			Width(280).Height(52.8).Padding(8, 12).Font(k.mono()).FontSize(24).FontWeight(600).LetterSpacing(k.track(2.88)).TextColor(k.Ink).
			TextAlign(ui.Center).Border(2, k.Ink).Radius(k.R(6)).Disabled(p.busy)
		// Enter is Pair (ConsolePairView's keydown).
		if field.Submitted() && shaped && !p.busy && p.wait == 0 {
			goPair()
		}
	})
	// .cd-line: 14/1.45 in ink-soft, 12 under the row above, 14 under it.
	// The page's one-line rows (the problem, a step, the wait) are 26 over and as many 20.3
	// lines as the sentence takes in the worn face.
	lineRow := func(text string) (row, box float32) {
		n := p5PairLines(c, k.face(), text, 14, inner)
		return 26 + n*20.3, n * 20.3
	}
	problem := ""
	if p.stage != nil {
		problem = p.stage.message
	}
	problemRow, problemBox := lineRow(problem)
	prow(p.stage != nil && p.stage.kind == "problem", problemRow, 26, func() {
		ui.Box(c).Width(inner).Height(problemBox).Children(func() {
			ui.Text(c, p.stage.message).Font(k.face()).FontSize(14).LineHeight(20.3/14).TextColor(k.InkSoft).Wrap().Width(inner).Translate(0, -1)
		})
	})
	// .cd-gate-ways: Pair, 26 over (the grid's 14 and its own 12), 40 high and
	// the block's 14 after it — 80 in all.
	prow(asking, 80, 26, func() {
		label := p5PageGo
		if p.wait > 0 {
			label = p5PageGo + " (" + strconv.Itoa(p.wait) + ")"
		}
		ui.Row(c).Height(40).AlignItems(ui.Center).Children(func() {
			cdPrimary(c, k, label, p.busy || !shaped || p.wait > 0, goPair)
		})
	})
	// A step's line (checking, joining, finding, done).
	stepRow, stepBox := lineRow(p5PairStepLine[p.stageKind()])
	prow(p5PairStepLine[p.stageKind()] != "", stepRow, 26, func() {
		ui.Box(c).Width(inner).Height(stepBox).Children(func() {
			ui.Text(c, p5PairStepLine[p.stageKind()]).Font(k.face()).FontSize(14).LineHeight(20.3/14).TextColor(k.InkSoft).Wrap().Width(inner).Translate(0, -1)
		})
	})
	// The six words, and the wait under them.
	wordsH := p5PairLines(c, k.face(), p5PageWords, 16, inner) * 23.2
	prow(p.stage != nil && p.stage.kind == "words", 14+wordsH+6, 14, func() {
		ui.Text(c, p5PageWords).Font(k.face()).FontSize(16).LineHeight(23.2/16).TextColor(k.InkSoft).Wrap().Width(inner).Translate(0, -1)
	})
	prow(p.stage != nil && p.stage.kind == "words", 14+4+66+4, 18, func() { // .cd-pair-words: 22/1.5, 4 over and under
		p5PairWordsLine(c, k, p.stage.words, inner)
	})
	waitRow, waitBox := lineRow(p5PageWaiting)
	prow(p.stage != nil && p.stage.kind == "words", waitRow, 26, func() {
		ui.Box(c).Width(inner).Height(waitBox).Children(func() {
			ui.Text(c, p5PageWaiting).Font(k.face()).FontSize(14).LineHeight(20.3/14).TextColor(k.InkSoft).Wrap().Width(inner).Translate(0, -1)
		})
	})
	// Now they are placed: the column's own top, each row rounded on its own.
	w, wh := innerSize(c)
	total := float32(0)
	for _, r := range rows {
		total += r.h
	}
	left := max(20, float32(math.Round(float64((w-520)/2)))+20)
	y := float32(20) + (wh-28-20-total)/2
	ui.Column(c).Fill().Background(k.Paper).Children(func() {
		for _, r := range rows {
			if r.draw == nil {
				ui.Box(c).Absolute().Left(left).Top(float32(math.Round(float64(y)))).HitTest(p6NoHit)
				continue
			}
			ui.Column(c).Absolute().Left(left).Top(float32(math.Round(float64(y)))).Width(inner).Height(r.h).
				Padding(r.top, 0, 0, 0).Children(r.draw)
			y += r.h
		}
	})
	// useSecondsLeft: the seconds a rate refusal still holds, drawn every half
	// second while there are any.
	p.wait = 0
	if st := p.stage; st != nil && st.kind == "problem" && st.waitUntil > 0 {
		if left := st.waitUntil - p5PairNow(); left > 0 {
			p.wait = int((left + 999) / 1000)
			c.After(500 * time.Millisecond)
		}
	}
}

// p5PairWordsLine is .cd-pair-words: 600 22/1.5 mono, centred, .3em between words,
// broken into lines as Chrome breaks the spaces of one text. MyGo has no
// word-spacing: each word is its own text, and the line breaks are ours.
func p5PairWordsLine(c *ui.Context, k Ink, words []string, w float32) {
	space, _ := c.MeasureText(0, ui.Span{Text: "M M", Font: k.mono(), Size: 22, Weight: 600})
	narrow, _ := c.MeasureText(0, ui.Span{Text: "MM", Font: k.mono(), Size: 22, Weight: 600})
	gap := space - narrow + 22*.3
	widths := make([]float32, len(words))
	for i, word := range words {
		widths[i], _ = c.MeasureText(0, ui.Span{Text: word, Font: k.mono(), Size: 22, Weight: 600})
	}
	var lines [][]int
	var line []int
	var used float32
	for i := range words {
		add := widths[i]
		if len(line) > 0 {
			add += gap
		}
		if len(line) > 0 && used+add > w {
			lines = append(lines, line)
			line, used = nil, 0
			add = widths[i]
		}
		line = append(line, i)
		used += add
	}
	if len(line) > 0 {
		lines = append(lines, line)
	}
	ui.Column(c).Width(w).Children(func() {
		for _, ln := range lines {
			ln := ln
			ui.Row(c).Width(w).Justify(ui.Center).GapX(gap).Height(33).Children(func() {
				for _, i := range ln {
					ui.Text(c, words[i]).Font(k.mono()).FontSize(22).FontWeight(600).LineHeight(1.5).TextColor(k.Ink).NoWrap()
				}
			})
		}
	})
}

// p5PairNow is the clock the countdown reads (tests hold it still).
var p5PairNow = func() float64 { return float64(time.Now().UnixMilli()) }

// p5PairLines is how many lines a sentence takes across the page's 480 at size, in
// face: the face the sentence is drawn in (k.face()), so Glass's wider mono is not
// counted in the serif's fewer lines and cut short in its box.
func p5PairLines(c *ui.Context, face, text string, size, width float32) float32 {
	return max(1, textLines(c, face, text, size, 0, width))
}

// stageKind is the stage's kind, "" when the page is asking.
func (p *p5PairPage) stageKind() string {
	if p.stage == nil {
		return ""
	}
	return p.stage.kind
}

// pairOrigin is the console's origin a pairing's answer must name: the page's own in a
// browser; in the phone app, which has no page, the one the app was given (ConsoleOrigin).
// Seen 12-09 on the S24: empty, so every answer read "could not be opened here".
func (a *ConsoleApp) pairOrigin() string {
	if a.ConsoleOrigin != "" {
		return a.ConsoleOrigin
	}
	return p7PageOrigin()
}
