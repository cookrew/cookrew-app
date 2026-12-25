package app

import (
	"encoding/json"
	"slices"
	"testing"
	"time"
)

// The SECURITY tab end to end against a fixture daemon: the factor ladder,
// the authenticator sheet, a removal's password, the recovery codes, the
// must-change banner, and LOCK NOW into the lock screen and back out.

func TestSecurityTab(t *testing.T) {
	totp, locked, savedAt, mustChange := false, false, any(nil), true
	added := time.Date(2026, 11, 3, 12, 0, 0, 0, time.Local).UnixMilli()
	f := &accountFixture{handle: func(channel string, args []json.RawMessage) any {
		status := func() map[string]any {
			return map[string]any{"username": "fixture", "displayName": "Fixture Person", "locked": locked, "lockAfterMs": 900_000,
				"unlockBy": "password", "lockWaits": nil, "recoveryCodesSavedAt": savedAt, "recoveryCodesLeft": nil, "requests": 0}
		}
		switch channel {
		case "account:status":
			return status()
		case "account:profile":
			return ok(map[string]any{"username": "fixture", "displayName": "Fixture Person", "devices": []any{}})
		case "account:factors":
			return ok(map[string]any{"totp": totp, "mustChangePassword": mustChange, "registry": "https://cookrew.dev",
				"passkeys": []any{map[string]any{"id": "pk1", "name": "Touch ID on İpek’s Mac 🙂", "addedAt": added}}})
		case "account:totpEnrol":
			return ok(map[string]any{"secret": "JBSWY3DPEHPK3PXP", "otpauth": "otpauth://totp/x", "qr": []string{"1110111", "1010101", "1110111", "0000000", "1110111", "1010101", "1110111"}})
		case "account:totpConfirm":
			if argString(args, 0) != "123456" {
				return no("bad_code")
			}
			totp = true
			return ok(nil)
		case "account:totpRemove":
			if argString(args, 0) != "the password" {
				return map[string]any{"ok": false, "reason": "bad_credentials", "message": "That is not your password."}
			}
			totp = false
			return ok(nil)
		case "account:setPassword":
			if a := arg(args, 0); a["current"] != "old one" || a["next"] != "a much longer passphrase" {
				t.Errorf("setPassword %v", a)
			}
			mustChange = false
			return ok(nil)
		case "account:recoveryCodes":
			return ok([]string{"AAAA-BBBB", "CCCC-DDDD"})
		case "account:saveRecoveryCodes":
			return ok(nil)
		case "account:codesSaved":
			savedAt = added
			return ok(status())
		case "account:passkeyBrowser":
			return no("unsupported")
		case "account:lock":
			locked = true
			return ok(status())
		case "account:unlock":
			if argString(args, 0) != "right" {
				return map[string]any{"ok": false, "reason": "wrong", "triesLeft": 4}
			}
			locked = false
			return map[string]any{"ok": true}
		case "account:oauthProviders":
			// The SECURITY tab lists the providers a link could add (m17_links.go).
			return []any{map[string]any{"id": "github", "label": "GitHub", "device": true}}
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
	h.wait("FP")
	h.click(avatarTitle("fixture", 0))
	h.wait("@FIXTURE")
	h.click(tabSecurity)
	h.wait("Touch ID on İpek’s Mac 🙂")
	h.wait("Added Nov 3")
	h.wait("Add an authenticator app")
	h.wait("NOT SAVED")
	h.wait(lockRowLabel(900_000))
	h.wait(cp("ACCOUNT_COPY.SECURITY_WHY"))

	// "Not me" left the account wanting a new password: the banner is a form, not a lock.
	h.wait(sc("APPROVAL_COPY.MUST_CHANGE"))
	h.typeInto("Current password", "old one")
	h.typeInto("New password", "short")
	h.wait(cp("ACCOUNT_COPY.PASSWORD_WEAK"))
	h.typeInto("New password", "a much longer passphrase")
	h.wait("STRONG")
	h.click("SET A NEW PASSWORD")
	for h.view.HasText(sc("APPROVAL_COPY.MUST_CHANGE")) {
		h.step()
	}

	// No platform authenticator here: ADD on the passkey row asks the page, and a registry without one says where.
	h.click("ADD Add a passkey (Touch ID)")
	h.wait(sc("APPROVAL_COPY.PASSKEY_ELSEWHERE"))

	// The authenticator is not a factor until a code comes back.
	h.click("ADD Add an authenticator app")
	h.wait("JBSWY3DPEHPK3PXP")
	h.wait(sc("APPROVAL_COPY.TOTP_CODE_RULE"))
	h.typeInto("Code from the app", "12a34 5١6")
	h.view.Frame()
	if got := h.s.account.sheet.sec.totp.code; got != "123456" { // digits only; Arabic-Indic ١ is not [0-9]
		t.Errorf("the code field kept %q", got)
	}
	h.typeInto("Code from the app", "654321")
	h.click("CONFIRM")
	h.wait(refusalSentence("bad_code", "", ""))
	h.typeInto("Code from the app", "123456")
	h.click("CONFIRM")
	h.wait("ACTIVE")
	h.wait("Authenticator app")

	// Taking it off costs the password, and the registry's own refusal is shown.
	h.click("REMOVE Authenticator app")
	h.wait(removeFactorPrompt("totp"))
	h.typeInto(removeFactorPrompt("totp"), "wrong")
	h.click("REMOVE IT")
	h.wait("That is not your password.")
	h.typeInto(removeFactorPrompt("totp"), "the password")
	h.click("REMOVE IT")
	h.wait("Add an authenticator app")

	// Recovery codes: the primary waits, SAVE AS FILE puts them away and ticks the row.
	h.click("SHOW")
	h.wait("AAAA-BBBB")
	h.click("I SAVED THEM") // not yet: the primary waits five seconds
	if !h.view.HasText("AAAA-BBBB") {
		t.Error("I SAVED THEM answered before the codes settled")
	}
	h.click("SAVE AS FILE")
	h.wait("✓ Saved Nov 3")

	// LOCK NOW closes the sheet; the lock is over everything.
	h.click("LOCK NOW")
	h.wait(cp("ACCOUNT_COPY.LOCKED_WHY"))
	if h.s.account.sheet != nil {
		t.Error("LOCK NOW left the sheet open under the lock")
	}
	h.typeInto("Password", "nope")
	h.click("UNLOCK")
	h.wait(wrongPasswordSentence(4))
	h.typeInto("Password", "right")
	h.click("UNLOCK")
	for h.view.HasText("UNLOCK") || h.s.account.status.Locked {
		h.step()
	}
	f.mu.Lock()
	calls := slices.Clone(f.calls)
	f.mu.Unlock()
	if !slices.Contains(calls, "account:codesSaved") || !slices.Contains(calls, "account:lock") {
		t.Errorf("calls %v", calls)
	}
}

func (h *accountHarness) step() {
	h.t.Helper()
	select {
	case fn := <-h.updates:
		fn()
	case <-time.After(20 * time.Millisecond):
	case <-h.ctx.Done():
		h.t.Fatalf("timed out; visible: %q", h.view.Texts())
	}
	h.view.Frame()
}
