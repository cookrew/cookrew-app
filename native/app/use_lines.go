package app

import (
	"strings"
	"unicode/utf16"
)

// What each use/ view says, in order, as lines: the view draws them and
// use_oracle_test.go holds them against the renderer's own markup.

type uline struct {
	Text string
	Role string // title body words note said error button primary link
	Act  string // a button's action id
}

func lineTexts(ls []uline) []string {
	out := make([]string, 0, len(ls))
	for _, l := range ls {
		if t := strings.TrimSpace(l.Text); t != "" {
			out = append(out, t)
		}
	}
	return out
}

// barLines is RemoteBarView: the row (with its long and short labels, both,
// as the markup carries them) or the pill.
type barProps struct {
	Model       barModel
	Place       string // row pill
	Connection  string
	Error       string
	Notice      string
	Zoomed      bool
	SetUpButton bool
	Band        bool
}

func barLines(p barProps) []uline {
	m := p.Model
	var ls []uline
	add := func(text, role, act string) { ls = append(ls, uline{text, role, act}) }
	if p.Place == "pill" {
		switch {
		case p.Error != "":
			add(p.Error, "error", "")
		case p.Notice != "":
			add(p.Notice, "note", "")
		default:
			add(m.PillState, "body", "")
		}
		if m.CanTake {
			add("Take", "primary", "take")
		}
		if m.Mine {
			add("Give", "button", "give")
		}
		if m.SetUp && p.SetUpButton {
			add("Set up", "button", "set-up-unlock")
		}
		if p.Zoomed {
			add("Fit", "button", "fit")
		}
		add("End", "button", "end")
		return ls
	}
	add(connectionWords[p.Connection], "link", "")
	switch {
	case p.Error != "":
		add(p.Error, "error", "")
	case p.Notice != "":
		add(p.Notice, "note", "")
	case m.Mine:
		add(m.Line, "body", "")
		add(m.Minutes+" min left", "short", "")
	default:
		add(m.Line, "body", "")
	}
	if m.CanTake {
		add("Take control", "primary", "take")
		add("Take", "short", "take")
	}
	if m.Mine {
		add("Give back", "button", "give")
		add("Give", "short", "give")
	}
	if p.Zoomed {
		add("Fit", "button", "fit")
	}
	add("End session", "button", "end")
	add("End", "short", "end")
	if m.Hint != "" {
		add(m.Hint, "note", "")
		if m.SetUp && p.SetUpButton {
			add("Set up", "link", "set-up-unlock")
		}
	}
	if m.Awake != "" {
		add(m.Awake, "note", "")
	}
	return ls
}

// panelLines is RemotePanel.
func panelLines(v remoteViewWords, said string) []uline {
	ls := []uline{{v.Title, "title", ""}, {v.Sentence, "body", ""}}
	if v.Next != nil {
		ls = append(ls, uline{*v.Next, "note", ""})
	}
	if v.Note != nil {
		ls = append(ls, uline{*v.Note, "note", ""})
	}
	for i, a := range v.Actions {
		role := "button"
		if i == 0 {
			role = "primary"
		}
		ls = append(ls, uline{a.Label, role, a.ID})
	}
	if said != "" {
		ls = append(ls, uline{said, "said", ""})
	}
	return ls
}

func confirmLines(c remoteConfirm) []uline {
	return []uline{{c.Title, "title", ""}, {c.Sentence, "body", ""}, {c.Yes, "primary", "yes"}, {"Cancel", "button", "no"}}
}

func hostBannerLines(w *hostWordsOut) []uline {
	ls := []uline{{w.Line, "title", ""}}
	if w.Awake != nil {
		ls = append(ls, uline{*w.Awake, "note", ""})
	}
	return append(ls, uline{"Stop", "button", "stop"})
}

func goneLines(err string) []uline {
	ls := []uline{{"Show the screen", "button", "show-the-screen"}, {"Pick another window", "button", "pick-another"}}
	if err != "" {
		ls = append(ls, uline{err, "error", ""})
	}
	return ls
}

// ---- the picker's sheet (SourceSheet.tsx)

type sourceSheetProps struct {
	Load          sourceLoad
	Tab           string
	Replacing     bool
	PhoneScreen   bool
	Error         string
	RemoteDesktop bool
	Where         string
	Reach         string
	ActNote       string
	Now           float64
}

var sourceTabs = [][2]string{{"windows", "Windows"}, {"screens", "Entire screen"}, {"phone", "Phone screen"}}

func sourceHeading(p sourceSheetProps) string {
	switch {
	case p.Replacing:
		return "Pick another window"
	case p.RemoteDesktop:
		return "Remote desktop"
	}
	return "Share a window or screen"
}

// jsFirstUpper is title.slice(0, 1).toUpperCase(): one UTF-16 unit, upper-cased as JS does.
func jsFirstUpper(s string) string {
	u := utf16.Encode([]rune(s))
	if len(u) == 0 {
		return ""
	}
	if utf16.IsSurrogate(rune(u[0])) {
		return "\uFFFD"
	}
	r := rune(u[0])
	if up, ok := jsUpperSpecial[r]; ok {
		return up
	}
	return strings.ToUpper(string(r))
}

// The unconditional full upper-casings JS applies that Go's simple mapping does not.
var jsUpperSpecial = map[rune]string{
	'ß': "SS", 'ŉ': "ʼN", 'ǰ': "J̌", 'ΐ': "Ϊ́", 'ΰ': "Ϋ́", 'և': "ԵՒ",
	'ﬀ': "FF", 'ﬁ': "FI", 'ﬂ': "FL", 'ﬃ': "FFI", 'ﬄ': "FFL", 'ﬅ': "ST", 'ﬆ': "ST",
}

func sourceSheetLines(p sourceSheetProps) []uline {
	ls := []uline{{sourceHeading(p), "title", ""}, {"↻", "button", "refresh"}, {"✕", "button", "close"}}
	sub := "Opens as a card in this workspace’s artifacts."
	if p.Replacing {
		sub = "This card will show what you pick."
	}
	ls = append(ls, uline{sub, "note", ""})
	for _, t := range sourceTabs {
		if t[0] == "phone" && !p.PhoneScreen {
			continue
		}
		role := "button"
		if t[0] == p.Tab {
			role = "primary"
		}
		ls = append(ls, uline{t[1], role, "tab:" + t[0]})
	}
	if p.Error != "" {
		ls = append(ls, uline{p.Error, "error", ""})
	}
	if p.Tab == "phone" {
		ls = append(ls, uline{"Choose a window to fit to your phone. Other windows are not shared in this mode.", "note", ""})
	}
	body := sheetBody(p.Load, p.Tab)
	switch body.Kind {
	case "loading":
		ls = append(ls, uline{"Looking at this machine’s screen…", "note", ""})
	case "failed":
		ls = append(ls, uline{body.Text, "body", ""}, uline{"Try again", "button", "refresh"})
	case "remote":
		ls = append(ls, panelLines(remoteView(body.State, p.Where, p.Now, p.Reach), p.ActNote)...)
	case "note":
		ls = append(ls, uline{body.Text, "note", ""})
	case "grid":
		for _, s := range body.Sources {
			if s.Thumb == nil {
				ls = append(ls, uline{jsFirstUpper(s.Title), "noshot", ""})
			}
			ls = append(ls, uline{s.Title, "tile", "pick:" + s.ID})
			if s.App != nil && *s.App != s.Title {
				ls = append(ls, uline{*s.App, "note", ""})
			}
		}
	}
	return ls
}

// ---- the unlock sheet (UnlockSheet.tsx · UnlockSheetView)

type unlockSheetProps struct {
	NeedsCode, Stale, Changed bool
	CanRemember               bool
	SetUp                     bool
	Trust                     string // "" new same changed
	Words                     []string
	Saved, Busy               bool
	Error                     string
}

func unlockSheetLines(p unlockSheetProps) []uline {
	var ls []uline
	add := func(text, role, act string) { ls = append(ls, uline{text, role, act}) }
	switch {
	case p.NeedsCode:
		add("Unlock this Mac", "title", "")
		if p.Stale {
			if p.Changed {
				add("The pairing code of this Mac was changed.", "body", "")
			} else {
				add("The pairing code on this device is out of date.", "body", "")
			}
		}
		add("This browser needs this Mac’s pairing code before it can unlock the Mac remotely.", "body", "")
		at := "At the unlocked Mac:"
		if p.SetUp {
			add("Set it up from here: a device that can already unlock this Mac approves it, or someone at the Mac does. Both compare a few words with this screen.", "body", "")
			add("Set up from here", "primary", "set-up")
			at = "Or, at the unlocked Mac:"
		}
		add(at, "body", "")
		add("Open Cookrew and press New device → A phone, then type its code at console.cookrew.dev/pair.", "step", "")
		add("Scan the QR code with this device, open the link in this browser, and sign in if asked. Then return to this Mac in Cookrew and try Unlock again.", "step", "")
		add("Or paste the full link from the QR code", "label", "")
		add("", "field:link", "")
		if p.SetUp {
			add("Use this link", "button", "use-link")
		} else {
			add("Use this link", "primary", "use-link")
		}
		add("Cancel", "button", "close")
	case p.Trust == "changed":
		add("This Mac’s key changed", "title", "")
		add("Nothing was sent. Only continue if these words match the ⋯ menu on the Mac itself:", "body", "")
		if p.Words != nil {
			add(strings.Join(p.Words, " "), "words", "")
		}
		add("They match", "button", "trust-new")
		add("Cancel", "primary", "close")
	default:
		add("Unlock this Mac", "title", "")
		if p.Trust == "new" && p.Words != nil {
			add("First time from this device. When you are next at the Mac, check these words match its ⋯ menu:", "body", "")
			add(strings.Join(p.Words, " "), "words", "")
		}
		if p.Saved {
			add("This device remembers the password.", "body", "")
		} else {
			add("", "field:password", "")
			if p.CanRemember {
				add("Remember on this device. Anyone who can open Cookrew on it can then unlock this Mac.", "check", "remember")
			}
		}
		if p.Busy {
			add("Unlocking…", "primary", "unlock")
		} else {
			add("Unlock", "primary", "unlock")
		}
		if p.Saved {
			add("Forget password", "button", "forget")
		}
		add("Cancel", "button", "close")
	}
	if p.Error != "" {
		add(p.Error, "error", "")
	}
	return ls
}

// ---- set up unlock (UnlockGrantSheet.tsx) and approve another (UnlockGrantPrompt.tsx)

type grantPhase struct {
	Kind    string // starting waiting done failed
	Words   []string
	By      string
	Message string
}

func grantSheetLines(ph grantPhase) []uline {
	ls := []uline{{"Set up unlock from here", "title", ""}}
	switch ph.Kind {
	case "starting":
		ls = append(ls, uline{"Asking this Mac…", "note", ""})
	case "waiting":
		ls = append(ls, uline{"Approve this browser on the Mac, or on a device that can already unlock it. Approve only if it shows these words:", "body", ""},
			uline{strings.Join(ph.Words, " "), "words", ""},
			uline{"Nothing secret travels until then, and the words prove nothing stands between this browser and the Mac.", "note", ""})
	case "done":
		ls = append(ls, uline{grantDoneWords(ph.By), "body", ""})
	case "failed":
		ls = append(ls, uline{ph.Message, "error", ""}, uline{"Try again", "primary", "retry"})
	}
	if ph.Kind == "done" {
		return append(ls, uline{"Done", "primary", "close"})
	}
	return append(ls, uline{"Cancel", "button", "close"})
}

type grantPending struct {
	ID      string   `json:"id"`
	Name    string   `json:"name"`
	Words   []string `json:"words"`
	AskedAt float64  `json:"askedAt"`
	Until   float64  `json:"until"`
}

func grantPromptLines(ask grantPending, err string) []uline {
	ls := []uline{
		{"Let " + ask.Name + " unlock this Mac?", "title", ""},
		{"Allow only if that device shows exactly these words:", "body", ""},
		{strings.Join(ask.Words, " "), "words", ""},
		{"It can then unlock this Mac with its password, from any network.", "note", ""},
	}
	if err != "" {
		ls = append(ls, uline{err, "error", ""})
	}
	return append(ls, uline{"Allow", "button", "allow"}, uline{"Don’t allow", "primary", "deny"}, uline{"Later", "button", "later"})
}

// keyBarLines is RemoteKeyBar.
func keyBarLines(composition, typed, mode string, note *string) []uline {
	return []uline{{keyBarText(composition, typed, mode, note), "body", ""},
		{"Paste", "button", "paste"}, {"Copy", "button", "copy"}, {"All", "button", "all"}, {"⌄", "button", "hide"}}
}
