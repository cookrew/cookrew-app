package app

import (
	"math"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// A screen card's state as the cast says it (browser-stream.ts · t:"status",
// shared/use-signal.ts · UseStatus), read the way the renderer reads it: the
// viewer draws buttons from it, so it is parsed, never trusted as shaped.

var remoteStateIDs = []string{"ready", "locked", "needs-screen-recording", "needs-restart", "needs-accessibility", "display-asleep", "unreachable", "window-closed", "unsupported", "stopped"}

// wireText is remote-access.ts · text: a string no longer than max UTF-16 units.
func wireText(v any, max int) *string {
	s, ok := v.(string)
	if !ok || u16len(s) > max {
		return nil
	}
	return &s
}

func wireTime(v any) *float64 {
	f, ok := v.(float64)
	if !ok || math.IsNaN(f) || math.IsInf(f, 0) {
		return nil
	}
	return &f
}

// parseRemoteState is remote-access.ts · parseRemoteState over decoded JSON.
func parseRemoteState(raw any) *source.RemoteState {
	s, ok := raw.(map[string]any)
	if !ok {
		return nil
	}
	b, ok := s["build"].(map[string]any)
	id, _ := s["id"].(string)
	platform, _ := s["platform"].(string)
	if !slices.Contains(remoteStateIDs, id) || (platform != "darwin" && platform != "linux" && platform != "win32") || !ok {
		return nil
	}
	name := wireText(b["settingsName"], 64)
	if name == nil {
		return nil
	}
	restart, _ := b["restart"].(string)
	agents, _ := b["agents"].(string)
	if restart != "self" && restart != "by-hand" {
		return nil
	}
	if agents != "keep" && agents != "keep-not-served" && agents != "stop" {
		return nil
	}
	st := &source.RemoteState{
		ID: id, Platform: platform,
		Build:      source.RemoteBuild{SettingsName: *name, StartedFrom: wireText(b["startedFrom"], 64), SourceBuild: b["sourceBuild"] == true, Restart: restart, Agents: agents},
		Detail:     wireText(s["detail"], 400),
		LastSeenAt: wireTime(s["lastSeenAt"]),
		Until:      wireTime(s["until"]),
		Waiting:    s["waiting"] == true,
	}
	if then, _ := s["then"].(string); slices.Contains(remoteStateIDs, then) {
		st.Then = &then
	}
	return st
}

// cardControl is remote-access.ts · CardControl: what this viewer may do on one card.
type cardControl struct {
	SwitchOn bool     `json:"switchOn"`
	Until    *float64 `json:"until"`
	HeldBy   *string  `json:"heldBy"`
	Awake    bool     `json:"awake"`
	Machine  string   `json:"machine"`
}

func parseCardControl(raw any) *cardControl {
	c, ok := raw.(map[string]any)
	if !ok {
		return nil
	}
	m := "darwin"
	if c["machine"] == "linux" || c["machine"] == "win32" {
		m = c["machine"].(string)
	}
	return &cardControl{SwitchOn: c["switchOn"] == true, Until: wireTime(c["until"]), HeldBy: wireText(c["heldBy"], 120), Awake: c["awake"] == true, Machine: m}
}

type useStatus struct {
	State   string              `json:"state"` // connecting live offline resting
	Message *string             `json:"message"`
	Use     string              `json:"use"` // computer phone hardware
	Input   bool                `json:"input"`
	Gone    string              `json:"gone,omitempty"`
	Remote  *source.RemoteState `json:"remote,omitempty"`
	Control *cardControl        `json:"control,omitempty"`
}

// parseUseStatus is browser-stream.ts's t:"status" branch.
func parseUseStatus(obj map[string]any) *useStatus {
	state, _ := obj["state"].(string)
	use, _ := obj["use"].(string)
	if state != "connecting" && state != "live" && state != "offline" && state != "resting" {
		return nil
	}
	if use != "computer" && use != "phone" && use != "hardware" {
		return nil
	}
	st := &useStatus{State: state, Use: use, Input: obj["input"] == true, Remote: parseRemoteState(obj["remote"]), Control: parseCardControl(obj["control"])}
	if m, ok := obj["message"].(string); ok {
		st.Message = &m
	}
	if obj["gone"] == "window" {
		st.Gone = "window"
	}
	return st
}

// remoteBarControl is UseOverlay.tsx · remoteBarControl.
func remoteBarControl(st *useStatus) *cardControl {
	if st == nil || st.Use != "computer" || st.State == "offline" || st.Control == nil {
		return nil
	}
	return st.Control
}

// goneOffered is UseOverlay.tsx · goneOffered.
func goneOffered(st *useStatus) bool {
	return st != nil && st.State == "offline" && st.Gone == "window"
}

// lineLostMs is UseOverlay.tsx · LINE_LOST_MS.
const lineLostMs = 8000

// coverState is RemotePanel.tsx · coverState.
func coverState(st *useStatus, lineLost bool, lastHeardAt *float64) *source.RemoteState {
	if st != nil && st.Remote != nil {
		return st.Remote
	}
	if st == nil || st.Use != "computer" || st.Gone != "" || !lineLost {
		return nil
	}
	platform := "darwin"
	if st.Control != nil {
		platform = st.Control.Machine
	}
	return &source.RemoteState{ID: "unreachable", Platform: platform,
		Build:      source.RemoteBuild{SettingsName: "Cookrew", Restart: "by-hand", Agents: "keep"},
		LastSeenAt: lastHeardAt}
}

// frameIsStale is RemotePanel.tsx · frameIsStale.
func frameIsStale(computer, hasPicture, live bool) bool { return computer && hasPicture && !live }

// deviceLine is UseOverlay.tsx · deviceLine: text, tone ("warn"/"quiet").
// No line is tone "": an offline device's empty message is still a line.
func deviceLine(st *useStatus, reconnecting bool) (string, string) {
	if reconnecting {
		return "reconnecting…", "quiet"
	}
	if st == nil {
		return "", ""
	}
	switch {
	case st.State == "offline":
		return orStr(st.Message, "the device is offline"), "warn"
	case st.State == "connecting":
		what := st.Use
		if what == "hardware" {
			what = "camera"
		}
		return "connecting to the " + what + "…", "quiet"
	case !st.Input:
		if st.Use == "hardware" {
			return "camera · view only", "quiet"
		}
		return "view only", "quiet"
	}
	return "", ""
}

var connectionWords = map[string]string{"live": "Live", "stalled": "Waiting for a frame", "reconnecting": "Reconnecting"}

// switchOffHint is RemotePanel.tsx · switchOffHint.
func switchOffHint(c *cardControl, where string) string {
	if c.Machine == "linux" {
		if where == "here" {
			return "Remote control is off: turn it on in the ⋯ menu, or run cookrew remote on in a shell here."
		}
		return "Remote control is off, and only someone at the machine can turn it on: in its ⋯ menu, or with cookrew remote on in a shell on it."
	}
	if where == "here" {
		return "Remote control is off: turn it on in the ⋯ menu."
	}
	if c.Machine == "win32" {
		return "Remote control is off, and only someone at the PC can turn it on."
	}
	return "Remote control is off, and only someone at the Mac can turn it on."
}

func minutesLeft(until, now float64) float64 { return math.Max(1, jsRound((until-now)/60_000)) }

// controlLine is RemotePanel.tsx · controlLine.
func controlLine(c *cardControl, where string, now float64) (string, string) {
	switch {
	case c.Until != nil:
		return "You have control · " + jsNum(minutesLeft(*c.Until, now)) + " min left", ""
	case c.HeldBy != nil:
		return *c.HeldBy + " has control", ""
	case c.SwitchOn:
		return "View only", ""
	}
	return "View only", switchOffHint(c, where)
}

// barModel is what RemoteBarView draws, decided once for both its places.
type barModel struct {
	Line    string `json:"line"`
	Hint    string `json:"hint"`
	Awake   string `json:"awake"`
	Mine    bool   `json:"mine"`
	CanTake bool   `json:"canTake"`
	SetUp   bool   `json:"setUp"`
	Minutes string `json:"minutes"`
	// The pill's one word, and all it would say (its title).
	PillState string `json:"pillState"`
	PillSaid  string `json:"pillSaid"`
}

func remoteBar(c *cardControl, where, reach, connection string, now float64) barModel {
	line, hint := controlLine(c, where, now)
	m := barModel{Line: line, Mine: c.Until != nil}
	m.CanTake = !m.Mine && c.SwitchOn && c.HeldBy == nil
	pairFirst := reach == "unpaired" && where == "away" && c.Machine == "darwin" && c.SwitchOn
	m.SetUp = hint == "" && pairFirst
	switch {
	case hint != "":
		m.Hint = machineCopy(hint, c.Machine)
	case m.SetUp:
		m.Hint = unlockNotSetUp
	}
	if c.Awake {
		m.Awake = machineCopy("Keeping the Mac awake while you watch", c.Machine)
	}
	if m.Mine {
		m.Minutes = jsNum(minutesLeft(*c.Until, now))
	} else {
		m.Minutes = "0"
	}
	switch {
	case m.Mine:
		m.PillState = m.Minutes + " min"
	case c.HeldBy != nil:
		m.PillState = "Held"
	case c.SwitchOn:
		m.PillState = "View"
	default:
		m.PillState = "Off"
	}
	said := []string{connectionWords[connection], m.Line}
	for _, p := range []string{m.Hint, m.Awake} {
		if p != "" {
			said = append(said, p)
		}
	}
	m.PillSaid = strings.Join(said, " · ")
	return m
}

// useHues is UseOverlay.tsx · hueOf: an agent's cursor colour, over UTF-16 units.
var useHues = []int{262, 200, 150, 28, 340, 95, 180, 300}

func hueOf(id string) int {
	var h uint32
	for _, r := range id {
		if r >= 0x10000 {
			r -= 0x10000
			h = h*31 + uint32(0xd800+(r>>10))
			h = h*31 + uint32(0xdc00+(r&0x3ff))
			continue
		}
		if r == utf8.RuneError {
			r = 0xfffd
		}
		h = h*31 + uint32(r)
	}
	return useHues[h%uint32(len(useHues))]
}

// ---- the machine switch (RemoteSwitch.tsx)

const (
	switchLabel     = "Allow remote control of this Mac"
	switchMeans     = "Your paired devices can unlock this Mac with its password and take control of a card for 15 minutes, and agents can click and type on this Mac. It stays on after a restart until you turn it off here, keeps this Mac awake while its lid is open, and someone at the Mac can stop it at any time."
	linuxSwitchMean = "Your paired devices can take control of a card for 15 minutes, and agents can click and type on this machine. It stays on until you turn it off here or with cookrew remote off, and someone at the machine can stop it at any time."
)

// switchWords is RemoteSwitch.tsx · switchWords.
func switchWords(platform string) (string, string) {
	means := machineCopy(switchMeans, platform)
	if platform == "linux" {
		means = linuxSwitchMean
	}
	return machineCopy(switchLabel, platform), means
}

// ---- the phone's key bar (RemoteKeyBar.tsx)

var keyBarModeWords = map[string]string{
	"text": "Typing into the page", "numeric": "A number for the page", "decimal": "A number for the page",
	"tel": "A phone number for the page", "email": "An email for the page", "url": "An address for the page",
	"search": "Searching the page", "password": "A password for the page",
}

// keyBarText is what the bar's line says: a note, else what is composing, else what went up, else the field.
func keyBarText(composition, typed, mode string, note *string) string {
	if note != nil {
		return *note
	}
	echo := typed
	if mode == "password" {
		echo = strings.Repeat("•", utf8.RuneCountInString(typed))
	}
	switch {
	case composition != "":
		return composition
	case echo != "":
		return echo
	}
	return keyBarModeWords[mode]
}
