package app

import (
	"context"
	"encoding/json"
	"strings"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// THE CODE, AND WHAT COMES AFTER IT, in the New device dialog itself
// (PairCodePane.tsx): the same pane for a computer, a phone and a watch. A
// phone then shows six words here and on the device; a computer just joins;
// a watch is counted in and then compares its words (WatchSealWords).

const p5PairPoll = 1500 * time.Millisecond

type p5PhoneWords struct {
	DeviceID string   `json:"deviceId"`
	Name     *string  `json:"name"`
	Words    []string `json:"words"`
}

// p5Pairing is the pane's state, from the code being shown to its end.
type p5Pairing struct {
	kind      p5PairKind
	code      string
	expiresAt float64
	seen      float64

	after    string // waiting, phone-words, done, problem
	line     string
	row      *p5PhoneWords
	stranger *struct{ id, name string }
	busy     bool
	// known is the account's desktops at the first read (nil until then):
	// a new one is the computer arriving.
	known   map[string]bool
	polling bool

	remove struct {
		password string
		busy     bool
		said     string
		ok       bool
	}
}

func (p *p5Pairing) watching() bool {
	_, left := timeLeft(p.expiresAt, nowMs())
	return p.after == "waiting" && left
}

// p5MintPairCode is mintPairCode: the account's code for this kind of device,
// under the password typed (none for a passwordless account).
func (s *Store) p5MintPairCode(kind p5PairKind, password string, done func(code string, expiresAt, seen float64, problem string)) {
	platform := s.watchPlatform("")
	refused := func(reason, message string) string {
		if message == "" {
			return inviteRefusal(reason, nil, platform)
		}
		return inviteRefusal(reason, &message, platform)
	}
	unknown := func() { done("", 0, 0, inviteRefusal("unknown", nil, platform)) }
	switch kind {
	case "computer":
		if _, ok := s.src.(source.AccountOwner); !ok {
			unknown()
			return
		}
		s.accountCall("joinCode", []any{password}, func(data []byte, err error) {
			r, err := readReply(data, err)
			if err != nil {
				unknown()
				return
			}
			if !r.ok() {
				done("", 0, 0, refused(r.Reason, r.Message))
				return
			}
			var v struct {
				Code      string  `json:"code"`
				ExpiresAt float64 `json:"expiresAt"`
			}
			json.Unmarshal(r.Value, &v)
			done(v.Code, v.ExpiresAt, 0, "")
		})
	case "phone", "watch":
		var call func(context.Context) (json.RawMessage, error)
		if pp, ok := s.src.(source.PhonePair); ok && kind == "phone" {
			call = func(ctx context.Context) (json.RawMessage, error) { return pp.PhonePairInvite(ctx, password) }
		} else if w, ok := s.watchSource(); ok && kind == "watch" {
			call = func(ctx context.Context) (json.RawMessage, error) { return w.WatchInvite(ctx, password) }
		}
		if call == nil {
			unknown()
			return
		}
		later(s, 30*time.Second, call, func(raw json.RawMessage, err error) {
			var a struct {
				OK              bool    `json:"ok"`
				Code            string  `json:"code"`
				ExpiresAt       float64 `json:"expiresAt"`
				Claims          float64 `json:"claims"`
				Reason, Message string
			}
			if err != nil || json.Unmarshal(raw, &a) != nil {
				unknown()
				return
			}
			if !a.OK {
				done("", 0, 0, refused(a.Reason, a.Message))
				return
			}
			done(a.Code, a.ExpiresAt, a.Claims, "")
		})
	}
}

// p5PollPairing asks after the device every 1.5 s while the code stands and
// nothing has come yet: the phone's claim, the watch's count, a new desktop.
func (s *Store) p5PollPairing(d *newDeviceSheet, p *p5Pairing) {
	live := func() bool { return s.teams.device == d && d.pairing == p && p.watching() }
	if !live() {
		p.polling = false
		return
	}
	p.polling = true
	again := func() {
		time.AfterFunc(p5PairPoll, func() { s.update(func() { s.p5PollPairing(d, p) }) })
	}
	switch p.kind {
	case "phone":
		pp, ok := s.src.(source.PhonePair)
		if !ok {
			return
		}
		later(s, 10*time.Second, pp.PhonePairWaiting, func(raw json.RawMessage, err error) {
			var row *p5PhoneWords
			if live() && err == nil && json.Unmarshal(raw, &row) == nil && row != nil {
				p.after, p.row = "phone-words", row
				return
			}
			again()
		})
	case "watch":
		w, ok := s.watchSource()
		if !ok {
			return
		}
		later(s, 10*time.Second, w.WatchState, func(raw json.RawMessage, err error) {
			var st watchStateView
			if live() && err == nil && json.Unmarshal(raw, &st) == nil && watchClaimed(st, p.seen, p.expiresAt, nowMs()) {
				p.after, p.line = "done", p5PairWatchOK
				return
			}
			again()
		})
	default:
		s.accountCall("profile", nil, func(data []byte, err error) {
			r, err := readReply(data, err)
			var profile struct{ Devices []accountDevice }
			if live() && err == nil && r.ok() && json.Unmarshal(r.Value, &profile) == nil {
				var desktops []accountDevice
				for _, dv := range profile.Devices {
					if dv.Kind == "desktop" {
						desktops = append(desktops, dv)
					}
				}
				if p.known == nil {
					p.known = map[string]bool{}
					for _, dv := range desktops {
						p.known[dv.ID] = true
					}
				} else {
					for _, dv := range desktops {
						if !p.known[dv.ID] {
							p.after, p.line = "done", p5PairJoined(dv.Name)
							return
						}
					}
				}
			}
			again()
		})
	}
}

// p5AnswerPhone keeps the phone (same words) or drops it.
func (s *Store) p5AnswerPhone(p *p5Pairing, row p5PhoneWords, same bool) {
	pp, ok := s.src.(source.PhonePair)
	if !ok || p.busy {
		return
	}
	p.busy = true
	later(s, 30*time.Second, func(ctx context.Context) (json.RawMessage, error) { return pp.PhonePairAnswer(ctx, row.DeviceID, same) },
		func(raw json.RawMessage, err error) {
			p.busy = false
			var said struct {
				OK     bool   `json:"ok"`
				Joined string `json:"joined"`
			}
			if err != nil || json.Unmarshal(raw, &said) != nil {
				p.after, p.line = "problem", p5PairKeepFailed
				return
			}
			switch {
			case !same && said.Joined != "":
				p.after, p.line = "problem", p5PairDroppedJoined(said.Joined)
				p.stranger = &struct{ id, name string }{row.DeviceID, said.Joined}
			case !same:
				p.after, p.line = "problem", p5PairDropped
			case said.OK:
				p.after, p.line = "done", p5PairPhoneOK
			default:
				p.after, p.line = "problem", p5PairKeepFailed
			}
		})
}

// p5RemoveStranger is RemoveStranger: the device that took the code, removed under the password.
func (s *Store) p5RemoveStranger(p *p5Pairing) {
	pp, ok := s.src.(source.PhonePair)
	r := &p.remove
	if !ok || r.busy || r.password == "" || p.stranger == nil {
		return
	}
	r.busy = true
	id, name, password := p.stranger.id, p.stranger.name, r.password
	later(s, 30*time.Second, func(ctx context.Context) (json.RawMessage, error) { return pp.PhonePairRemove(ctx, id, password) },
		func(raw json.RawMessage, err error) {
			r.busy, r.password = false, ""
			var a struct {
				OK      bool    `json:"ok"`
				Message *string `json:"message"`
			}
			switch {
			case err != nil || json.Unmarshal(raw, &a) != nil:
				r.said, r.ok = p5PairRemoveFail, false
			case a.OK:
				r.said, r.ok = p5PairRemoved(name), true
			case a.Message != nil:
				r.said, r.ok = *a.Message, false
			default:
				r.said, r.ok = p5PairRemoveFail, false
			}
		})
}

// p5ClearPhonePair drops a phone's claim nobody answered: closing the pane (PairCodePane's unmount).
func (s *Store) p5ClearPhonePair() {
	if pp, ok := s.src.(source.PhonePair); ok {
		go pp.PhonePairClear(context.WithoutCancel(s.ctx))
	}
}

// p5PairPaneView is PairCodeView, and under it the stranger's removal or the
// watch's words, in the dialog's room (inner across).
func (s *Store) p5PairPaneView(c *ui.Context, k Ink, d *newDeviceSheet, p *p5Pairing, inner float32, closeIt func()) {
	if !p.polling && p.watching() {
		s.p5PollPairing(d, p)
	}
	left, standing := timeLeft(p.expiresAt, nowMs())
	if p.after == "waiting" && standing {
		c.After(time.Second) // useLeft: the countdown, drawn every second
	}
	finished := p.after == "done" || p.after == "problem"
	again := func() {
		d.pairing = nil
		s.p5ClearPhonePair()
	}
	newSheetHead(c, k, strings.ToUpper(p5PairHead[p.kind]))
	switch {
	case p.after == "waiting" && standing:
		newSheetSay(c, k, Sans, p5PairWhere[p.kind], k.Ink, inner)
		// .cr-pair-code: 600 30/36 mono at .14em, centred, 4 more under the line.
		ui.Box(c).Width(inner).Height(36).Margin(4, 0, 0, 0).AlignItems(ui.Center).Justify(ui.Center).Label("Pair code").Children(func() {
			// MyGo's 30px mono sits a pixel lower in the line than Chrome's.
			ui.Text(c, p5DashedCode(p.code)).Font(k.mono()).FontSize(30).FontWeight(600).LetterSpacing(k.track(4.2)).TextColor(k.Ink).NoWrap().Translate(0, -1)
		})
		p5PairLeftLine(c, k, p5PairLeft(left)+" · "+p5PairWaiting[p.kind], inner)
	case p.after == "waiting":
		newSheetSay(c, k, Sans, p5PairExpired, k.Wait, inner)
	case p.after == "phone-words":
		// .cr-pair-words: a grid 8 apart, in the sheet's 10.
		ui.Column(c).Width(inner).Gap(8).Label("Compare the phone's words").Children(func() {
			say := p5PairWords
			if p.row.Name != nil && *p.row.Name != "" {
				say += " " + p5PairWordsFrom(*p.row.Name)
			}
			newSheetSay(c, k, Sans, say, k.Ink, inner)
			// .cr-pair-word-list: 600 18/27 mono, centred, on cream in a hair-2 line, 10/12 in.
			// MyGo has no word-spacing: each word its own text, a space and .3em between them.
			// (A lone space measures 0 in MyGo: it is the width of "M M" less "MM".)
			wide, _ := c.MeasureText(0, ui.Span{Text: "M M", Font: k.mono(), Size: 18, Weight: 600})
			narrow, _ := c.MeasureText(0, ui.Span{Text: "MM", Font: k.mono(), Size: 18, Weight: 600})
			space := wide - narrow
			// The 1.5 line is 1 a side in Chrome at ×1, and takes its room: 11/13 in.
			ui.Box(c).Width(inner).Padding(11, 13).Background(k.Paper).InsetShadow(0, 0, 0, 1, k.Hair2).Children(func() {
				ui.Row(c).Width(inner - 26).Wrap().Justify(ui.Center).GapX(space + 18*.3).Label(strings.Join(p.row.Words, " ")).Children(func() {
					for _, word := range p.row.Words {
						ui.Text(c, word).Font(k.mono()).FontSize(18).FontWeight(600).LineHeight(1.5).TextColor(k.Ink).NoWrap().Translate(0, -1)
					}
				})
			})
			p5PairLeftLine(c, k, p5PairWordsNote, inner)
		})
	case p.after == "done":
		newSheetSay(c, k, Sans, p.line, k.Ink, inner)
	default:
		newSheetSay(c, k, Sans, p.line, k.Wait, inner)
	}
	ui.Row(c).Width(inner).Gap(8).Children(func() {
		if p.after == "phone-words" {
			row := *p.row
			p7SheetFootButton(c, k, p5PairNotSame, false, p.busy, func() { s.p5AnswerPhone(p, row, false) })
			p7SheetFootButton(c, k, p5PairSame, true, p.busy, func() { s.p5AnswerPhone(p, row, true) }).Grow(1)
			return
		}
		label := "CANCEL"
		if finished {
			label = p5PairDone
		}
		p7SheetFootButton(c, k, label, false, false, closeIt)
		if !standing || p.after == "problem" {
			p7SheetFootButton(c, k, p5PairAgain, true, false, again).Grow(1)
		} else {
			steadyGap(c)
		}
	})
	if p.after == "problem" && p.stranger != nil {
		s.p5RemoveStrangerView(c, k, p, inner)
	} else if p.kind == "watch" && p.after == "done" {
		s.watchSealWords(c, k, inner)
	} else {
		steadyGap(c)
	}
}

// p5PairLeftLine is .cr-pair-left: 11.5 Inter in muted, centred.
func p5PairLeftLine(c *ui.Context, k Ink, text string, inner float32) {
	ui.Text(c, text).Font(Sans).FontSize(11.5).LineHeight(14.0 / 11.5).TextColor(k.Muted).TextAlign(ui.Center).Wrap().Width(inner)
}

// p5RemoveStrangerView is RemoveStranger's own .cr-new-sheet under the pane:
// the password, what the removal said, REMOVE IT.
func (s *Store) p5RemoveStrangerView(c *ui.Context, k Ink, p *p5Pairing, inner float32) {
	r := &p.remove
	if r.ok {
		newSheetSay(c, k, Sans, r.said, k.Ink, inner)
		return
	}
	// The second sheet starts its 4 right under the first's 2: 6 apart, not the parts' 10.
	ui.Column(c).Width(inner).Gap(10).Margin(-4, 0, 0, 0).Children(func() {
		if sheetInput(c, k, "pair-remove", p5PairPassword, p5PairPassword, &r.password).Password().Height(30).Border(1, k.Hair2).Width(inner).Submitted() {
			s.p5RemoveStranger(p)
		}
		if r.said != "" {
			newSheetSay(c, k, Sans, r.said, k.Wait, inner)
		} else {
			steadyGap(c)
		}
		ui.Row(c).Width(inner).Gap(8).Children(func() {
			label := p5PairRemove
			if r.busy {
				label = p5PairRemoving
			}
			p7SheetFootButton(c, k, label, true, r.busy || r.password == "", func() { s.p5RemoveStranger(p) })
		})
	})
}
