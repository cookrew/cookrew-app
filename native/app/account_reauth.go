package app

import (
	"context"
	"time"

	"github.com/egoist/mygo/ui"
)

// ReauthOverlay.tsx and ReauthAccountEntry.tsx: the Not paired card, the one
// screen a refused companion gets instead of a UI that silently does nothing.
// Not dismissible into a working-looking app; dismissible into read-only.
//
// The card's model and its state machine are here; what it calls (the
// machine's pair offer, the account's grant, the token check) is a
// reauthDoor, so the card does not care which client is underneath.

type pairOffer struct {
	Offered   bool    `json:"offered"`
	DesktopID *string `json:"desktopId"`
	Platform  string  `json:"platform"`
}

type grantOptions struct {
	Password, Passkey bool // methods
	NeedsPassword     bool
	PasskeyOffered    bool // options.passkey !== null && deps.passkey !== null
}

// enterResult and proveResult are account-pair-client.ts · EnterResult / ProveResult.
type enterResult struct {
	Kind, Token, Message    string
	TriesLeft, RetryAfterMs *int64
}

type proveResult = enterResult

type reauthDoor interface {
	OnConsole() bool
	Offer(ctx context.Context) *pairOffer
	HasDevice(ctx context.Context) bool
	// Keep is keepVerifiedToken: verify, then store; false when the machine refuses it.
	Keep(ctx context.Context, token, code string) (bool, error)
	Enter(ctx context.Context, desktopID string) enterResult
	Options(ctx context.Context) *grantOptions
	// Prove with the typed password, or a passkey when typed is nil.
	Prove(ctx context.Context, typed *string, options grantOptions) proveResult
}

type reauthGate struct {
	door      reauthDoor
	blocked   string // "", "none" (unpaired) or "read-only"
	dismissed bool
	pasted    string
	problem   string
	busy      bool
	kind      string // asking, enter, sign-in, elsewhere, token-only
	offer     *pairOffer
	platform  string
	readFor   string
	entry     *reauthEntry
	tokenOpen bool // the <details> fold under the account's way in
}

type reauthEntry struct {
	phase    string // entering, proving, said
	sentence string
	options  grantOptions
	password string
	busy     bool
	line     string
}

// reportAuth is authStore().report / resolve: scope "" clears the card.
func (s *Store) reportAuth(scope string) {
	g := &s.account.reauth
	if g.blocked != scope {
		g.blocked, g.dismissed, g.readFor, g.entry = scope, false, "", nil
	}
}

func (s *Store) reauthRun(fn func(ctx context.Context) func()) {
	go func() {
		ctx, cancel := context.WithTimeout(s.ctx, 2*time.Minute)
		defer cancel()
		apply := fn(ctx)
		s.update(func() {
			if s.ctx.Err() == nil {
				apply()
			}
		})
	}()
}

func (s *Store) readReauthAccount() {
	g := &s.account.reauth
	unpaired := g.blocked != "" && g.blocked != "read-only" && !g.door.OnConsole()
	if !unpaired || g.readFor == g.blocked {
		return
	}
	g.readFor, g.kind, g.entry = g.blocked, "asking", nil
	door := g.door
	s.reauthRun(func(ctx context.Context) func() {
		offer := door.Offer(ctx)
		kind := "token-only"
		if offer != nil && offer.DesktopID != nil && offer.Offered {
			kind = "elsewhere"
			if door.OnConsole() {
				kind = "sign-in"
				if door.HasDevice(ctx) {
					kind = "enter"
				}
			}
		}
		return func() {
			g.kind, g.offer = kind, offer
			if offer != nil {
				g.platform = offer.Platform
			}
			if kind == "enter" {
				g.entry = &reauthEntry{phase: "entering"}
				s.reauthEnter(g.entry)
			}
		}
	})
}

func (s *Store) reauthOverlay(c *ui.Context, k Ink, w, h float32) {
	g := &s.account.reauth
	if g.door == nil || g.blocked == "" || g.dismissed {
		return
	}
	onConsole := g.door.OnConsole()
	if onConsole && g.blocked != "read-only" {
		return
	}
	s.readReauthAccount()
	readOnly := g.blocked == "read-only"
	leads := !readOnly && g.kind != "asking" && g.kind != "token-only" && g.kind != ""
	title := sc("REAUTH_COPY.title")
	if readOnly {
		title = sc("REAUTH_COPY.readOnlyTitle")
	}
	ui.Box(c).Absolute().Left(0).Top(0).Size(w, h).ZIndex(128).Background(ui.RGB(45, 42, 32).Alpha(.5)).AlignItems(ui.Center).Justify(ui.Center).OnClick(func() {}).Children(func() {
		cw := min(float32(400), w-24)
		inner := cw - 36
		ui.Column(c).Width(cw).Padding(18).Gap(10).Background(k.Card).Border(2, k.Rule).Shadow(6, 6, 0, 0, k.Gold).Label(title).Children(func() {
			ui.Text(c, title).Font(Serif).FontSize(20).TextColor(k.Ink)
			if !leads {
				accountText(c, k, reauthMessage(g.blocked, g.platform), inner)
				s.reauthTokenForm(c, k, inner, readOnly)
				return
			}
			if g.kind == "enter" && g.entry != nil {
				s.reauthEntryView(c, k, inner, g.entry)
			} else {
				sentence := sc("REAUTH_COPY.enterSignIn")
				if g.kind == "elsewhere" {
					sentence = sc("REAUTH_COPY.enterElsewhere")
				}
				accountText(c, k, machineSentence(sentence, g.platform), inner)
			}
			// <details>: the token, folded under the account's way in.
			ui.Text(c, map[bool]string{false: "▸ ", true: "▾ "}[g.tokenOpen]+sc("REAUTH_COPY.enterToken")).Font(Sans).FontSize(12).TextColor(k.InkSoft).
				Label(sc("REAUTH_COPY.enterToken")).OnClick(func() { g.tokenOpen = !g.tokenOpen })
			if !g.tokenOpen {
				return
			}
			accountText(c, k, reauthMessage(g.blocked, g.platform), inner)
			s.reauthTokenForm(c, k, inner, readOnly)
		})
	})
}

func (s *Store) reauthTokenForm(c *ui.Context, k Ink, w float32, readOnly bool) {
	g := &s.account.reauth
	submit := func() {
		token := tokenFromInput(g.pasted)
		if token == "" {
			g.problem = machineSentence(sc("REAUTH_COPY.shape"), g.platform)
			return
		}
		g.busy, g.problem = true, ""
		door, code := g.door, connectCodeFromInput(g.pasted)
		s.reauthRun(func(ctx context.Context) func() {
			kept, err := door.Keep(ctx, token, code)
			return func() {
				g.busy = false
				switch {
				case err != nil:
					g.problem = lit("ReauthOverlay.tsx", "Could not reach Cookrew: ") + err.Error()
				case !kept:
					g.problem = machineSentence(sc("REAUTH_COPY.refused"), g.platform)
				default:
					g.pasted = ""
				}
			}
		})
	}
	accountLabel(c, k, sc("REAUTH_COPY.label"))
	in := accountField(c, k, "reauth", sc("REAUTH_COPY.label"), sc("REAUTH_COPY.placeholder"), &g.pasted, true, false).Width(w)
	if in.Submitted() {
		submit()
	}
	accountAlert(c, k, g.problem, w)
	ui.Row(c).Width(w).Gap(8).Justify(ui.End).Children(func() {
		if readOnly {
			acctBtn(c, k, sc("REAUTH_COPY.continueReadOnly"), "ghost", false, func() { g.dismissed = true })
		}
		verb := sc("REAUTH_COPY.pair")
		if g.busy {
			verb = sc("REAUTH_COPY.checking")
		}
		acctBtn(c, k, verb, "primary", g.busy, submit)
	})
}

// reauthEnter is ReauthAccountEntry · enter: the held pass, else how this account proves itself.
func (s *Store) reauthEnter(e *reauthEntry) {
	g := &s.account.reauth
	if g.offer == nil || g.offer.DesktopID == nil {
		return
	}
	door, id, platform, blocked := g.door, *g.offer.DesktopID, g.platform, g.blocked
	s.reauthRun(func(ctx context.Context) func() {
		result := door.Enter(ctx, id)
		var kept bool
		var options *grantOptions
		if result.Kind == "entered" {
			kept, _ = door.Keep(ctx, result.Token, "")
		} else if result.Kind != "no-device" {
			options = door.Options(ctx)
		}
		return func() {
			if g.entry != e || g.blocked != blocked {
				return // another machine was entered meanwhile: offered to nobody
			}
			say := func(key string) { e.phase, e.sentence = "said", machineSentence(sc(key), platform) }
			switch {
			case result.Kind == "entered":
				if !kept {
					say("REAUTH_COPY.enterKept")
				}
				return
			case result.Kind == "no-device":
				say("REAUTH_COPY.enterSignIn")
				return
			case result.Kind == "refused" || result.Kind == "failed":
				e.line = refusalLine(result.Message, result.TriesLeft, result.RetryAfterMs)
			}
			switch {
			case options == nil:
				say("REAUTH_COPY.enterUnreachable")
			case options.NeedsPassword:
				say("REAUTH_COPY.enterSetPassword")
			default:
				e.phase, e.options = "proving", *options
			}
		}
	})
}

func (s *Store) reauthProve(e *reauthEntry, typed *string) {
	g := &s.account.reauth
	door, options, platform := g.door, e.options, g.platform
	e.busy, e.line = true, ""
	s.reauthRun(func(ctx context.Context) func() {
		result := door.Prove(ctx, typed, options)
		var fresh *grantOptions
		if result.Kind != "granted" && result.Kind != "needs-password" && (typed == nil || result.Kind == "refused") {
			fresh = door.Options(ctx)
		}
		return func() {
			e.busy, e.password = false, ""
			if g.entry != e {
				return
			}
			switch result.Kind {
			case "granted":
				e.phase = "entering"
				s.reauthEnter(e)
				return
			case "needs-password":
				e.phase, e.sentence = "said", machineSentence(sc("REAUTH_COPY.enterSetPassword"), platform)
				return
			case "refused", "failed":
				e.line = refusalLine(result.Message, result.TriesLeft, result.RetryAfterMs)
			}
			// A refusal spends the challenge cookrew.dev issued: a fresh one.
			if fresh != nil {
				e.phase, e.options = "proving", *fresh
			}
		}
	})
}

func (s *Store) reauthEntryView(c *ui.Context, k Ink, w float32, e *reauthEntry) {
	g := &s.account.reauth
	switch e.phase {
	case "entering":
		accountText(c, k, sc("REAUTH_COPY.enterEntering"), w)
		return
	case "said":
		accountText(c, k, e.sentence, w)
		return
	}
	accountText(c, k, machineSentence(sc("REAUTH_COPY.enterLede"), g.platform), w)
	if e.options.Passkey && e.options.PasskeyOffered {
		acctBtn(c, k, sc("REAUTH_COPY.enterPasskey"), "primary", e.busy, func() { s.reauthProve(e, nil) })
	}
	if e.options.Password {
		submit := func() {
			if !e.busy && e.password != "" {
				typed := e.password
				s.reauthProve(e, &typed)
			}
		}
		accountLabel(c, k, sc("REAUTH_COPY.enterPassword"))
		ui.Row(c).Width(w).Gap(8).AlignItems(ui.Center).Children(func() {
			in := accountField(c, k, "reauth-password", sc("REAUTH_COPY.enterPassword"), "", &e.password, true, false).Grow(1)
			if in.Submitted() {
				submit()
			}
			verb := sc("REAUTH_COPY.enterGo")
			if e.busy {
				verb = sc("REAUTH_COPY.checking")
			}
			acctBtn(c, k, verb, "primary", e.busy || e.password == "", submit)
		})
	}
	if e.line != "" {
		accountHint(c, k, e.line, "bad", w)
	}
}
