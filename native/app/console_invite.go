package app

import (
	"context"
	"encoding/json"
	"math"

	"github.com/cookrew/cookrew-app/native/core/console"
	"github.com/egoist/mygo/ui"
)

// console.cookrew.dev/invite#<token> (console/ConsoleInvite.tsx · console-invite.ts):
// the join page a room's invite link opens. No token here is "unknown"; signed
// out, SIGN IN (or create an account) and come back to /invite; signed in, the
// room in a .cd-gate card — JOIN, or OPEN when this account is already a member.
// The token is a path segment of the call and nothing else, let go once the link
// has said what it is.

const (
	p5InviteGeneric = "That did not work. Try again in a moment."
	p5InviteOffline = "Cookrew could not be reached. Check your connection and try again."
	p5InviteLimited = "Too many tries for now. Try again in an hour."
	p5InviteFull    = "That room is full."
	p5InviteTooMany = "Your account has reached its room limit. Leave another room before joining this one."
	p5InviteSandbox = "A sandbox cannot join a room."
)

// p5InviteWords is INVITE_WORDS.
const (
	p5InvitedNoName = "Someone invited you to a room."
	p5SignInWhy     = "Sign in to see which room it is, and join it."
	p5InviteAlready = "You are in this room already."
	p5InviteExpired = "This invite has expired. Ask the owner for a new one."
	p5InviteEndedW  = "This sandbox has ended."
	p5InviteUnknown = "That invite link does not open anything any more. Ask the room’s owner for a new one."
)

func p5Invited(owner string) string { return "@" + owner + " invited you to a room." }

// p5InviteState is InviteState.
type p5InviteState struct {
	kind    string // loading, signed-out, preview, already, joined, failed, expired, ended, unknown
	line    string
	room    p4RoomView
	expires float64
	joining bool
}

// p5InvitePage is the page's state on the ConsoleApp.
type p5InvitePage struct {
	state   p5InviteState
	who     console.SessionState
	turn    uint64
	active  bool
	signing bool
	signErr string
}

// p5InviteAnswer is lookupInvite/acceptInvite's answer as the page reads it.
func p5InviteAnswer(answer console.Answer, joining bool) p5InviteState {
	var body map[string]any
	_ = json.Unmarshal(answer.Body, &body)
	if answer.Status == 200 {
		if joining {
			if room, ok := p4RoomViewOf(body); ok && isUUIDish(room.DeviceID) {
				return p5InviteState{kind: "joined", room: room}
			}
			return p5InviteState{kind: "failed", line: p5InviteGeneric}
		}
		if room, ok := body["room"].(map[string]any); ok {
			id, idOK := p4JSString(room["id"], 64)
			account, accountOK := p4JSString(room["account"], 64)
			workspace, workspaceOK := p4JSString(room["workspace"], 80)
			owner, ownerOK := p4JSString(room["owner"], 64)
			expires, timeOK := p4JSCount(body["expiresAt"])
			member, memberOK := body["alreadyMember"].(bool)
			_, memberGiven := body["alreadyMember"]
			if idOK && accountOK && workspaceOK && ownerOK && timeOK && (!memberGiven || memberOK) {
				kind := "preview"
				if member {
					kind = "already"
				}
				return p5InviteState{kind: kind, expires: expires,
					room: p4RoomView{ID: id, Account: account, Workspace: workspace, Owner: owner}}
			}
		}
		return p5InviteState{kind: "failed", line: p5InviteGeneric}
	}
	switch answer.Status {
	case 401:
		return p5InviteState{kind: "signed-out"}
	case 410:
		return p5InviteState{kind: "expired"}
	case 409:
		return p5InviteState{kind: "ended"}
	case 404:
		return p5InviteState{kind: "unknown"}
	case 0:
		return p5InviteState{kind: "failed", line: p5InviteOffline}
	case 429:
		return p5InviteState{kind: "failed", line: p5InviteLimited}
	}
	// sentenceOf: fixed copy keeps request values out of the page.
	switch {
	case body["error"] == "guest_full":
		if names, ok := body["usernames"].([]any); ok && len(names) > 0 {
			return p5InviteState{kind: "failed", line: p5InviteTooMany}
		}
		return p5InviteState{kind: "failed", line: p5InviteFull}
	case body["error"] == "sandbox_device":
		return p5InviteState{kind: "failed", line: p5InviteSandbox}
	}
	return p5InviteState{kind: "failed", line: p5InviteGeneric}
}

// p5InviteCall is sessionCall: this page's session as a bearer, renewed first;
// none, or one the registry turned away, is a 401.
func (a *ConsoleApp) p5InviteCall(ctx context.Context, method, token string, body any) console.Answer {
	session := a.C.Session
	if bearer := session.Fresh(ctx); bearer != "" {
		answer := a.C.Registry(ctx, method, "/v2/room-invites/"+token, body, map[string]string{"authorization": "Bearer " + bearer})
		if answer.Status != 401 {
			return answer
		}
		session.Refused()
	}
	if session.Get().Status == console.StatusOut {
		return console.Answer{Status: 401}
	}
	return console.Answer{}
}

// p5AskInvite is flow.load / flow.join: one turn each, and an answer that comes
// back for an older turn changes nothing.
func (a *ConsoleApp) p5AskInvite(join bool) {
	p := &a.p5Invite
	shown := p.state
	if join && (shown.kind != "preview" && shown.kind != "already" || shown.joining) {
		return
	}
	p.turn++
	turn := p.turn
	token := a.Invite.Token()
	if !console.IsRoomInviteToken(token) {
		p.state = p5InviteState{kind: "unknown"}
		return
	}
	// who: ConsoleInvite's deps.signedIn(), read now rather than as last drawn.
	who := a.C.Session.Get()
	if who.Status != console.StatusIn {
		p.who = who
		p.state = p5InviteState{kind: "signed-out"}
		return
	}
	method, varBody := "GET", any(nil)
	if join {
		method, varBody = "POST", map[string]bool{"accept": true}
		p.state.joining, p.state.line = true, ""
	} else {
		p.state = p5InviteState{kind: "loading"}
	}
	go func() {
		next := p5InviteAnswer(a.p5InviteCall(a.ctx, method, token, varBody), join)
		a.update(func() {
			if a.ctx.Err() != nil || p.turn != turn || a.C.Router.Get().Kind != "invite" || who != a.C.Session.Get() {
				return
			}
			if join && next.kind == "failed" {
				shown.joining, shown.line = false, next.line
				p.state = shown
				return
			}
			p.state = next
			switch next.kind {
			case "joined", "expired", "ended", "unknown":
				a.Invite.Forget()
			}
			if next.kind == "joined" {
				// Open in the room's sandbox: its machine when this account is the room's, else its card.
				if who.Username == next.room.Account {
					a.C.Runtime.Open(next.room.DeviceID, "", "agents", "")
				} else {
					a.p4Sel.enter = next.room.DeviceID // one Open: the room itself, not a second notice
					a.C.Router.Go(console.Route{Kind: "devices", SelectedSandbox: next.room.DeviceID})
				}
			}
		})
	}()
}

// p5InviteSignIn is the page's SIGN IN (or CREATE AN ACCOUNT): the auth host,
// back to /invite afterwards — the token waits in the tab, not the address.
func (a *ConsoleApp) p5InviteSignIn(create bool) {
	p := &a.p5Invite
	if p.signing {
		return
	}
	p.signing, p.signErr = true, ""
	turn := p.turn
	go func() {
		var started console.StartResult
		if create {
			started = a.C.Session.CreateAccount(a.ctx, "/invite")
		} else {
			started = a.C.Runtime.SignIn(a.ctx)
		}
		if !started.OK {
			a.update(func() {
				if p.turn == turn {
					p.signing, p.signErr = false, started.Message
				}
			})
		}
	}()
}

// consoleInvitePage draws ConsoleInvite: the page re-reads the link whenever who
// is signed in changes (ConsoleInvite's effect), then the flow's state.
func (a *ConsoleApp) consoleInvitePage(c *ui.Context, k Ink, notice string) {
	p := &a.p5Invite
	who := a.C.Session.Get()
	if !p.active || p.who != who {
		p.active, p.who, p.signing, p.signErr = true, who, false, ""
		a.p5AskInvite(false)
	}
	line := p.signErr
	if line == "" {
		line = notice
	}
	p5InviteView(c, k, p.state, who.Status == console.StatusIn, p.signing, line, nowMs(),
		func() { a.p5AskInvite(true) },
		func() { a.p5InviteSignIn(false) },
		func() { a.p5InviteSignIn(true) },
		func() { a.p5AskInvite(false) },
		func() { a.C.Router.Go(console.DevicesRoute) })
}

// p5InviteView is InvitePageView: one element wearing .cd-page and .cd-signin
// (520 wide, 20 in at the sides and top, 28 below), a grid 14 apart whose rows
// are Chrome's (a row includes its own margins). Every part is a box of that
// exact height, so the column centres where Chrome's does.
func p5InviteView(c *ui.Context, k Ink, state p5InviteState, signedIn, signing bool, signLine string, now float64,
	join, signIn, create, retry, machines func()) {
	const (
		lineH float32 = 20.3 // 14/1.45
		leadH float32 = 23.2 // 16/1.45
	)
	// The column: 480 on a desk, the window less its 20s on a phone (12-09: the pair page,
	// laid out the same way, began left of a 412-wide screen and cut every line).
	winW, _ := innerSize(c)
	col := float32(min(480, max(200, winW-40)))
	cardInner := col - 2*19
	text := func(line string, size, height float32, color ui.Color) ui.Element {
		return ui.Text(c, line).Font(k.face()).FontSize(size).FixedLineHeight(height).TextColor(color).Wrap()
	}
	mark := func() {
		// The row is the lockup's own height (200 × 330/1357): a fixed 37.4 left it 18 over the lead.
		ui.Column(c).Width(col).Height(200.0 * 330 / 1357).Children(func() {
			brandHorizontal(c, 200)
		})
	}
	// .cd-lead: 16/1.45, 14 under the row above, its own 6 under it.
	lead := func(line string) float32 {
		lines := p5PairLines(c, k.face(), line, 16, col)
		ui.Column(c).Width(col).Height(14+lines*leadH+6).Padding(14, 0, 0, 0).Children(func() {
			ui.Box(c).Width(col).Height(lines * leadH).Children(func() {
				text(line, 16, leadH, k.InkSoft).Width(col)
			})
		})
		return 14 + lines*leadH + 6
	}
	// .cd-gate: 18/16 in, a hair-2 line, radius 12, the lift; 24 under it, in the row's height.
	gate := func(h float32, label string, draw func()) {
		ui.Column(c).Width(col).Height(14+h+24).Padding(14, 0, 0, 0).Children(func() {
			ui.Column(c).AlignSelf(ui.Start).MaxWidth(col).Height(h).Padding(17, 19).Radius(k.R(12)).Background(k.Card).
				InsetShadow(0, 0, 0, 1, k.Hair2).Shadow(0, 1, 2, 0, k.shadow(k.ShadowSm)).Shadow(0, 10, 28, 0, k.shadow(k.Shadow)).
				Label(label).Children(draw)
		})
	}
	// .cd-gate-ways: 12 over, 40 high, 14 under.
	ways := func(top float32, draw func()) {
		ui.Column(c).Width(col).Height(14+top+40+14).Padding(14+top, 0, 0, 0).Children(func() {
			ui.Row(c).Height(40).AlignItems(ui.Center).Children(draw)
		})
	}
	// .cd-line under a card: a line 40 high (a quiet button in it), 12 over and nothing under.
	waysLine := func(draw func()) {
		ui.Column(c).Width(col).Height(14+12+40).Padding(14+12, 0, 0, 0).Children(func() {
			// The word spaces Chrome keeps between the line's inline parts: a serif space at 14.
			ui.Row(c).Height(40).Gap(4).AlignItems(ui.Center).Children(draw)
		})
	}
	// The page is one element (.cd-page.cd-signin): its 20 in at the sides and 28
	// below are the inner column's, and it centres as a box in the window.
	ui.Column(c).Fill().Background(k.Paper).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
		ui.Column(c).Width(col+40).Padding(20, 20, 28, 20).AlignItems(ui.Start).Children(func() {
			mark()
			switch state.kind {
			case "loading":
				lead("Opening the invite…")
			case "signed-out":
				lead(p5InvitedNoName)
				// Sign in: the why, then SIGN IN 12 under it; the line under it only when it has one.
				// 94.3: 16 in at the top and bottom and a 1px line round 60.3 (the why, then the verb).
				// Each line is measured in the worn face (Glass's mono runs half again as wide as
				// the serif), and the card grows by the lines it takes, as the pair page's do.
				whyW, whyLines := p5InviteMeasure(c, k.face(), p5SignInWhy, 14, cardInner)
				signH := float32(94.3) + (whyLines-1)*lineH
				underW, underLines := p5InviteMeasure(c, k.face(), signLine, 14, cardInner)
				if signLine != "" {
					signH += underLines * lineH
				}
				gate(signH, "Sign in", func() {
					// The sentence is 265.0 wide in Chrome's serif — the card's whole inner width;
					// a pixel of room keeps it on the one line Chrome draws it on.
					ui.Box(c).Height(whyLines * lineH).Children(func() { text(p5SignInWhy, 14, lineH, k.Ink).Width(max(266, whyW)) })
					ui.Row(c).Height(40).AlignItems(ui.Center).Children(func() {
						cdPrimary(c, k, "Sign in", signing, signIn)
					})
					if signLine != "" {
						ui.Box(c).Height(underLines * lineH).Children(func() { text(signLine, 14, lineH, k.InkSoft).Width(underW) })
					}
				})
				waysLine(func() {
					ui.Text(c, "New here?").Font(k.face()).FontSize(14).FixedLineHeight(lineH).TextColor(k.InkSoft)
					cdQuiet(c, k, "Create an account", signing, create)
					ui.Text(c, "— you come back to this page.").Font(k.face()).FontSize(14).FixedLineHeight(lineH).TextColor(k.InkSoft)
				})
			case "preview", "already":
				action := "Join"
				if state.kind == "already" {
					action = "Open"
				}
				title := p5Invited(state.room.Owner)
				if state.kind == "already" {
					title = p5InviteAlready
				}
				lead(title)
				// .cd-gate with the room: name · account's sandbox, ROOM; shared by; the verb 12 under.
				// 114.6: the same 34 round 80.6 — the name's line, the line under it, the verb —
				// and every line counted in the worn face, so a long name or Glass's mono grows the card.
				sandbox := "· @" + state.room.Account + "’s sandbox"
				by := "Shared by @" + state.room.Owner
				if left, ok := p7TimeUntil(state.expires, now); ok {
					by += " · ends in " + left
				}
				nameLines := p5InviteRoomLines(c, k.face(), state.room.Workspace, sandbox, cardInner)
				byW, byLines := p5InviteMeasure(c, k.face(), by, 14, cardInner)
				lineW, lineLines := p5InviteMeasure(c, k.face(), state.line, 14, cardInner)
				roomH := float32(114.6) + (nameLines-1)*lineH + (byLines-1)*lineH + lineLines*lineH
				gate(roomH, "The room", func() {
					ui.Row(c).Wrap().GapX(4).AlignItems(ui.Center).MaxWidth(cardInner).Height(nameLines * lineH).Children(func() {
						ui.Text(c, state.room.Workspace).Font(k.face()).FontSize(14).FontWeight(700).FixedLineHeight(lineH).TextColor(k.Ink)
						ui.Text(c, sandbox).Font(k.face()).FontSize(14).FixedLineHeight(lineH).TextColor(k.Ink)
						p5InviteRoomTag(c, k)
					})
					ui.Box(c).Height(byLines * lineH).Children(func() { text(by, 14, lineH, k.InkSoft).Width(byW) })
					label := action
					if state.joining {
						label = action + "ing…"
					}
					ui.Row(c).Height(40).AlignItems(ui.Center).Children(func() {
						cdPrimary(c, k, label, state.joining, join)
					})
					if state.line != "" {
						ui.Box(c).Height(lineLines * lineH).Children(func() { text(state.line, 14, lineH, k.InkSoft).Width(lineW) })
					}
				})
			case "joined":
				lead("You are in. Opening " + state.room.Workspace + "…")
			case "failed":
				lead(state.line)
				ways(12, func() {
					cdPrimary(c, k, "Try again", false, retry)
				})
			default: // expired, ended, unknown
				line := p5InviteUnknown
				if state.kind == "expired" {
					line = p5InviteExpired
				} else if state.kind == "ended" {
					line = p5InviteEndedW
				}
				lead(line)
				// A dead link always has a way on: your machines, or the console's sign-in.
				way := "Sign in"
				if signedIn {
					way = "Your machines"
				}
				ways(12, func() { cdQuiet(c, k, way, false, machines) })
			}
		})
	})
}

// p5InviteRoomTag is .cd-path: ROOM, 500 10/1.5 on a hair-2 pill, 8 to its left, 4 up.
func p5InviteRoomTag(c *ui.Context, k Ink) {
	ui.Box(c).Margin(4, 0, 0, 8).Padding(1, 6).Height(17).Radius(k.R(999)).InsetShadow(0, 0, 0, 1, k.Hair2).
		AlignItems(ui.Center).Justify(ui.Center).Children(func() {
		ui.Text(c, "ROOM").Font(k.face()).FontSize(10).FontWeight(500).FixedLineHeight(15).TextColor(k.InkSoft).LetterSpacing(.5)
	})
}

// p5InviteMeasure is a line in a card, in face at size: the width to give it (a pixel of
// room, the card's inner width at most) and the lines it takes there.
func p5InviteMeasure(c *ui.Context, face, line string, size, inner float32) (w, lines float32) {
	if line == "" {
		return 0, 0
	}
	m, _ := c.MeasureText(0, ui.Span{Text: line, Font: face, Size: size})
	return min(m+1, inner), max(1, textLines(c, face, line, size, 0, inner))
}

// p5InviteRoomLines is the room card's first row in face: the name (700), "· @account's
// sandbox" and the ROOM tag, 4 apart, packed into the card's inner width as the row
// wraps them; a part wider than the width takes the lines it fills.
func p5InviteRoomLines(c *ui.Context, face, name, sandbox string, inner float32) float32 {
	measure := func(s string, size float32, weight int) float32 {
		w, _ := c.MeasureText(0, ui.Span{Text: s, Font: face, Size: size, Weight: weight})
		return w
	}
	tag := 8 + 12 + measure("ROOM", 10, 500) + 4*.5 // its margin, its padding, the word and its tracking
	lines, used := float32(1), float32(0)
	for _, w := range []float32{measure(name, 14, 700), measure(sandbox, 14, 0), tag} {
		if used > 0 && used+4+w > inner {
			lines, used = lines+1, 0
		}
		if used > 0 {
			used += 4
		}
		if w > inner {
			extra := float32(math.Ceil(float64(w/inner))) - 1
			lines += extra
			w -= extra * inner
		}
		used += w
	}
	return lines
}
