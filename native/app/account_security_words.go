package app

import (
	"math"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// The security card's, the lock's, the resume ladder's and the Not paired
// card's words and rules (M02), ported from:
//
//	account-store.ts   factorRows, removeFactorPrompt, mustChangeBanner, passkeyElsewhere,
//	                   lockLabel, lockRowLabel, rescueState, lockWaitingSentence, lockNote
//	provider-store.ts  firstPasswordView, shouldAskAccountPassword
//	problem.ts         refusedSentence
//	account-v2.ts      ladderIsOver, LOCK_CHOICES
//	auth-gate.ts       REAUTH_COPY, machineSentence, reauthMessage, tokenFromInput, connectCodeFromInput
//	ReauthAccountEntry.tsx refusalLine
//
// account_security_oracle_test.go runs every one of them against the
// TypeScript (parity/oracle/security.mjs), with random non-ASCII input.

func init() {
	for k, v := range map[string]string{
		"ACCOUNT_COPY.CODES_EACH":                              "each opens the account once",
		"ACCOUNT_COPY.LOCK_NOW_WHY":                            "Locking hides your canvas behind your password. Your agents keep working.",
		"ACCOUNT_COPY.SECURITY_WHY":                            "Without a second factor, signing in on a new device needs your approval on this Mac. With one, it does not.",
		"ACCOUNT_COPY.LOCK_FIRST_PASSWORD":                     "This Mac joined with a code. Type your password once — cookrew.dev checks it, and after that this Mac unlocks on its own.",
		"ACCOUNT_COPY.LOCK_WAITING":                            "is waiting to join — unlock to answer.",
		"ACCOUNT_COPY.LADDER_TOTP_LABEL":                       "Authenticator code",
		"ACCOUNT_COPY.LADDER_TOTP_HINT":                        "The six digits your authenticator app is showing now.",
		"ACCOUNT_COPY.LADDER_RECOVERY_LABEL":                   "Recovery code",
		"ACCOUNT_COPY.LADDER_RECOVERY_HINT":                    "One of the codes you saved. Each opens the account exactly once.",
		"ACCOUNT_COPY.LADDER_ASK":                              "Ask my other device",
		"ACCOUNT_COPY.LADDER_ASKED_HONEST":                     "Asked. Open cookrew.dev on your phone, or look at your other Mac.",
		"PROVIDER_COPY.CHOSEN_PASSCODE_LOCK_WHY":               "Locking hides your canvas behind the passcode you chose. Your agents keep working.",
		"PROVIDER_COPY.CHOSEN_PASSCODE_FORGOT":                 "Forgot your passcode?",
		"PROVIDER_COPY.CHOSEN_PASSCODE_RESCUE_WHY":             "A recovery code opens this Mac once. After that it unlocks with your account password.",
		"PROVIDER_COPY.CHOSEN_PASSCODE_RESCUE_WHY_NO_PASSWORD": "A recovery code opens this Mac once. After that Cookrew will not lock itself here until your account has a password.",
		"PROVIDER_COPY.ACCOUNT_PASSWORD_TITLE":                 "Set your account password",
		"PROVIDER_COPY.ACCOUNT_PASSWORD_WHY":                   "You signed in with your provider, so your account has no password yet. It will lock Cookrew on this Mac and let your phone into your machines. Touch ID can stand in for typing it.",
		"PROVIDER_COPY.ACCOUNT_PASSWORD_LATER":                 "Until you set one, Cookrew will not lock itself on this Mac.",
		"DOING.FACTORS":                                        "Your security settings could not be read",
		"DOING.CODES":                                          "New recovery codes could not be made",
		"DOING.SAVE_CODES":                                     "Those codes could not be written to a file",
		"DOING.LOCK":                                           "The lock could not be changed on this Mac",
		"DOING.REMOVE_FACTOR":                                  "That factor could not be removed",
		"DOING.TOTP_ENROL":                                     "The authenticator could not be set up",
		"DOING.TOTP_CONFIRM":                                   "That code could not be checked",
		"DOING.PASSWORD":                                       "Your password could not be changed",
		"DOING.RESUME":                                         "Your session could not be started again",
	} {
		accountCopyTable[k] = v
	}
}

// securityCopy is APPROVAL_COPY (shared/account-approvals.ts) and REAUTH_COPY
// (renderer/src/auth-gate.ts), as a Mac reads them.
var securityCopy = map[string]string{
	"APPROVAL_COPY.MUST_CHANGE":       "Set a new password — every other device was signed out.",
	"APPROVAL_COPY.PASSKEY_ELSEWHERE": "Add a passkey on cookrew.dev in your browser — it works from any device",
	"APPROVAL_COPY.TOTP_HOW":          "Scan this with your authenticator app, or type the secret into it.",
	"APPROVAL_COPY.TOTP_CODE_RULE":    "Six digits from the app. They change every 30 seconds.",

	"REAUTH_COPY.title":            "Not paired",
	"REAUTH_COPY.readOnlyTitle":    "Read-only device",
	"REAUTH_COPY.unpaired":         "Scan the QR on the Mac’s avatar → Pair a phone, or paste the link `cookrew mobile --token` printed.",
	"REAUTH_COPY.enterLede":        "Enter this Mac with your account — a passkey, or the account password. Every machine of your account then lets this browser in for twelve hours.",
	"REAUTH_COPY.enterEntering":    "Entering with your account…",
	"REAUTH_COPY.enterPasskey":     "Use a passkey",
	"REAUTH_COPY.enterPassword":    "Account password",
	"REAUTH_COPY.enterGo":          "Enter",
	"REAUTH_COPY.enterSignIn":      "This browser is not signed in to your account. Open this Mac from console.cookrew.dev: you sign in there.",
	"REAUTH_COPY.enterElsewhere":   "Open this Mac from console.cookrew.dev: you sign in there and prove it’s you once, with a passkey or the account password.",
	"REAUTH_COPY.enterSetPassword": "Set an account password first: this account signs in with Google or GitHub and has no password or passkey yet. Set one at auth.cookrew.dev/account, then come back.",
	"REAUTH_COPY.enterUnreachable": "cookrew.dev cannot be reached just now. Try again in a minute, or pair with a token instead.",
	"REAUTH_COPY.enterKept":        "This Mac let this browser in but then refused it. Try again.",
	"REAUTH_COPY.enterToken":       "Pair with a token instead",
	"REAUTH_COPY.readOnly":         "This device is paired read-only. Open the pairing URL from the desktop to make changes.",
	"REAUTH_COPY.label":            "Pairing URL or token",
	"REAUTH_COPY.placeholder":      "https://cookrew.dev/…#pair=…",
	"REAUTH_COPY.pair":             "Pair",
	"REAUTH_COPY.checking":         "Checking…",
	"REAUTH_COPY.continueReadOnly": "Continue read-only",
	"REAUTH_COPY.shape":            "That is not a pairing URL or token. Paste the whole line the Mac printed.",
	"REAUTH_COPY.refused":          "The Mac did not take that token. It may have been rotated — `cookrew mobile --token` on the Mac prints the current one.",
}

func sc(key string) string { return securityCopy[key] }

// ── the factor ladder (D3) ──

type passkeySummary struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	AddedAt int64  `json:"addedAt"`
}

// factorsView is shared/account-approvals.ts · FactorsView.
type factorsView struct {
	Totp               bool             `json:"totp"`
	Passkeys           []passkeySummary `json:"passkeys"`
	MustChangePassword bool             `json:"mustChangePassword"`
	Registry           string           `json:"registry"`
}

type factorRow struct{ ID, Label, State, Action, Factor string }

// shortDate is toLocaleDateString(undefined, {day: 'numeric', month: 'short'}) in en-US.
func shortDate(ms int64) string { return time.UnixMilli(ms).Format("Jan 2") }

func factorRows(f *factorsView) []factorRow {
	var rows []factorRow
	if f != nil {
		for _, p := range f.Passkeys {
			rows = append(rows, factorRow{p.ID, p.Name, "Added " + shortDate(p.AddedAt), "remove", "passkey"})
		}
	}
	add := factorRow{"passkey", "Add a passkey (Touch ID)", "", "add", "passkey"}
	if len(rows) == 0 {
		add.State = "RECOMMENDED"
	}
	totp := factorRow{"totp", "Add an authenticator app", "", "add", "totp"}
	if f != nil && f.Totp {
		totp = factorRow{"totp", "Authenticator app", "ACTIVE", "remove", "totp"}
	}
	return append(rows, add, totp)
}

func mustChangeBanner(f *factorsView) string {
	if f != nil && f.MustChangePassword {
		return sc("APPROVAL_COPY.MUST_CHANGE")
	}
	return ""
}

func removeFactorPrompt(factor string) string {
	if factor == "totp" {
		return "Your password, to remove the authenticator"
	}
	return "Your password, to remove this passkey"
}

func passkeyElsewhere(registry string) (note, url string) {
	return sc("APPROVAL_COPY.PASSKEY_ELSEWHERE"), registry + "/me#security"
}

// ── the lock ──

type lockChoice struct {
	ms    int64
	label string
}

// lockChoices is account-v2.ts · LOCK_CHOICES.
var lockChoices = []lockChoice{{60_000, "1 min"}, {300_000, "5 min"}, {900_000, "15 min"}, {1_800_000, "30 min"}, {0, "off"}}

func lockLabel(ms int64) string {
	if ms <= 0 {
		return "off"
	}
	for _, c := range lockChoices {
		if c.ms == ms {
			return c.label
		}
	}
	return strconv.FormatInt(int64(math.Floor(float64(ms)/60_000+0.5)), 10) + " min"
}

func lockRowLabel(ms int64) string {
	if ms > 0 {
		return "Lock Cookrew after " + lockLabel(ms) + " idle"
	}
	return "Lock Cookrew when idle"
}

// rescueState is the RESCUE row's tick and word; nil is the field absent or null.
func rescueState(savedAt *int64, left *int) (bool, string) {
	if savedAt == nil && (left == nil || *left == 0) {
		return false, "NOT SAVED"
	}
	if savedAt == nil {
		return true, strconv.Itoa(*left) + " LEFT"
	}
	note := "Saved " + shortDate(*savedAt)
	if left == nil {
		return true, note
	}
	return true, note + " · " + strconv.Itoa(*left) + " left"
}

func lockWaitingSentence(count int, names []string) string {
	if count <= 0 {
		return ""
	}
	if count == 1 {
		who := "A device"
		if len(names) > 0 {
			who = names[0]
		}
		return who + " " + cp("ACCOUNT_COPY.LOCK_WAITING")
	}
	return strconv.Itoa(count) + " devices are waiting to join — unlock to answer."
}

// unlockAnswer is api.ts · UnlockAnswer.
type unlockAnswer struct {
	OK          *bool  `json:"ok"`
	Reason      string `json:"reason"`
	TriesLeft   int    `json:"triesLeft"`
	PausedForMs int    `json:"pausedForMs"`
	Refusal     string `json:"refusal"`
	Message     string `json:"message"`
}

// lockNote is the lock's line under the avatar, and who is waiting ("" for nobody).
func lockNote(outcome *unlockAnswer, count int, names []string, passwordPending bool) (line, waiting string) {
	return lockLine(outcome, passwordPending), lockWaitingSentence(count, names)
}

func lockLine(o *unlockAnswer, passwordPending bool) string {
	if o == nil || (o.OK != nil && *o.OK) {
		if passwordPending {
			return cp("ACCOUNT_COPY.LOCK_FIRST_PASSWORD")
		}
		return cp("ACCOUNT_COPY.LOCKED_WHY")
	}
	switch o.Reason {
	case "wrong":
		return wrongPasswordSentence(o.TriesLeft)
	case "paused":
		return pausedSentence(o.PausedForMs)
	case "unproven":
		return refusalSentence(o.Refusal, o.Message, "")
	}
	return "There is no account on this Mac to unlock."
}

// ── passwords ──

const minAccountPassword = 12

func firstPasswordView(next, confirm string) (bool, string) {
	if jsLen(next) < minAccountPassword {
		return false, "Use 12 characters or more; a sentence works."
	}
	if next != confirm {
		return false, "Type the same password twice."
	}
	return true, ""
}

// shouldAskAccountPassword is provider-store.ts: the set-password sheet over everything but the lock.
func shouldAskAccountPassword(st source.AccountStatus, later bool) bool {
	return st.Username != "" && st.LockWaits == "set-password" && !st.FromTerminal && !st.Locked && !later
}

// refusedSentence is problem.ts: the registry's words, else the table's with what was attempted in front.
func refusedSentence(doing, reason, message, username string) string {
	why := refusalSentence(reason, message, username)
	if message != "" {
		return why
	}
	return cp("DOING."+doing) + ". " + why
}

// ── the resume ladder ──

func ladderIsOver(reason string) bool {
	switch reason {
	case "expired", "too_many_attempts", "denied", "not_offered", "password_change_required", "no_account", "bad_credentials", "session-expired":
		return true
	}
	return false
}

func hasFactor(next []string, f string) bool {
	for _, n := range next {
		if n == f {
			return true
		}
	}
	return false
}

// firstRung is ResumeLadder.tsx: the account's best typed rung, else the wait.
func firstRung(next []string) string {
	if hasFactor(next, "totp") {
		return "totp"
	}
	if hasFactor(next, "recovery") {
		return "recovery"
	}
	return "approve"
}

// otherRung is the one switch the ladder offers from the rung on screen.
func otherRung(rung string, next []string) string {
	switch {
	case rung == "totp" && hasFactor(next, "recovery"):
		return "recovery"
	case rung != "totp" && hasFactor(next, "totp"):
		return "totp"
	case rung == "approve" && hasFactor(next, "recovery"):
		return "recovery"
	}
	return ""
}

// totpTyped is the authenticator field's onChange: digits only, at most six (maxLength).
func totpTyped(s string) string {
	var b strings.Builder
	for _, r := range s {
		if r >= '0' && r <= '9' && b.Len() < 6 {
			b.WriteRune(r)
		}
	}
	return b.String()
}

var sixDigits = regexp.MustCompile(`^[0-9]{6}$`)

// ── the Not paired card ──

var (
	macWord = regexp.MustCompile(`\bMac\b`)
	macCaps = regexp.MustCompile(`\bMAC\b`)
)

// machineCopy is machine-words.ts: Mac where the machine is a Mac, its own word elsewhere.
func machineCopy(sentence, platform string) string {
	if platform == "" || platform == "darwin" {
		return sentence
	}
	word := "machine"
	if platform == "win32" {
		word = "PC"
	}
	return macCaps.ReplaceAllLiteralString(macWord.ReplaceAllLiteralString(sentence, word), strings.ToUpper(word))
}

// machineSentence: until the platform is known, the neutral word stands.
func machineSentence(sentence, platform string) string {
	if platform == "" {
		platform = "unknown"
	}
	return machineCopy(sentence, platform)
}

func reauthMessage(scope, platform string) string {
	if scope == "read-only" {
		return machineSentence(sc("REAUTH_COPY.readOnly"), platform)
	}
	return machineSentence(sc("REAUTH_COPY.unpaired"), platform)
}

var (
	httpScheme   = regexp.MustCompile(`(?i)^https?://`)
	pairingToken = regexp.MustCompile(`^[A-Za-z0-9_-]{16,128}$`)
	connectCode  = regexp.MustCompile(`^[A-Za-z0-9_-]{43}$`)
)

func tokenFromInput(raw string) string {
	trimmed := jsTrim(raw)
	if trimmed == "" {
		return ""
	}
	if httpScheme.MatchString(trimmed) {
		u, ok := pairingURL(trimmed)
		if !ok {
			return ""
		}
		if t, found := searchParam(u.query, "token"); found && t != "" {
			return t
		}
		return tokenFromFragment(urlHash(u))
	}
	if hasJSSpaceOrSlash(trimmed) {
		return ""
	}
	return trimmed
}

func connectCodeFromInput(raw string) string {
	u, ok := pairingURL(jsTrim(raw))
	if !ok {
		return ""
	}
	return fragmentParam(urlHash(u), "code", connectCode)
}

func tokenFromFragment(hash string) string { return fragmentParam(hash, "pair", pairingToken) }

// fragmentParam is pairing-scope.ts · splitHash and its readers.
func fragmentParam(hash, name string, shape *regexp.Regexp) string {
	if hash == "" || !strings.Contains(hash, name) {
		return ""
	}
	body := strings.TrimPrefix(hash, "#")
	body = strings.TrimPrefix(body, "/")
	found, _ := searchParam(body, name)
	if found != "" && shape.MatchString(found) {
		return found
	}
	return ""
}

// refusalLine is ReauthAccountEntry.tsx: the sentence, with what is left if it said.
var tryAgainTail = regexp.MustCompile(` Try again in (a minute|\d+ s)\.$`)

func refusalLine(message string, triesLeft, retryAfterMs *int64) string {
	if retryAfterMs != nil {
		secs := max(1, int64(math.Ceil(float64(*retryAfterMs)/1000)))
		return tryAgainTail.ReplaceAllLiteralString(message, "") + " Try again in " + strconv.FormatInt(secs, 10) + " s."
	}
	if triesLeft != nil {
		unit := "tries"
		if *triesLeft == 1 {
			unit = "try"
		}
		return message + " " + strconv.FormatInt(*triesLeft, 10) + " " + unit + " left."
	}
	return message
}
