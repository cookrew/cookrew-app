package app

import (
	"context"
	"encoding/json"
	"errors"
	"sync"
	"testing"
)

// The lock, the way back from a dead session, the first account password and
// the Not paired card, against fixtures.

func TestLockScreen(t *testing.T) {
	locked := true
	f := &accountFixture{handle: func(channel string, args []json.RawMessage) any {
		switch channel {
		case "account:status":
			return map[string]any{"username": "fixture", "locked": locked, "requests": 1, "unlockBy": "passcode", "passwordless": false}
		case "account:approvals":
			return []any{map[string]any{"deviceName": "İpek’s 手机 📱"}}
		case "account:unlock":
			return map[string]any{"ok": false, "reason": "paused", "pausedForMs": 41_200}
		case "account:rescueUnlock":
			if argString(args, 0) != "AAAA-BBBB" {
				return no("bad_credentials")
			}
			locked = false
			return ok(nil)
		case "account:requests":
			return map[string]any{"pending": []any{}, "answered": []any{}}
		case "GET /api/hitl/book":
			return map[string]any{"cutoff": 0, "rows": []any{}}
		case "GET /api/hitl/cutoff":
			// And its starting point (m17_artifacts.go · m17MachineCutoff).
			return map[string]any{"cutoff": 0}
		case "GET /api/events/query":
			// The bar's ARTIFACTS group reads the activity log at boot (m17_artifacts.go).
			return map[string]any{"events": []any{}}
		}
		t.Errorf("unexpected %s", channel)
		return nil
	}}
	h := newAccountHarness(t, f)
	h.wait(cp("ACCOUNT_COPY.LOCKED_WHY"))
	h.wait("İpek’s 手机 📱 " + cp("ACCOUNT_COPY.LOCK_WAITING"))
	h.typeInto("Passcode", "123456")
	h.click("UNLOCK")
	h.wait(pausedSentence(41_200))
	// A forgotten passcode is a recovery code, never the provider.
	h.click(cp("PROVIDER_COPY.CHOSEN_PASSCODE_FORGOT"))
	h.wait(cp("PROVIDER_COPY.CHOSEN_PASSCODE_RESCUE_WHY"))
	h.typeInto("Recovery code", "nope")
	h.click("USE THIS CODE")
	h.wait(providerRefusal("bad_credentials", ""))
	h.typeInto("Recovery code", "AAAA-BBBB")
	h.click("USE THIS CODE")
	// D13: somebody was waiting, so unlocking lands on REQUESTS.
	h.wait(v3("d11.empty", nil))
	if p := h.s.account.sheet; p == nil || p.tab != tabRequests {
		t.Fatalf("unlocking did not land on the requests: %+v", p)
	}
}

func TestResumeLadder(t *testing.T) {
	expired := true
	step := map[string]any{"pending": "pend-1", "next": []string{"totp", "recovery", "approve"}, "expiresAt": 1}
	f := &accountFixture{handle: func(channel string, args []json.RawMessage) any {
		status := map[string]any{"username": "fixture", "sessionExpired": expired}
		switch channel {
		case "account:status":
			return status
		case "account:oauthProviders":
			return []any{}
		case "account:browserResume":
			return no("unsupported")
		case "account:resume":
			if argString(args, 0) != "pässwörd 中文" {
				return no("bad_credentials")
			}
			return map[string]any{"ok": false, "reason": "second_factor", "step": step}
		case "account:resumeCode":
			if a := arg(args, 0); a["pending"] != "pend-1" || a["factor"] != "recovery" {
				t.Errorf("resumeCode %v", a)
			}
			return no("bad_recovery")
		case "account:resumeAsk":
			return ok(nil)
		case "account:resumeWait":
			expired = false
			status["sessionExpired"] = false
			return ok(status)
		case "account:profile":
			return ok(map[string]any{"username": "fixture", "devices": []any{}})
		case "GET /api/hitl/book":
			return map[string]any{"cutoff": 0, "rows": []any{}}
		case "GET /api/hitl/cutoff":
			// And its starting point (m17_artifacts.go · m17MachineCutoff).
			return map[string]any{"cutoff": 0}
		case "GET /api/events/query":
			// The bar's ARTIFACTS group reads the activity log at boot (m17_artifacts.go).
			return map[string]any{"events": []any{}}
		}
		t.Errorf("unexpected %s", channel)
		return nil
	}}
	h := newAccountHarness(t, f)
	h.wait("FI")
	h.click(avatarTitle("fixture", 0))
	// A registry without the page answers unsupported, and the card is the password card.
	h.click(cp("BROWSER_COPY.RESUME"))
	h.wait(cp("ACCOUNT_COPY.SESSION_ENDED"))
	h.typeInto("Password", "wrong")
	h.click("CARRY ON")
	h.wait(refusedSentence("RESUME", "bad_credentials", "", ""))
	h.typeInto("Password", "pässwörd 中文")
	h.click("CARRY ON")
	h.wait(cp("ACCOUNT_COPY.SESSION_SECOND_FACTOR"))
	h.wait(cp("ACCOUNT_COPY.LADDER_TOTP_HINT"))
	h.click("Use a recovery code")
	h.wait(cp("ACCOUNT_COPY.LADDER_RECOVERY_HINT"))
	h.typeInto(cp("ACCOUNT_COPY.LADDER_RECOVERY_LABEL"), "ZZZZ-ZZZZ")
	h.click("VERIFY")
	// A wrong code leaves the field open.
	h.wait(refusedSentence("RESUME", "bad_recovery", "", ""))
	h.click(cp("ACCOUNT_COPY.LADDER_ASK"))
	for h.s.account.status.SessionExpired {
		h.step()
	}
	h.wait(tabSecurity) // the tabs are back once the session is
}

func TestAccountPasswordAsk(t *testing.T) {
	var mu sync.Mutex
	waits := "set-password"
	f := &accountFixture{handle: func(channel string, args []json.RawMessage) any {
		mu.Lock()
		defer mu.Unlock()
		switch channel {
		case "account:status":
			var lw any
			if waits != "" {
				lw = waits
			}
			return map[string]any{"username": "fixture", "lockWaits": lw, "passwordless": true}
		case "account:setPassword":
			if a := arg(args, 0); a["current"] != "" || a["next"] != "İ is not i — 12+" {
				t.Errorf("setPassword %v", a)
			}
			waits = ""
			return ok(nil)
		case "GET /api/hitl/book":
			return map[string]any{"cutoff": 0, "rows": []any{}}
		case "GET /api/hitl/cutoff":
			// And its starting point (m17_artifacts.go · m17MachineCutoff).
			return map[string]any{"cutoff": 0}
		case "GET /api/events/query":
			// The bar's ARTIFACTS group reads the activity log at boot (m17_artifacts.go).
			return map[string]any{"events": []any{}}
		}
		t.Errorf("unexpected %s", channel)
		return nil
	}}
	h := newAccountHarness(t, f)
	h.wait(cp("PROVIDER_COPY.ACCOUNT_PASSWORD_WHY"))
	h.typeInto("New account password", "short")
	h.wait("Use 12 characters or more; a sentence works.")
	h.typeInto("New account password", "İ is not i — 12+")
	h.typeInto("New account password again", "İ is not i — 12")
	h.wait("Type the same password twice.")
	h.typeInto("New account password again", "İ is not i — 12+")
	h.click("SET PASSWORD")
	for h.view.HasText(cp("PROVIDER_COPY.ACCOUNT_PASSWORD_WHY")) {
		h.step()
	}
}

// fakeDoor is a machine's pair offer and the account's grant, from memory.
type fakeDoor struct {
	mu      sync.Mutex
	console bool
	tries   int
	kept    []string
}

func (d *fakeDoor) OnConsole() bool { return d.console }
func (d *fakeDoor) Offer(context.Context) *pairOffer {
	id := "desk-1"
	return &pairOffer{Offered: true, DesktopID: &id, Platform: "linux"}
}
func (d *fakeDoor) HasDevice(context.Context) bool { return true }
func (d *fakeDoor) Keep(_ context.Context, token, code string) (bool, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if token == "unreachable-token-0000" {
		return false, errors.New("dial tcp: refused")
	}
	d.kept = append(d.kept, token+"|"+code)
	return token != "rotated-token-00000", nil
}
func (d *fakeDoor) Enter(context.Context, string) enterResult {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.tries < 2 {
		return enterResult{Kind: "needs-proof"}
	}
	return enterResult{Kind: "entered", Token: "granted-token-000000"}
}
func (d *fakeDoor) Options(context.Context) *grantOptions {
	return &grantOptions{Password: true}
}
func (d *fakeDoor) Prove(_ context.Context, typed *string, _ grantOptions) proveResult {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.tries++
	if typed == nil || *typed != "right 密码" {
		left := int64(2)
		return proveResult{Kind: "refused", Message: "That is not it.", TriesLeft: &left}
	}
	return proveResult{Kind: "granted"}
}

func TestReauthOverlay(t *testing.T) {
	f := &accountFixture{handle: func(channel string, _ []json.RawMessage) any {
		if channel == "account:status" {
			return map[string]any{"username": ""}
		}
		return nil
	}}
	h := newAccountHarness(t, f)
	door := &fakeDoor{}
	h.s.account.reauth.door = door
	h.s.reportAuth("none")
	// A page the machine serves itself can only point at the console; on a Linux box it never says Mac.
	h.wait(machineSentence(sc("REAUTH_COPY.enterElsewhere"), "linux"))
	h.click(sc("REAUTH_COPY.enterToken"))
	h.wait(reauthMessage("none", "linux"))
	h.typeInto(sc("REAUTH_COPY.label"), "https://例え.jp/a b")
	h.click(sc("REAUTH_COPY.pair"))
	h.wait(machineSentence(sc("REAUTH_COPY.shape"), "linux"))
	h.typeInto(sc("REAUTH_COPY.label"), "https://x.d.cookrew.dev/#pair=rotated-token-00000")
	h.click(sc("REAUTH_COPY.pair"))
	h.wait(machineSentence(sc("REAUTH_COPY.refused"), "linux"))
	h.typeInto(sc("REAUTH_COPY.label"), "unreachable-token-0000")
	h.click(sc("REAUTH_COPY.pair"))
	h.wait("Could not reach Cookrew: dial tcp: refused")

	// The account's way in (ReauthAccountEntry): a refusal spends the challenge, a right password enters.
	g := &h.s.account.reauth
	g.kind, g.readFor = "enter", g.blocked
	g.entry = &reauthEntry{phase: "entering"}
	h.s.reauthEnter(g.entry)
	h.wait(machineSentence(sc("REAUTH_COPY.enterLede"), "linux"))
	h.typeInto(sc("REAUTH_COPY.enterPassword"), "wrong")
	h.click(sc("REAUTH_COPY.enterGo"))
	h.wait("That is not it. 2 tries left.")
	h.typeInto(sc("REAUTH_COPY.enterPassword"), "right 密码")
	h.click(sc("REAUTH_COPY.enterGo"))
	for {
		door.mu.Lock()
		n := len(door.kept)
		last := ""
		if n > 0 {
			last = door.kept[n-1]
		}
		door.mu.Unlock()
		if last == "granted-token-000000|" {
			break
		}
		h.step()
	}

	// Read-only is a real state: it can be dismissed into.
	h.s.reportAuth("read-only")
	h.wait(sc("REAUTH_COPY.readOnlyTitle"))
	h.wait(reauthMessage("read-only", "linux"))
	h.click(sc("REAUTH_COPY.continueReadOnly"))
	h.view.Frame()
	if h.view.HasText(sc("REAUTH_COPY.readOnlyTitle")) {
		t.Error("Continue read-only left the card up")
	}
	// On the console an unpaired card is never the way back in.
	door.console = true
	h.s.reportAuth("none")
	h.view.Frame()
	if h.view.HasText(sc("REAUTH_COPY.title")) {
		t.Error("the console drew the Not paired card")
	}
}
