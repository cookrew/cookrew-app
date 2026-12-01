package app

import (
	"context"
	"regexp"
	"strings"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// After the first task (first-run/FirstRunHints.tsx): when the first agent's
// turn ends well and stays ended 2.5 s, a card says so and offers the phone
// (the QR, account/PairPhoneSheet.tsx); the next good turn says more than one
// agent can run. Each moves the first run on: phone → second → closed.

const hintSettle = 2500 * time.Millisecond

// turnFailed is shared/turn-failure.ts · turnFailure: a refusal ends a turn the way a reply does.
var turnFailedRe = regexp.MustCompile(`^[\s■•⏺●✗×!*⎿-]*(?:API Error(?::|\s*\(\d{3})|stream error:|unexpected status \d{3}\b|Error:\s+[45]\d\d\b)`)

func turnFailed(a Activity) bool {
	text := ""
	if a.Reply != nil {
		text = *a.Reply
	} else {
		for i := len(a.Lines) - 1; i >= 0; i-- {
			if strings.TrimSpace(a.Lines[i]) != "" {
				text = a.Lines[i]
				break
			}
		}
	}
	for _, line := range strings.Split(text, "\n") {
		if strings.TrimSpace(line) != "" {
			return turnFailedRe.MatchString(strings.TrimSpace(line))
		}
	}
	return false
}

func working(phase string) bool { return phase == "thinking" || phase == "waiting" }

// stillFinished is first-run-rules.ts · stillFinished.
func stillFinished(a *Activity) bool { return a != nil && !working(a.Phase) && !turnFailed(*a) }

type seenTurn struct {
	phase string
	turns int
}

type firstHints struct {
	memory   map[string]seenTurn
	settling bool
	shown    string // "" phone second
	pairing  bool
	handout  *source.PairingHandout
	asked    bool
}

// hintKind is which card the first run is waiting to show, "" when none.
func (s *Store) hintKind() string {
	f := s.first
	if f == nil || s.hints != nil && s.hints.shown != "" {
		return ""
	}
	if f.task != nil && f.task.State == "sent" || f.stage == "phone" {
		return "phone"
	}
	if f.stage == "second" {
		return "second"
	}
	return ""
}

// noteTurn reads one activity for the hints (FirstRunHints.tsx · read).
func (s *Store) noteTurn(a Activity) {
	kind := s.hintKind()
	if kind == "" || !a.Agent {
		return
	}
	if s.hints == nil {
		s.hints = &firstHints{}
	}
	h := s.hints
	if h.memory == nil {
		h.memory = map[string]seenTurn{}
	}
	sent := s.first.task
	if sent != nil && sent.State == "sent" {
		if a.TerminalID == sent.ID && a.TurnCount > 0 && stillFinished(&a) {
			s.settleHint(kind, a.TerminalID, sent.ID)
		}
		return
	}
	before, known := h.memory[a.TerminalID]
	h.memory[a.TerminalID] = seenTurn{a.Phase, a.TurnCount}
	reached := known && !working(a.Phase) && (working(before.phase) && a.Phase == "replied" || a.TurnCount > before.turns)
	if reached && !turnFailed(a) {
		s.settleHint(kind, a.TerminalID, "")
	}
}

func (s *Store) settleHint(kind, id, sentID string) {
	h := s.hints
	if h.settling {
		return
	}
	h.settling = true
	time.AfterFunc(hintSettle, func() {
		s.update(func() {
			h.settling = false
			a, ok := s.Activity[id]
			if !ok || s.hintKind() != kind {
				return
			}
			done := stillFinished(&a)
			if sentID != "" {
				done = done && a.TurnCount > 0
			}
			if !done {
				return
			}
			h.shown = kind
			if kind == "phone" {
				s.advanceFirst("second")
			} else {
				s.advanceFirst("closed")
			}
		})
	})
}

// openPairing shows the QR (account:pairingUrl).
func (s *Store) openPairing() {
	if s.hints == nil {
		s.hints = &firstHints{}
	}
	h := s.hints
	h.pairing, h.asked, h.handout = true, false, nil
	p, ok := s.src.(source.Pairing)
	if !ok {
		h.asked = true
		return
	}
	go func() {
		ctx, cancel := context.WithTimeout(s.ctx, 10*time.Second)
		defer cancel()
		out, err := p.PairingURL(ctx)
		s.update(func() {
			h.asked = true
			if err == nil {
				h.handout = out
			}
		})
	}()
}

// hintCard is FirstRunHints.tsx · HintCard, .fr-hint: a card 16 from the right
// and 88 above the foot, 340 wide at most, in the card's paper with a hair-2
// line and the soft shadow, everything in the app's mono at 12.5/1.45 (zoom.css
// gives .fr-hint the ink tokens: App mounts it beside .zv-root, not in it). The
// title is the bold run, the lede muted 6 under it, then the buttons 10 under.
func (s *Store) hintCard(c *ui.Context, k Ink, w, h float32) {
	hs := s.hints
	phone := hs.shown == "phone"
	title, lede, goLabel := "You can run more than one agent",
		"Press ✕ beside the name in the prompt box, or ＋ when it is folded, and give a new agent its own task. They work side by side.", "Got it"
	if phone {
		title, lede, goLabel = "Your agent finished its first task", "Follow your agents from your phone, and answer them when they ask.", "Show the QR code"
	}
	cw := min(float32(340), w-32)
	inner := cw - 32
	// Mono sits a pixel lower in its line in MyGo than in Chrome: each line is drawn one up.
	para := func(text string, weight int, color ui.Color) ui.Element {
		return ui.Text(c, text).Font(Mono).FontSize(12.5).FontWeight(weight).LineHeight(1.45).TextColor(color).Wrap().Width(inner).Translate(0, -1)
	}
	ui.Column(c).Absolute().Right(16).Bottom(88).Width(cw).Padding(14, 16).Radius(14).Background(k.Card).
		InsetShadow(0, 0, 0, 1, k.Hair2).Shadow(0, 12, 32, 0, k.Shadow).ZIndex(60).Label(title).Children(func() {
		para(title, 700, k.Ink)
		para(lede, 400, k.Muted).Margin(6, 0, 10, 0)
		ui.Row(c).Gap(6).Children(func() {
			hintButton(c, k, goLabel, true, func() {
				hs.shown = ""
				if phone {
					// HeaderMore/FirstRunHints on dev: the New device dialog on the phone, where there is one.
					s.p5PairDoor("phone", s.openPairing)
				}
			})
			if phone {
				hintButton(c, k, "Not now", false, func() { hs.shown = "" })
			} else {
				steadyGap(c)
			}
		})
	})
}

// hintButton is .fr-hint's .fr-go (paper on an ink pill, 600, 18 aside) and
// .fr-quiet (muted, 10 aside): 36 tall, in the card's own type.
func hintButton(c *ui.Context, k Ink, label string, primary bool, do func()) {
	bg, fg, pad, weight := ui.Transparent, k.Muted, float32(10), 400
	if primary {
		bg, fg, pad, weight = k.Ink, k.Paper, 18, 600
	}
	ui.Box(c).Height(36).Padding(0, pad).Radius(999).Background(bg).AlignItems(ui.Center).Justify(ui.Center).Label(label).OnClick(do).Children(func() {
		ui.Text(c, label).Font(Mono).FontSize(12.5).FontWeight(weight).LineHeight(1.45).TextColor(fg).NoWrap().Translate(0, -1)
	})
}

// pairingWords is shared/pairing-qr.ts · pairingPopoutView, on a Mac.
func pairingWords(h *source.PairingHandout) (sentence, note, name, id string) {
	if h == nil {
		return "No address to show yet — the phone server is still starting.",
			"This QR carries the pairing token. `cookrew mobile --rotate` replaces it and unpairs every phone.", "This Mac", ""
	}
	if len(h.DeviceID) > 0 {
		id = h.DeviceID[:min(8, len(h.DeviceID))] + "…"
	}
	if h.Via == "console" {
		return "Scan on the phone and sign in to your account. Works from any network, and lets that browser unlock this Mac when it locks.",
			"This QR lets nobody in by itself: whoever scans it signs in and proves it is them. It carries this Mac’s unlock code, so show it to your own phone only.",
			h.DesktopName, id
	}
	return "Claim a username to pair from anywhere; this QR pairs on this Wi-Fi only.",
		"This QR carries the pairing token. `cookrew mobile --rotate` replaces it and unpairs every phone.", h.DesktopName, id
}

// pairSheet is PairPhoneSheet.tsx, in the app's sheet (team-fork.css · .cr-sheet.gs-sheet).
func (s *Store) pairSheet(c *ui.Context, k Ink, w, h float32) {
	hs := s.hints
	closeIt := func() { hs.pairing = false }
	if c.Shortcut(0, ui.KeyEscape) {
		closeIt()
		return
	}
	sw := min(float32(420), w-40)
	ui.Box(c).Absolute().Left(0).Top(0).Size(w, h).ZIndex(106).Background(ui.RGB(0, 0, 0).Alpha(.55)).OnClick(closeIt).Children(func() {
		ui.Column(c).Width(sw).Padding(22, 24).Gap(10).Background(k.Card).Border(2, k.Rule).Shadow(4, 4, 0, 0, k.Rule).
			Attach(ui.AnchorCenter, ui.AnchorCenter).OnClick(func() {}).Label("Pair a phone").Children(func() {
			ui.Row(c).Width(sw - 48).AlignItems(ui.Center).Children(func() {
				ui.Text(c, "PAIR A PHONE").Font(Mono).FontSize(11).LetterSpacing(1).FontWeight(700).TextColor(k.Ink).Grow(1)
				ui.Text(c, "✕").Font(Sans).FontSize(16).TextColor(k.InkSoft).Padding(4, 8).Label("Close").OnClick(closeIt)
			})
			if !hs.asked {
				ui.Text(c, "Reading this Mac’s pairing URL…").Font(Sans).FontSize(12).TextColor(k.InkSoft)
				return
			}
			sentence, note, name, id := pairingWords(hs.handout)
			ui.Text(c, sentence).Font(Sans).FontSize(12).LineHeight(1.45).TextColor(k.InkSoft).Wrap().Width(sw - 48)
			if hs.handout != nil {
				if m := qrMatrix(hs.handout.URL); m != nil {
					if svg, err := ui.ParseSVG([]byte(qrSVG(m))); err == nil {
						side := min(sw-48, float32(240))
						ui.Image(c, svg).Size(side, side).AlignSelf(ui.Center).Label("Pairing URL")
					}
				} else {
					ui.Text(c, "That code is too long to draw.").Font(Sans).FontSize(12).TextColor(k.Wait)
				}
			}
			if id != "" {
				name += " · id " + id
			}
			ui.Text(c, name).Font(Mono).FontSize(11).TextColor(k.Ink).AlignSelf(ui.Center)
			ui.Text(c, note).Font(Sans).FontSize(11.5).LineHeight(1.4).TextColor(k.Muted).Wrap().Width(sw - 48)
		})
	})
}
