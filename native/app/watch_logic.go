package app

import (
	_ "embed"
	"encoding/json"
	"fmt"
	"math"
	"runtime"
	"sort"
	"strings"
	"sync"
	"unicode/utf16"

	"golang.org/x/text/cases"
	"golang.org/x/text/collate"
	"golang.org/x/text/language"
)

// M13's words and rules, ported from:
//
//	watch-code.ts                    inviteRefusal, watchClaimed, spacedCode, typedAddress, timeLeft
//	WatchSealWords.tsx               the confirm's note
//	SealPeerWords.tsx                BLOCKED_PARTLY, answerFailed, the short device id
//	SealedOnlyRow.tsx                SEALED_ONLY label
//	sandbox-share/share-client.ts    sandboxDevicesOf, SHARE_COPY, refusalOf
//	sandbox-share/SandboxChangesPanel.tsx  count, applyWords
//	sandbox-share/SandboxShareSheet.tsx    the start's options
//
// watch_oracle_test.go runs every one of them against the TypeScript
// (parity/oracle/watch.mjs) on random input with İ, CJK and emoji.

// watchCodeView is WatchCode: six digits as the Mac mints them.
type watchCodeView struct {
	Code      string          `json:"code"`
	ExpiresAt float64         `json:"expiresAt"`
	Bases     []watchCodeBase `json:"bases"`
	Claims    float64         `json:"claims"`
}

type watchCodeBase struct {
	Kind string `json:"kind"`
	URL  string `json:"url"`
}

// watchStateView is WatchState: what the sheet asks for.
type watchStateView struct {
	Paired   bool    `json:"paired"`
	DeviceID *string `json:"deviceId,omitempty"`
	Pending  *struct {
		ExpiresAt float64 `json:"expiresAt"`
	} `json:"pending"`
	Account  string  `json:"account"`
	Sealed   bool    `json:"sealed"`
	Claims   float64 `json:"claims"`
	Platform string  `json:"platform,omitempty"`
}

// watchInviteView is WatchInvite: the account's join code, or why not.
type watchInviteView struct {
	OK        bool    `json:"ok"`
	Code      string  `json:"code"`
	ExpiresAt float64 `json:"expiresAt"`
	Claims    float64 `json:"claims"`
	Reason    string  `json:"reason"`
	Message   *string `json:"message"`
}

var watchRefusals = map[string]string{
	"bad_credentials":          "That password isn't right.",
	"rate_limited":             "Too many tries. Wait a little, then try again.",
	"provider_required":        "Your account has no password, so this has to be done on the Mac.",
	"password_change_required": "Change your password first.",
	"not_sealed":               "This page isn't encrypted, so it can't take your password. Use the Mac, or open Cookrew over https.",
	"no_account":               "Sign in on this Mac first.",
	"locked":                   "Unlock this Mac first.",
}

// inviteRefusal is a refusal in words a person can act on, naming the machine.
// message nil is undefined; platform "" is undefined.
func inviteRefusal(reason string, message *string, platform string) string {
	sentence, ok := watchRefusals[reason]
	if !ok {
		if message != nil {
			return *message
		}
		return "That didn't work. Try again."
	}
	return machineCopy(sentence, platform)
}

// watchClaimed: did the watch arrive? Counted, so a code run out is not a claim.
func watchClaimed(state watchStateView, seen, expiresAt, now float64) bool {
	return state.Claims > seen && now < expiresAt
}

// spacedCode is "482 193": two halves (UTF-16 slices, as the TS cuts them).
func spacedCode(code string) string {
	u := u16Of(code)
	return u.slice(0, min(3, len(u))) + " " + u.slice(min(3, len(u)), len(u))
}

// watchAddress is typedAddress: the address to type on the watch: host and any port, no
// scheme. has is false where there is no base; threw where `new URL` throws.
func watchAddress(bases []watchCodeBase) (address string, has, threw bool) {
	var base *watchCodeBase
	for _, kind := range []string{"lan", "tailnet"} {
		for i := range bases {
			if bases[i].Kind == kind {
				base = &bases[i]
				break
			}
		}
		if base != nil {
			break
		}
	}
	if base == nil && len(bases) > 0 {
		base = &bases[0]
	}
	if base == nil {
		return "", false, false
	}
	// `new URL` keeps a host past its credentials: pairingURL drops them as the standard does.
	u, ok := pairingURL(base.URL)
	if !ok {
		return "", false, true
	}
	if u.port == "8639" {
		return u.hostname, true, false
	}
	return u.host(), true, false
}

// timeLeft is "4:59", the time a code has left; ok false once it has none.
func timeLeft(expiresAt, now float64) (string, bool) {
	seconds := math.Ceil((expiresAt - now) / 1000)
	if !(seconds > 0) {
		return "", false
	}
	rest := jsNum(math.Mod(seconds, 60))
	if len(rest) < 2 {
		rest = strings.Repeat("0", 2-len(rest)) + rest
	}
	return jsNum(math.Floor(seconds/60)) + ":" + rest, true
}

// hostPlatformOf is machine-words.ts · hostPlatform: the desktop's own
// process.platform; "" on a page (the console), which is told by the machine.
func hostPlatformOf(remote bool) string {
	if remote || runtime.GOOS == "js" {
		return ""
	}
	switch runtime.GOOS {
	case "windows":
		return "win32"
	}
	return runtime.GOOS
}

// ---- the six words

const watchKeyChanged = "The watch’s key changed since these words. Compare the new words."

// pendingWatchKey is PendingWatchKey: a watch's key waiting for its words.
type pendingWatchKey struct {
	DeviceID string   `json:"deviceId"`
	X        string   `json:"x"`
	Words    []string `json:"words"`
}

// waitingPeer is WaitingPeer: another of the account's desktops.
type waitingPeer struct {
	DeviceID string   `json:"deviceId"`
	Mine     []string `json:"mine"`
	Theirs   []string `json:"theirs"`
}

const blockedPartly = "That computer was cut off, but its block could not be saved in full here. If its words show again, answer again; otherwise quit and reopen Cookrew to finish blocking it."

// peerAnswerFailed is answerFailed: NOT THE SAME says true only when every part was written.
func peerAnswerFailed(answer string, said json.RawMessage) bool {
	return answer == "not-same" && strings.TrimSpace(string(said)) != "true"
}

// peerShortID is deviceId.slice(0, 8).
func peerShortID(id string) string {
	u := u16Of(id)
	return u.slice(0, min(8, len(u)))
}

// peerIntro is the sheet's first sentence.
func peerIntro(id string) string {
	return "This computer just connected to another one on your account (" + peerShortID(id) + "). The other computer shows this same sheet. Check across the two screens:"
}

// ---- share into a sandbox

// sandboxDevice is SandboxDevice: one of the account's sandboxes.
type sandboxDevice struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Online bool   `json:"online"`
}

var shareCollator = collate.New(language.Und)

// emojiOrder is the pictographs past U+1F000 in ICU's order (localeCompare),
// written by parity/oracle/watch.mjs --write.
//
//go:embed emoji-order.json
var emojiOrderJSON []byte

var emojiRank = sync.OnceValue(func() map[rune]int {
	var pairs [][2]int
	_ = json.Unmarshal(emojiOrderJSON, &pairs)
	ranks := make(map[rune]int, len(pairs))
	for _, p := range pairs {
		ranks[rune(p[0])] = p[1]
	}
	return ranks
})

// collateKeyed is a name as x/text's tables (CLDR 23, Unicode 6.2) can weigh
// it like ICU's localeCompare: a pictograph stands in as 😀 (Unicode 6.1),
// which both put among the symbols after punctuation and before digits,
// followed by its rank in ICU's own order, so two pictographs compare as ICU
// compares them.
func collateKeyed(s string) string {
	ranks := emojiRank()
	var b strings.Builder
	for _, r := range s {
		if rank, ok := ranks[r]; ok {
			b.WriteRune(0x1F600)
			b.WriteString(fmt.Sprintf("%04d", rank))
			continue
		}
		b.WriteRune(r)
	}
	return b.String()
}

// sandboxDevicesOf is the account's sandbox devices, by name: never this machine.
func sandboxDevicesOf(machines []AccountMachine) []sandboxDevice {
	out := []sandboxDevice{}
	for _, m := range machines {
		if m.Sandbox != nil && !m.Current {
			out = append(out, sandboxDevice{ID: m.ID, Name: m.Name, Online: m.Online})
		}
	}
	sort.SliceStable(out, func(i, j int) bool {
		return shareCollator.CompareString(collateKeyed(out[i].Name), collateKeyed(out[j].Name)) < 0
	})
	return out
}

// shareCopy is SHARE_COPY.
var shareCopy = map[string]string{
	"lede":       "Its tracked files go to the sandbox (never untracked or ignored ones, so .env stays here), with a Claude Code agent on them. Its changes come back as a patch you review here first.",
	"loading":    "Looking for sandbox devices…",
	"none":       "No sandbox devices on your account. Make one under Devices → Sandboxes.",
	"unreadable": "Your devices could not be read just now.",
	"task":       "First task for the agent (optional)",
	"share":      "SHARE",
	"again":      "SHARE AGAIN",
	"sharing":    "SHARING…",
	"changes":    "CHANGES",
	"offline":    "offline",
	"replace":    "REPLACE",
	"close":      "CLOSE",
	"failed":     "That did not work. Try again.",
}

// shareHead is SHARE_COPY.head(name).toUpperCase().
func shareHead(name string) string { return jsUpperCase(`"` + name + `" in a sandbox`) }

// jsUpperCase is String.prototype.toUpperCase: full case mapping (ß → SS).
func jsUpperCase(s string) string { return cases.Upper(language.Und).String(s) }

func shareNoun(n float64, one, many string) string {
	if n == 1 {
		return one
	}
	return many
}

// shareShared is SHARE_COPY.shared.
func shareShared(dir string, files, skipped float64) string {
	s := "Shared " + jsNum(files) + " " + shareNoun(files, "file", "files") + " into " + dir + "."
	if skipped > 0 {
		s += " " + jsNum(skipped) + " " + shareNoun(skipped, "link", "links") + " left out."
	}
	return s
}

// shareRefusal is refusalOf: an answer's why, else the fallback.
func shareRefusal(answer json.RawMessage) string {
	var row map[string]json.RawMessage
	if json.Unmarshal(answer, &row) != nil || row == nil {
		return shareCopy["failed"]
	}
	var why string
	if raw, ok := row["why"]; ok && json.Unmarshal(raw, &why) == nil && why != "" {
		return why
	}
	return shareCopy["failed"]
}

// shareTaskMax is shared/sandbox.ts · SANDBOX_TASK_MAX (the input's maxLength, in UTF-16 units).
const shareTaskMax = 4000

func clipUTF16(s string, n int) string {
	u := utf16.Encode([]rune(s))
	if len(u) <= n {
		return s
	}
	return string(utf16.Decode(u[:n]))
}

// shareOptions is the start's options: the task trimmed, replace when asked.
func shareOptions(task string, replace bool) map[string]any {
	out := map[string]any{}
	if t := jsTrim(task); t != "" {
		out["task"] = t
	}
	if replace {
		out["replace"] = true
	}
	return out
}

// shareRecord is ShareRecordView.
type shareRecord struct {
	DeviceID  string   `json:"deviceId"`
	Slug      string   `json:"slug"`
	Dir       string   `json:"dir"`
	SharedAt  float64  `json:"sharedAt"`
	AppliedAt *float64 `json:"appliedAt"`
}

// sharedTo is the devices shared from here, lower-cased as the sheet keys them.
func sharedTo(records []shareRecord) map[string]bool {
	out := map[string]bool{}
	for _, r := range records {
		out[strings.ToLower(r.DeviceID)] = true
	}
	return out
}

// shareFileRow is one row of the review's file list.
type shareFileRow struct {
	Path string   `json:"path"`
	Adds *float64 `json:"adds"`
	Dels *float64 `json:"dels"`
}

// shareReview is ShareReview.
type shareReview struct {
	ReviewID    string         `json:"reviewId"`
	Files       []shareFileRow `json:"files"`
	Text        string         `json:"text"`
	Cut         bool           `json:"cut"`
	BaseChanged bool           `json:"baseChanged"`
}

// shareApplied is ShareApplyAnswer.
type shareApplied struct {
	OK        bool     `json:"ok"`
	How       string   `json:"how"`
	Files     float64  `json:"files"`
	Why       string   `json:"why"`
	Conflicts []string `json:"conflicts"`
}

// shareCount is count(): a binary file's null is "bin".
func shareCount(v *float64, sign string) string {
	if v == nil {
		return "bin"
	}
	return sign + jsNum(*v)
}

// shareApplyWords is applyWords.
func shareApplyWords(r shareApplied) string {
	if !r.OK {
		return r.Why
	}
	s := "Applied to " + jsNum(r.Files) + " " + shareNoun(r.Files, "file", "files")
	if r.How == "3way" {
		s += ", merged with your changes"
	}
	return s + ". Nothing was committed: review it in git."
}

// shareReviewOf reads share:patch's answer: a review, or the refusal's sentence.
func shareReviewOf(raw json.RawMessage) (*shareReview, string) {
	var head struct {
		OK       bool    `json:"ok"`
		ReviewID *string `json:"reviewId"`
	}
	if json.Unmarshal(raw, &head) == nil && head.OK && head.ReviewID != nil {
		var r shareReview
		if json.Unmarshal(raw, &r) == nil {
			return &r, ""
		}
	}
	return nil, shareRefusal(raw)
}

// shareApplyOf reads share:apply's answer ({reason} is the window's gate: its why).
func shareApplyOf(raw json.RawMessage) shareApplied {
	var row map[string]json.RawMessage
	if json.Unmarshal(raw, &row) == nil && row != nil {
		if _, gate := row["reason"]; gate {
			return shareApplied{Why: shareRefusal(raw)}
		}
	}
	var r shareApplied
	if json.Unmarshal(raw, &r) != nil {
		return shareApplied{Why: shareCopy["failed"]}
	}
	return r
}

// shareStartOf reads share:start's answer: the line to say, whether it is bad,
// whether the sandbox already has a copy (REPLACE next), and whether it shared.
func shareStartOf(raw json.RawMessage) (text string, bad, exists, ok bool) {
	var a struct {
		OK      bool    `json:"ok"`
		Dir     *string `json:"dir"`
		Files   float64 `json:"files"`
		Skipped float64 `json:"skipped"`
		Exists  bool    `json:"exists"`
	}
	if json.Unmarshal(raw, &a) != nil {
		return shareCopy["failed"], true, false, false
	}
	if a.OK && a.Dir != nil {
		return shareShared(*a.Dir, a.Files, a.Skipped), false, false, true
	}
	return shareRefusal(raw), !a.Exists, a.Exists, false
}
