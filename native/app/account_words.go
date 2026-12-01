package app

import (
	"fmt"
	"math"
	"regexp"
	"sort"
	"strings"
	"time"
	"unicode/utf16"
)

// The account's sentence builders, ported one for one from account-store.ts,
// provider-store.ts, SeatsTab.tsx, shared/seats.ts, shared/account-v2.ts and
// shared/account-requests.ts. account_copy_oracle_test.go runs each against
// its TypeScript original.

var placeholder = regexp.MustCompile(`\{(\w+)\}`)

// fillCopy is account-copy.ts · fillCopy (a missing value panics, as it throws there).
func fillCopy(template string, vars map[string]string) string {
	return placeholder.ReplaceAllStringFunc(template, func(m string) string {
		v, ok := vars[m[1:len(m)-1]]
		if !ok {
			panic("copy: no value for " + m)
		}
		return v
	})
}

func v3(id string, vars map[string]string) string { return fillCopy(cp("V3."+id), vars) }

func jsLen(s string) int { return len(utf16.Encode([]rune(s))) }

// ── shared/account-v2.ts ──

var usernameShape = regexp.MustCompile(`^[a-z0-9-]{1,32}$`)

func normaliseUsername(raw string) string { return strings.TrimLeft(strings.TrimSpace(raw), "@") }

func usernameProblem(raw string) string {
	name := normaliseUsername(raw)
	if !usernameShape.MatchString(name) {
		return "shape"
	}
	if strings.HasPrefix(name, "acct-") {
		return "reserved"
	}
	return "ok"
}

func isValidUsername(raw string) bool { return usernameProblem(raw) == "ok" }

const minPassword = 12

func passwordStrength(password string) string {
	if jsLen(password) < minPassword {
		return "weak"
	}
	classes := 0
	for _, re := range []string{`[a-z]`, `[A-Z]`, `[0-9]`, `[^a-zA-Z0-9]`} {
		if regexp.MustCompile(re).MatchString(password) {
			classes++
		}
	}
	if jsLen(password) >= 16 || classes >= 3 {
		return "strong"
	}
	return "ok"
}

// ── account-store.ts ──

func takenSentence(username string) string {
	return v3("d9.crossing.taken", map[string]string{"handle": normaliseUsername(username)})
}

func legacySentence(handle string) string {
	return "You are @" + normaliseUsername(handle) + " here already — set a password to keep it."
}

func legacyTakenSentence(username string) string {
	return "@" + normaliseUsername(username) + " already exists from before passwords — sign in with the key that holds it and set a password."
}

func envIgnoredSentence(env, username string) string {
	return v3("d4.env-override", map[string]string{"env": normaliseUsername(env), "handle": normaliseUsername(username)})
}

// revokeSentence: lan-token-mode.ts · lanRevokeEnds is false while COMPANION_BOOTSTRAPS is.
func revokeSentence(device string) string {
	return v3("d12.revoke.lan-pending", map[string]string{"device": device})
}

func signOutSentence(username string) string {
	return v3("d12.sign-out", map[string]string{"handle": normaliseUsername(username)})
}

func wrongPasswordSentence(left int) string {
	unit := "tries"
	if left == 1 {
		unit = "try"
	}
	return fmt.Sprintf("Not it. %d %s left before a 1-minute pause.", left, unit)
}

func pausedSentence(ms int) string {
	return fmt.Sprintf("Too many tries. Wait %d seconds and try again.", max(1, int(math.Ceil(float64(ms)/1000))))
}

func joinLede(username string) string {
	return "@" + username + " " + cp("ACCOUNT_COPY.LADDER_JOIN_LEDE")
}

func refusalSentence(reason, message, username string) string {
	if message != "" {
		return message
	}
	switch reason {
	case "taken":
		return takenSentence(username)
	case "bad_username":
		return cp("ACCOUNT_COPY.USERNAME_INVALID")
	case "weak_password":
		return cp("ACCOUNT_COPY.PASSWORD_WEAK")
	case "rate_limited":
		return "cookrew.dev is asking us to slow down. Try again in a minute."
	case "offline":
		return cp("ACCOUNT_COPY.REGISTRY_DOWN")
	case "no_passwords_yet":
		return cp("ACCOUNT_COPY.REGISTRY_NO_V2")
	case "legacy":
		return legacyTakenSentence(username)
	case "cancelled":
		return ""
	case "session-expired", "bad_credentials":
		return cp("ACCOUNT_COPY.SESSION_ENDED")
	case "second_factor":
		return cp("ACCOUNT_COPY.SESSION_SECOND_FACTOR")
	case "bad_code":
		return "That is not the code showing right now. Wait for the next one and type it as it appears."
	case "bad_recovery":
		return "That is not one of your recovery codes. Each one opens the account exactly once."
	case "passkey_refused":
		return "That passkey did not answer for this account. Try another way in."
	case "expired", "not_offered":
		return cp("ACCOUNT_COPY.LADDER_OVER")
	case "too_many_attempts":
		return "Too many tries on this sign-in. Type your password again."
	case "denied":
		return "That sign-in was denied on your other device. Nothing was attached."
	case "password_change_required":
		return "Somebody said a sign-in was not them, so this password is locked out until you change it. Change it on a device you are still signed in on."
	case "last_device":
		if username != "" {
			return v3("d12.last-device", map[string]string{"handle": normaliseUsername(username)})
		}
		return v3("d12.last-device.unnamed", nil)
	case "no_account":
		return "There is no account on this Mac yet."
	case "bad_device":
		return "cookrew.dev does not know this Mac as a device on the account. Sign in again here."
	}
	return "cookrew.dev answered something this app could not read. Nothing was changed."
}

func joinRefusalSentence(reason, message string) string {
	if reason == "bad_credentials" || reason == "session-expired" {
		return cp("ACCOUNT_COPY.JOIN_CODE_SPENT")
	}
	return refusalSentence(reason, message, "")
}

// providerRefusal: "" is null, say nothing.
func providerRefusal(reason, message string) string {
	if reason == "cancelled" {
		return ""
	}
	if message != "" {
		return message
	}
	if s, ok := providerRefusals[reason]; ok {
		return s
	}
	return refusalSentence(reason, "", "")
}

// problemSentence is problem.ts: what was attempted, then the thrown reason.
func problemSentence(doing string, err error) string {
	detail := "the app got no reason back"
	if err != nil && err.Error() != "" {
		detail = err.Error()
	}
	return cp("DOING."+doing) + ": " + detail
}

var initialsSplit = regexp.MustCompile(`[\s._-]+`)

func initialsOf(username, displayName string) string {
	source := displayName
	if source == "" {
		source = username
	}
	source = strings.TrimSpace(source)
	if source == "" {
		return "?"
	}
	var words []string
	for _, w := range initialsSplit.Split(source, -1) {
		if w != "" {
			words = append(words, w)
		}
	}
	var letters string
	if len(words) > 1 {
		letters = string([]rune(words[0])[0]) + string([]rune(words[1])[0])
	} else {
		r := []rune(source)
		letters = string(r[:min(2, len(r))])
	}
	return strings.ToUpper(letters)
}

// avatarTitle is avatarView's title.
func avatarTitle(username string, requests int) string {
	if username == "" {
		return cp("ACCOUNT_COPY.NO_ACCOUNT")
	}
	if requests <= 0 {
		return "@" + username
	}
	s := "s"
	if requests == 1 {
		s = ""
	}
	return fmt.Sprintf("@%s — %d request%s waiting", username, requests, s)
}

func addDeviceSentence(kind string) string {
	if kind == "mac" {
		return v3("d12.add-a-mac", nil)
	}
	return cp("ACCOUNT_COPY.ADD_A_PHONE")
}

func codeExpirySentence(expiresAt, now int64) string {
	if expiresAt <= now {
		return "That code has expired. Make another."
	}
	return "Good until " + time.UnixMilli(expiresAt).Format("15:04") + "."
}

var dotLocal = regexp.MustCompile(`(?i)\.local$`)

func deviceName(raw string) string {
	if s := strings.TrimSpace(dotLocal.ReplaceAllString(raw, "")); s != "" {
		return s
	}
	return raw
}

// lastSeen is ProfileSheet.tsx · ago.
func lastSeen(at, now int64) string {
	minutes := int(math.Max(0, math.Round(float64(now-at)/60000)))
	switch {
	case minutes < 2:
		return "now"
	case minutes < 60:
		return fmt.Sprintf("%dm", minutes)
	}
	hours := int(math.Round(float64(minutes) / 60))
	if hours < 48 {
		return fmt.Sprintf("%dh", hours)
	}
	return fmt.Sprintf("%dd", int(math.Round(float64(hours)/24)))
}

func registryMismatchSentence(signedInAt, pointedAt string) string {
	return "This Mac is signed in at " + signedInAt + "; the app is pointed at " + pointedAt + "."
}

func signInAgainSentence(reason string) string {
	if reason == "registry-moved" {
		return "Cookrew 0.6.0 moved its registry to api.cookrew.dev. Sign in again on this Mac."
	}
	return ""
}

// ── the field views (account-store.ts · claimView, signInView, registerView, migrateView) ──

type fieldView struct{ Tone, Tag, Note string }

func usernameField(raw, check string) fieldView {
	name := normaliseUsername(raw)
	if name == "" {
		return fieldView{"dim", "", cp("ACCOUNT_COPY.USERNAME_FREE")}
	}
	switch usernameProblem(name) {
	case "shape":
		return fieldView{"bad", "invalid", cp("ACCOUNT_COPY.USERNAME_INVALID")}
	case "reserved":
		return fieldView{"bad", "reserved", cp("ACCOUNT_COPY.USERNAME_RESERVED")}
	}
	switch check {
	case "free":
		return fieldView{"good", "free ✓", cp("ACCOUNT_COPY.USERNAME_FREE")}
	case "taken":
		return fieldView{"bad", "taken", takenSentence(name)}
	case "retired":
		return fieldView{"bad", "unavailable", v3("d9.crossing.retired", map[string]string{"handle": name})}
	case "unknown":
		return fieldView{"bad", "unknown", cp("ACCOUNT_COPY.REGISTRY_DOWN")}
	case "reserved":
		return fieldView{"bad", "reserved", cp("ACCOUNT_COPY.USERNAME_RESERVED")}
	case "invalid":
		return fieldView{"bad", "invalid", cp("ACCOUNT_COPY.USERNAME_INVALID")}
	}
	return fieldView{"dim", "checking…", cp("ACCOUNT_COPY.USERNAME_FREE")}
}

func passwordField(password string) fieldView {
	if password == "" {
		return fieldView{"dim", "", cp("ACCOUNT_COPY.PASSWORD_RULE")}
	}
	strength := passwordStrength(password)
	if strength == "weak" {
		return fieldView{"bad", "weak", cp("ACCOUNT_COPY.PASSWORD_WEAK")}
	}
	return fieldView{"good", strength, cp("ACCOUNT_COPY.PASSWORD_RULE")}
}

func confirmField(password, confirm string) fieldView {
	if confirm == "" {
		return fieldView{"dim", "", ""}
	}
	if confirm != password {
		return fieldView{"bad", "no match", cp("ACCOUNT_COPY.CONFIRM_MISMATCH")}
	}
	return fieldView{"good", "matches ✓", ""}
}

type paneView struct {
	Lede                        string
	Username, Password, Confirm fieldView
	Primary                     string
	CanGo, CrossesToSignIn      bool
}

func signInView(username, password, crossed string) paneView {
	name := normaliseUsername(username)
	problem := "ok"
	if name != "" {
		problem = usernameProblem(name)
	}
	field := fieldView{"dim", "", cp("ACCOUNT_COPY.SIGNIN_USERNAME_HINT")}
	switch {
	case problem == "shape":
		field = fieldView{"bad", "invalid", cp("ACCOUNT_COPY.USERNAME_INVALID")}
	case problem == "reserved":
		field = fieldView{"bad", "reserved", cp("ACCOUNT_COPY.USERNAME_RESERVED")}
	case crossed != "" && name != "":
		field = fieldView{"good", "yours?", crossed}
	}
	return paneView{
		Lede: cp("V3.d9.signin.lede"), Username: field,
		Password: fieldView{"dim", "", cp("ACCOUNT_COPY.SIGNIN_PASSWORD_HINT")},
		Primary:  "CONTINUE", CanGo: isValidUsername(name) && password != "",
	}
}

func registerView(username, check, password, confirm, crossed string) paneView {
	name := normaliseUsername(username)
	field := usernameField(username, check)
	if crossed != "" && check == "free" {
		field.Note = crossed
	}
	primary := "CREATE"
	if name != "" {
		primary = "CREATE @" + strings.ToUpper(name)
	}
	canClaim := check == "free" && isValidUsername(name) && jsLen(password) >= minPassword && confirm == password
	crosses := check == "taken" && isValidUsername(name)
	if crosses {
		primary = v3("d9.crossing.taken-primary", map[string]string{"handle": strings.ToUpper(name)})
	}
	return paneView{
		Lede: cp("V3.d9.create.lede"), Username: field, Password: passwordField(password), Confirm: confirmField(password, confirm),
		Primary: primary, CanGo: crosses || canClaim, CrossesToSignIn: crosses,
	}
}

func migrateView(password, confirm, handle string) paneView {
	return paneView{
		Lede: legacySentence(handle), Password: passwordField(password), Confirm: confirmField(password, confirm),
		Primary: "SET A PASSWORD", CanGo: jsLen(password) >= minPassword && confirm == password,
	}
}

// landing is account-store.ts · Landing: cross (to the other tab), stay or ladder.
type landing struct{ Kind, To, Sentence string }

const (
	signInTriesPerMinute = 5
	signInPauseMS        = 60_000
)

func crossingFor(state, username, reason, message, check string, wrongTries int) landing {
	name := normaliseUsername(username)
	if reason == "second_factor" {
		return landing{"ladder", "", joinLede(name)}
	}
	if state == "register" && reason == "taken" {
		return landing{"cross", "signin", takenSentence(name)}
	}
	if state == "signin" {
		if reason == "rate_limited" {
			return landing{"stay", "", pausedSentence(signInPauseMS)}
		}
		if reason == "bad_credentials" || reason == "session-expired" {
			if check == "free" {
				return landing{"cross", "register", v3("d9.crossing.unknown", map[string]string{"handle": name})}
			}
			if wrongTries == 0 {
				wrongTries = 1
			}
			if left := signInTriesPerMinute - wrongTries; left > 0 {
				return landing{"stay", "", wrongPasswordSentence(left)}
			}
			return landing{"stay", "", pausedSentence(signInPauseMS)}
		}
	}
	return landing{"stay", "", refusalSentence(reason, message, name)}
}

// handleView is provider-store.ts · handleView.
func handleView(value, check string) (canGo bool, note, tone string) {
	switch {
	case usernameProblem(value) == "reserved":
		return false, "That prefix is reserved. Pick another name.", "bad"
	case usernameProblem(value) == "shape" || check == "invalid":
		return false, "Lowercase letters, digits and dashes, up to 32 of them.", "bad"
	case check == "taken":
		return false, "@" + value + " is taken. Pick another name.", "bad"
	case check == "retired":
		return false, v3("d9.crossing.retired", map[string]string{"handle": value}), "bad"
	case check == "free":
		return true, "@" + value + " is free.", "good"
	case check == "unknown":
		return true, "cookrew.dev did not say. It will decide when you press.", "dim"
	}
	return false, "Checking…", "dim"
}

// ── seats (shared/seats.ts, SeatsTab.tsx) ──

func jsDate(ms int64) string { return time.UnixMilli(ms).Format("1/2/2006") }

func seatSentence(seat accountSeat) string {
	if seat.Source == "bought" {
		return "bought a seat " + jsDate(seat.CreatedAt)
	}
	by := seat.By
	if by == "" {
		by = "the owner"
	}
	return "granted by @" + by + " " + jsDate(seat.CreatedAt)
}

func activeSeats(seats []accountSeat) []accountSeat {
	var out []accountSeat
	for _, s := range seats {
		if s.EndedAt == nil {
			out = append(out, s)
		}
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].CreatedAt < out[j].CreatedAt })
	return out
}

func servingLine(row accountServing) string {
	price := "free"
	if row.Access == "paid" {
		p := row.PriceUSD
		if p == "" {
			p = "0"
		}
		price = "paid $" + p
	}
	n := len(activeSeats(row.Seats))
	unit := "seats"
	if n == 1 {
		unit = "seat"
	}
	return fmt.Sprintf("%s · %s · %d %s taken", row.Title, price, n, unit)
}

func heldLine(seat accountSeat) string { return seat.Team + " · " + seatSentence(seat) }

func seatRefusal(reason, message, subject string) string {
	switch reason {
	case "not_found":
		return "Nobody has claimed @" + subject + ". Check the spelling — a seat goes to a person, not a name."
	case "already_seated":
		return "@" + subject + " already has a seat here."
	}
	return refusalSentence(reason, message, subject)
}

// ── the queue (shared/account-requests.ts) ──

func startedAgo(ms int64) string {
	seconds := int(math.Max(0, math.Round(float64(ms)/1000)))
	if seconds < 90 {
		return plural(seconds, "second")
	}
	minutes := int(math.Round(float64(seconds) / 60))
	if minutes < 90 {
		return plural(minutes, "minute")
	}
	return plural(int(math.Round(float64(minutes)/60)), "hour")
}

func rowInitials(subject string) string {
	trimmed := strings.TrimSpace(subject)
	person := strings.HasPrefix(trimmed, "@")
	clean := strings.TrimPrefix(trimmed, "@")
	if clean == "" {
		return "??"
	}
	if words := strings.Fields(clean); len(words) >= 2 {
		return strings.ToUpper(string([]rune(words[0])[0]) + string([]rune(words[1])[0]))
	}
	r := []rune(clean)
	two := string(r[:min(2, len(r))])
	if person || len(r) == 1 {
		return strings.ToUpper(two)
	}
	return two
}

type requestRow struct {
	ID, Initials, Lead, Detail, MatchLabel, Chip string
	Waiting                                      bool
}

func joinDetail(clauses ...string) string {
	var out []string
	for _, c := range clauses {
		if c != "" {
			out = append(out, c)
		}
	}
	return strings.Join(out, " · ")
}

const keepAnsweredMS = 7 * 24 * 60 * 60 * 1000

func queueRows(q accountQueue, username string, now int64) []requestRow {
	pending := append([]accountPending{}, q.Pending...)
	sort.SliceStable(pending, func(i, j int) bool { return pending[i].At > pending[j].At })
	var rows []requestRow
	for _, p := range pending {
		ago := startedAgo(max(0, now-p.At)) + " ago"
		rows = append(rows, requestRow{
			ID: p.ID, Initials: rowInitials(p.Device), Waiting: true,
			Lead:       v3("d11.join-lead", map[string]string{"device": p.Device, "handle": username}),
			Detail:     joinDetail(cp("REQUEST_COPY.JOIN_KIND"), p.Address, ago),
			MatchLabel: v3("d11.join-row", nil),
		})
	}
	var answered []accountAnswered
	for _, a := range q.Answered {
		if now-a.At < keepAnsweredMS {
			answered = append(answered, a)
		}
	}
	sort.SliceStable(answered, func(i, j int) bool { return answered[i].At > answered[j].At })
	for _, a := range answered {
		ago := startedAgo(max(0, now-a.At)) + " ago"
		row := requestRow{ID: a.ID, Initials: rowInitials(a.Subject)}
		vars := map[string]string{"device": a.Subject, "handle": username}
		if a.Outcome == "joined" {
			row.Lead, row.Detail, row.Chip = v3("d11.join-done", vars), joinDetail(cp("REQUEST_COPY.OVER_APPROVED"), ago), cp("REQUEST_COPY.CHIP_DONE")
		} else {
			row.Lead, row.Detail, row.Chip = v3("d11.denied", vars), joinDetail(cp("REQUEST_COPY.OVER_DENIED"), ago), cp("REQUEST_COPY.CHIP_NOT_ME")
		}
		rows = append(rows, row)
	}
	return rows
}

func badMatchNote(left int, message string) string {
	rope := strings.ReplaceAll(cp("REQUEST_COPY.TRIES_LEFT"), "{n}", fmt.Sprint(left))
	if left <= 0 {
		rope = cp("REQUEST_COPY.TRIES_NONE")
	} else if left == 1 {
		rope = cp("REQUEST_COPY.TRIES_ONE")
	}
	if message == "" {
		return rope
	}
	return message + " " + rope
}

// normaliseJoinCode is shared/join-code.ts: XXXX-XXXX, or "" for what cannot be a code.
var joinCodeShape = regexp.MustCompile(`^([2-9A-HJ-NP-Z]{4})-?([2-9A-HJ-NP-Z]{4})$`)
var joinCodeSpace = regexp.MustCompile(`[\s·]+`)

func normaliseJoinCode(raw string) string {
	m := joinCodeShape.FindStringSubmatch(joinCodeSpace.ReplaceAllString(strings.ToUpper(strings.TrimSpace(raw)), ""))
	if m == nil {
		return ""
	}
	return m[1] + "-" + m[2]
}

var matchShape = regexp.MustCompile(`^[1-9][0-9]$`)

func isMatchComplete(v string) bool { return matchShape.MatchString(strings.TrimSpace(v)) }
