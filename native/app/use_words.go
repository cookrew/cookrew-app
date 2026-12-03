package app

import (
	"math"
	"regexp"
	"sort"
	"strconv"
	"strings"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// Where a machine's screen stands, and what to do next (shared/remote-access.ts),
// in the words of shared/machine-words.ts. Checked against the renderer's own
// by parity/oracle/use.mjs (use_oracle_test.go).

// machineWord is machine-words.ts · machineWord.
func machineWord(platform string) string {
	switch platform {
	case "darwin":
		return "Mac"
	case "win32":
		return "PC"
	}
	return "machine"
}

var (
	wordMac = regexp.MustCompile(`\bMac\b`)
	wordMAC = regexp.MustCompile(`\bMAC\b`)
)

// machineCopy is machine-words.ts · machineCopy: "" is an unknown platform,
// said as for a Mac. This client names no other registry (hostRegistry()).
func machineCopy(sentence, platform string) string {
	if platform == "" || platform == "darwin" {
		return sentence
	}
	word := machineWord(platform)
	return wordMAC.ReplaceAllLiteralString(wordMac.ReplaceAllLiteralString(sentence, word), strings.ToUpper(word))
}

// jsRound, jsNum, hourMs and dayMs are route.go's and ink.go's.
const minuteMs = 60_000.0

// lastSeenWords is remote-access.ts · lastSeenWords.
func lastSeenWords(at *float64, now float64) string {
	if at == nil {
		return "not seen yet from here"
	}
	ago := math.Max(0, now-*at)
	switch {
	case ago < minuteMs:
		return "last seen just now"
	case ago < hourMs:
		return "last seen " + jsNum(jsRound(ago/minuteMs)) + " min ago"
	case ago < 2*dayMs:
		return "last seen " + jsNum(jsRound(ago/hourMs)) + " h ago"
	}
	return "last seen " + jsNum(jsRound(ago/dayMs)) + " days ago"
}

type remoteConfirm struct {
	Title    string `json:"title"`
	Sentence string `json:"sentence"`
	Yes      string `json:"yes"`
}

type remoteAction struct {
	ID      string         `json:"id"`
	Label   string         `json:"label"`
	Confirm *remoteConfirm `json:"confirm,omitempty"`
}

type remoteViewWords struct {
	Title         string         `json:"title"`
	Sentence      string         `json:"sentence"`
	Next          *string        `json:"next"`
	Actions       []remoteAction `json:"actions"`
	NeedsYouThere bool           `json:"needsYouThere"`
	Note          *string        `json:"note"`
}

const (
	screenPane        = "System Settings › Privacy & Security › Screen & System Audio Recording"
	accessibilityPane = "System Settings › Privacy & Security › Accessibility"
	xdotoolInstall    = "sudo apt install -y xdotool"
	linuxNoXdotool    = "xdotool is not installed, so nothing can click or type on this machine: install it with " + xdotoolInstall
	// windowsNoHand is remote-access.ts · WINDOWS_NO_HAND: a PC's hand is the app's own.
	windowsNoHand = "The Cookrew app on this PC is not answering, so nothing can click or type here: open Cookrew on the PC"
	// unlockNotSetUp is remote-access.ts · UNLOCK_NOT_SET_UP.
	unlockNotSetUp = "This browser cannot unlock this Mac yet if it locks."
)

func buildName(b source.RemoteBuild) string {
	if b.SourceBuild {
		return "this source build"
	}
	return "Cookrew"
}

func listedWords(b source.RemoteBuild) string {
	if b.StartedFrom == nil || *b.StartedFrom == "" {
		return ""
	}
	f := *b.StartedFrom
	return " macOS lists " + buildName(b) + " under " + f + ", which started it, so the switch covers everything started from " + f + "."
}

// restartConfirm is remote-access.ts · restartConfirm (restartSentence is agentsLine).
func restartConfirm(b source.RemoteBuild, where string) remoteConfirm {
	away := ""
	if where == "away" {
		away = " You lose this view for about a minute, and remote control goes off until someone at the Mac turns it on again."
	}
	return remoteConfirm{Title: "Restart Cookrew?", Sentence: restartSentence(b) + away, Yes: "Restart Cookrew"}
}

var (
	actCheck      = remoteAction{ID: "check-again", Label: "Check again"}
	actSetUpUnlck = remoteAction{ID: "set-up-unlock", Label: "Set up unlock"}
)

func settingsJump(id, where string) remoteAction {
	if where == "here" {
		return remoteAction{ID: id, Label: "Open System Settings"}
	}
	return remoteAction{ID: id, Label: "Open it on the Mac for later"}
}

var remoteNext = map[string]string{
	"needs-screen-recording": "After that, Screen Recording is off too.",
	"needs-restart":          "After that, Cookrew needs a restart to finish turning on Screen Recording.",
}

// lowerFirst is s.charAt(0).toLowerCase() + s.slice(1), for the sentences
// here, which all open on an ASCII letter.
func lowerFirst(s string) string {
	if s == "" {
		return s
	}
	return strings.ToLower(s[:1]) + s[1:]
}

func permissionView(st *source.RemoteState, where, title, jump, sentence string) remoteViewWords {
	away := where == "away"
	var note *string
	if jump == "open-screen-settings" && !away {
		note = ptr("Already on there? macOS applies it when " + buildName(st.Build) + " next starts.")
	}
	if st.Waiting {
		note = ptr("System Settings is open on the Mac. Cookrew will tell you here when it is ready.")
	}
	if away {
		sentence = "This needs you at the Mac: " + lowerFirst(sentence)
	}
	return remoteViewWords{Title: title, Sentence: sentence, Actions: []remoteAction{settingsJump(jump, where), actCheck}, NeedsYouThere: away, Note: note}
}

func restartView(st *source.RemoteState, where string) remoteViewWords {
	name, title := buildName(st.Build), "Restart to finish"
	if st.Build.Restart == "self" {
		c := restartConfirm(st.Build, where)
		restart := remoteAction{ID: "restart", Label: "Restart Cookrew", Confirm: &c}
		return remoteViewWords{Title: title, Sentence: "Screen Recording is on, and macOS applies it when " + name + " next starts.", Actions: []remoteAction{restart, actCheck}}
	}
	byHand := "Screen Recording is on, but " + name + " cannot restart itself: stop it in its terminal and run npm run dev again."
	if where == "away" {
		return remoteViewWords{Title: title, Sentence: "This needs you at the Mac: " + lowerFirst(byHand), Actions: []remoteAction{actCheck}, NeedsYouThere: true}
	}
	return remoteViewWords{Title: title, Sentence: byHand, Actions: []remoteAction{actCheck}}
}

func orStr(p *string, or string) string {
	if p != nil {
		return *p
	}
	return or
}

func stateView(st *source.RemoteState, where string, now float64, reach string) remoteViewWords {
	seen := ""
	if st.LastSeenAt != nil {
		seen = " (" + lastSeenWords(st.LastSeenAt, now) + ")"
	}
	plain := func(title, sentence string, needs bool, actions ...remoteAction) remoteViewWords {
		return remoteViewWords{Title: title, Sentence: sentence, Actions: actions, NeedsYouThere: needs}
	}
	name := st.Build.SettingsName
	switch st.ID {
	case "ready":
		return plain("Ready", "The screen of this Mac can be shared.", false)
	case "locked":
		if where == "away" && st.Platform == "darwin" {
			if reach == "unpaired" {
				return plain("This Mac is locked", "This browser is not set up to unlock it yet. Set it up from here: a device that can already unlock this Mac approves it, or someone at the Mac does"+seen+".", false, actSetUpUnlck, actCheck)
			}
			return plain("This Mac is locked", "Unlock it from here with its password, and the picture comes back by itself"+seen+".", false, remoteAction{ID: "unlock", Label: "Unlock"}, actCheck)
		}
		return plain("This Mac is locked", "It needs someone at the Mac to unlock it, and the picture comes back by itself"+seen+".", true, actCheck)
	case "needs-screen-recording":
		return permissionView(st, where, "Screen Recording is off", "open-screen-settings", "Turn on "+name+" in "+screenPane+"."+listedWords(st.Build))
	case "needs-accessibility":
		if st.Platform == "linux" {
			return plain("xdotool is missing", orStr(st.Detail, linuxNoXdotool), where == "away", actCheck)
		}
		// A PC has no Settings page to send anyone to either: its hand is the app's.
		if st.Platform == "win32" {
			return plain("Cannot click or type here", orStr(st.Detail, windowsNoHand), where == "away", actCheck)
		}
		return permissionView(st, where, "Accessibility is off", "open-accessibility-settings", "Turn on "+name+" in "+accessibilityPane+" to control this Mac."+listedWords(st.Build))
	case "needs-restart":
		return restartView(st, where)
	case "display-asleep":
		if where == "away" {
			return plain("The display is asleep", "Nothing can be seen until it wakes"+seen+".", false, remoteAction{ID: "wake-display", Label: "Wake the display"}, actCheck)
		}
		return plain("The display is asleep", "Nothing can be seen until it wakes"+seen+".", false, actCheck)
	case "unreachable":
		return plain("Cannot reach this Mac", "It may be asleep or off the network"+seen+".", false, actCheck)
	case "window-closed":
		return plain("The window closed", orStr(st.Detail, "The window this card showed has closed."), false,
			remoteAction{ID: "show-the-screen", Label: "Show the screen"}, remoteAction{ID: "pick-another", Label: "Pick another window"})
	case "unsupported":
		return plain("Cannot share this screen", orStr(st.Detail, "This machine has no way to share its screen yet."), false)
	case "stopped":
		minutes := 0.0
		if st.Until != nil {
			minutes = math.Max(1, jsRound((*st.Until-now)/minuteMs))
		}
		return plain("Stopped at the Mac", "Someone at the Mac ended this session; it can be opened again in "+jsNum(minutes)+" min.", true)
	}
	return remoteViewWords{}
}

// remoteView is remote-access.ts · remoteView. reach is "ready" or "unpaired".
func remoteView(st *source.RemoteState, where string, now float64, reach string) remoteViewWords {
	v := stateView(st, where, now, reach)
	word := func(s string) string { return machineCopy(s, st.Platform) }
	v.Title, v.Sentence = word(v.Title), word(v.Sentence)
	if st.Then != nil {
		if n, ok := remoteNext[*st.Then]; ok {
			v.Next = ptr(word(n))
		}
	}
	if v.Note != nil {
		v.Note = ptr(word(*v.Note))
	}
	if v.Actions == nil {
		v.Actions = []remoteAction{}
	}
	return v
}

// ---- who is on this machine (RemoteHostView)

type remoteSessionRow struct {
	Key      string  `json:"key"`
	Who      string  `json:"who"`
	Card     string  `json:"card"`
	CardName string  `json:"cardName"`
	Mode     string  `json:"mode"` // watching controlling
	Since    float64 `json:"since"`
}

type remoteHostView struct {
	Rows     []remoteSessionRow `json:"rows"`
	Awake    bool               `json:"awake"`
	SwitchOn *bool              `json:"switchOn,omitempty"`
}

type hostWordsOut struct {
	Line  string   `json:"line"`
	Short string   `json:"short"`
	Rows  []string `json:"rows"`
	Awake *string  `json:"awake"`
}

func rowLine(r remoteSessionRow) string { return r.Who + " is " + r.Mode + " " + r.CardName }

// hostWords is remote-access.ts · hostWords: control first.
func hostWords(view remoteHostView, platform string) *hostWordsOut {
	rows := append([]remoteSessionRow(nil), view.Rows...)
	sort.SliceStable(rows, func(i, j int) bool { return rows[i].Mode == "controlling" && rows[j].Mode != "controlling" })
	if len(rows) == 0 {
		return nil
	}
	out := &hostWordsOut{Line: rowLine(rows[0]), Short: rows[0].Who, Rows: []string{}}
	if more := len(rows) - 1; more > 0 {
		out.Line += ", and " + strconv.Itoa(more) + " more"
	}
	for _, r := range rows {
		out.Rows = append(out.Rows, rowLine(r))
	}
	if view.Awake {
		out.Awake = ptr(machineCopy("Keeping this Mac awake while it is watched", platform))
	}
	return out
}
