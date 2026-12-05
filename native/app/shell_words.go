package app

import (
	_ "embed"
	"encoding/json"
	"fmt"
	"math"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// The shell's words (M16), each the renderer's own; shell_oracle_test.go asks
// the TypeScript (parity/oracle/shell.mjs) and fails on any difference.
//
//	event-log.ts            eventMeta, eventDetail, groupedLine, kindFor, coalesceIndex
//	update-check.ts         parseUpdateStatus, the two notes; UpdateRow.tsx's rows
//	funnel-events.ts        the usage-data note; TelemetryRow.tsx's row
//	SealedOnlyRow.tsx       the relay row
//	door-ownership.ts       doorMovedSentence (account-copy V3 d14.moved)
//	TerminalSessionNotice   oldLoginSentence
//	HeaderRoute.tsx         deviceLabel
//	fold-light.ts, skins.ts the ⋯ rows' names

// EventMeta is event-log.ts · EventMeta.
type EventMeta struct {
	Label  string  `json:"label"`
	Verb   string  `json:"verb"`
	Noun   string  `json:"noun"`
	Many   *string `json:"many,omitempty"`
	Icon   string  `json:"icon"`
	Hatch  bool    `json:"hatch"`
	Metric *string `json:"metric"`
	Toast  *bool   `json:"toast,omitempty"`
}

//go:embed event-meta.json
var eventMetaJSON []byte

// eventMetas is event-log.ts's META, read out of the TypeScript (shell.mjs · metaTable).
var eventMetas = func() map[string]EventMeta {
	var m map[string]EventMeta
	if err := json.Unmarshal(eventMetaJSON, &m); err != nil {
		panic(err)
	}
	return m
}()

var fallbackMeta = EventMeta{Label: "Event", Verb: "changed", Noun: "item", Icon: "dot"}

func eventMeta(t string) EventMeta {
	if m, ok := eventMetas[t]; ok {
		return m
	}
	return fallbackMeta
}

var secretNote = regexp.MustCompile(` note:\S+$`)

// eventDetail is what a person reads of details: a secret's note address is cut.
func eventDetail(t string, details *string) *string {
	if details == nil || !strings.HasPrefix(t, "secret.") {
		return details
	}
	d := secretNote.ReplaceAllString(*details, "")
	return &d
}

var pluralES = regexp.MustCompile(`(s|x|z|ch|sh)$`)

// groupedLine is a coalesced toast's line: "2 dispatches interrupted".
func groupedLine(t string, count int) string {
	m := eventMeta(t)
	noun := m.Noun + "s"
	if pluralES.MatchString(m.Noun) {
		noun = m.Noun + "es"
	}
	verb := m.Verb
	if m.Many != nil {
		verb = *m.Many
	}
	return fmt.Sprintf("%d %s %s", count, noun, verb)
}

// kindFor is the glyph's tint: create, remove, fork, switch, or "".
func kindFor(t string) string {
	if strings.HasSuffix(t, ".forked") {
		return "fork"
	}
	if t == "workspace.switched" {
		return "switch"
	}
	verb := t[strings.LastIndex(t, ".")+1:]
	switch verb {
	case "created", "saved", "made", "recruited", "copied", "moved":
		return "create"
	case "dismissed", "killed", "deleted", "closed", "removed":
		return "remove"
	}
	return ""
}

// coalesceMS is event-log.ts · COALESCE_MS.
const coalesceMS = 2000

// coalesceIndex is the live toast an event of t in ws merges into, or -1.
func coalesceIndex(toasts []*eventToast, t, ws string, now int64) int {
	for i, x := range toasts {
		if !x.leaving && x.typ == t && x.workspaceID == ws && now-x.lastAt <= coalesceMS {
			return i
		}
	}
	return -1
}

// UpdateStatus is shared/update-check.ts · UpdateStatus.
type UpdateStatus struct {
	On                 bool           `json:"on"`
	Auto               bool           `json:"auto"`
	Install            string         `json:"install"`
	Available          *UpdateRelease `json:"available"`
	UpdateChannel      string         `json:"updateChannel"`
	PreviewBuild       bool           `json:"previewBuild"`
	PreviewUnavailable bool           `json:"previewUnavailable"`
	Reinstall          *UpdateRelease `json:"reinstall"`
}

type UpdateRelease struct {
	Version string `json:"version"`
	URL     string `json:"url"`
}

const (
	whatGitHubSees = "GitHub sees your IP address, and nothing about your work is sent."
	updateRowNote  = "Every 6 hours, asks GitHub for the latest version. " + whatGitHubSees
	updateAutoNote = "Every 6 hours, asks GitHub for the latest version and downloads it. " + whatGitHubSees
	releasePages   = "https://github.com/cookrew/cookrew-app/releases/"
)

var updateVersion = regexp.MustCompile(`^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-preview\.(0|[1-9]\d*))?$`)

// parseUpdateStatus reads a status off the bridge, never trusting its shape; nil when it is not one.
func parseUpdateStatus(raw json.RawMessage) *UpdateStatus {
	var s map[string]json.RawMessage
	if json.Unmarshal(raw, &s) != nil || s == nil {
		return nil
	}
	var on bool
	if json.Unmarshal(s["on"], &on) != nil || !isJSONBool(s["on"]) {
		return nil
	}
	var auto bool
	json.Unmarshal(s["auto"], &auto)
	var install string
	json.Unmarshal(s["install"], &install)
	if install != "downloading" && install != "ready" {
		install = "page"
	}
	var channel string
	json.Unmarshal(s["updateChannel"], &channel)
	if channel != "preview" {
		channel = "stable"
	}
	return &UpdateStatus{
		On: on, Auto: auto && isJSONBool(s["auto"]), Install: install,
		Available: readUpdateRelease(s["available"], channel), UpdateChannel: channel,
		PreviewBuild: string(s["previewBuild"]) == "true", PreviewUnavailable: string(s["previewUnavailable"]) == "true",
		Reinstall: readUpdateRelease(s["reinstall"], "stable"),
	}
}

func readUpdateRelease(raw json.RawMessage, channel string) *UpdateRelease {
	var release UpdateRelease
	if json.Unmarshal(raw, &release) != nil || len(release.Version) > 80 || !updateVersion.MatchString(release.Version) || !strings.HasPrefix(release.URL, releasePages) {
		return nil
	}
	if strings.Contains(release.Version, "-preview.") != (channel == "preview") {
		return nil
	}
	return &release
}

func isJSONBool(raw json.RawMessage) bool {
	t := strings.TrimSpace(string(raw))
	return t == "true" || t == "false"
}

// moreRow is one ⋯ row as a person reads it: its words, whether it is lit, whether it presses.
type moreRow struct {
	label, note string
	on, enabled bool
	tall        bool
}

// updateRows is UpdateRowsView: the found release's row (when there is one), then the switch.
// The found row's press is "restart", "open" or "" (downloading).
func updateRows(st UpdateStatus) (rows []moreRow, press string) {
	if r := st.Available; r != nil {
		row := moreRow{on: true, tall: true, enabled: true}
		switch st.Install {
		case "ready":
			row.label, row.note, press = "Restart to update to "+r.Version, "Installs it and starts Cookrew again.", "restart"
		case "downloading":
			row.label, row.note, row.enabled = "Downloading Cookrew "+r.Version+"…", "A restart is offered here when it is done.", false
		default:
			row.label, row.note, press = "Download Cookrew "+r.Version, "Opens the release page in your browser.", "open"
		}
		rows = append(rows, row)
	}
	name, note := "Check for updates", updateRowNote
	if st.Auto {
		name, note = "Automatic updates", updateAutoNote
	}
	state := "off"
	if st.On {
		state = "on"
	}
	rows = append(rows, moreRow{label: name + " " + state, note: note, on: st.On, enabled: true, tall: true})
	return rows, press
}

const telemetryRowNote = "When on, sends five setup steps (installed, checks passed, first turn, phone paired, paid) and daily counts of core " +
	"actions, with the app version, OS family, shell, a random ID and the day. Never prompts, paths, names or output. " +
	"When off, they are counted on this machine only."

func telemetryRow(on, locked bool) moreRow {
	row := moreRow{label: "Usage data off", note: telemetryRowNote, on: on, enabled: !locked, tall: true}
	if on {
		row.label = "Usage data on"
	}
	if locked {
		row.note = "Held off for this launch. " + telemetryRowNote
	}
	return row
}

const sealedOnlyNote = "Refuse everything sent unencrypted through the relay. Older phones and consoles cannot reach this computer through the relay while it is on. A watch still pairs, and reaches it once you confirm its six words here."

func sealedRow(on bool) moreRow {
	row := moreRow{label: "Relay: sealed only off", note: sealedOnlyNote, on: on, enabled: true, tall: true}
	if on {
		row.label = "Relay: sealed only"
	}
	return row
}

// doorMovedSentence is door-ownership.ts's: "{door} moved to {device}. This Mac stopped serving it."
func doorMovedSentence(team, by string) string {
	return strings.NewReplacer("{door}", team, "{device}", by).Replace(cp("V3.d14.moved"))
}

// whenLocal is TerminalSessionNotice's `when`: en-US, short month, 2-digit 12-hour clock, the machine's zone.
func whenLocal(at float64) string {
	return time.UnixMilli(int64(at)).Local().Format("Jan 2, 03:04 PM")
}

// oldLoginSentence is what the old-login card says, or "" when it says nothing.
func oldLoginSentence(stale bool, pid, startedAt, loginAt *float64) string {
	if !stale || startedAt == nil || loginAt == nil {
		return ""
	}
	pidWords := ""
	if pid != nil {
		pidWords = " (pid " + jsNumber(*pid) + ")"
	}
	return "Your terminals run under a herdr server from an earlier macOS login " +
		"(started " + whenLocal(*startedAt) + "; this login " + whenLocal(*loginAt) + "). " +
		"In them host names do not resolve and apps do not open: aws, curl and npm fail there while a new iTerm window works. " +
		"Restarting herdr" + pidWords + " in this login fixes it, and closes every terminal."
}

// jsNumber is JavaScript's String(n): the shortest decimal that reads back,
// plain between 1e-7 and 1e21, exponential outside, and -0 as "0".
func jsNumber(n float64) string {
	if n == 0 {
		return "0"
	}
	if a := math.Abs(n); a >= 1e21 || a < 1e-6 {
		s := strconv.FormatFloat(n, 'e', -1, 64) // 1e+21, 1.5e-7
		mant, exp, _ := strings.Cut(s, "e")
		if exp[1] == '0' && len(exp) > 2 {
			exp = exp[:1] + strings.TrimLeft(exp[1:], "0")
		}
		return mant + "e" + exp
	}
	return strconv.FormatFloat(n, 'f', -1, 64)
}

// deviceLabel is HeaderRoute.tsx's: "drej-mbp.local" → "drej-mbp" (the .local is mDNS plumbing).
func deviceLabel(name *string) string {
	if name == nil {
		return "This desktop"
	}
	n := *name
	if len(n) >= 6 && strings.EqualFold(n[len(n)-6:], ".local") && isASCII(n[len(n)-6:]) {
		return n[:len(n)-6]
	}
	return n
}

func isASCII(s string) bool {
	for i := 0; i < len(s); i++ {
		if s[i] >= 0x80 {
			return false
		}
	}
	return true
}

// foldLights is fold-light.ts: the crew's light, in the order the row steps through.
var foldLights = []string{"hover", "every", "terrain"}
var foldLightNames = map[string]string{"hover": "Hover only", "every": "Every agent", "terrain": "Terrain"}

// skinNames is shared/skins.ts · SKINS (skinInfo falls back to the first, Paper).
var skinNames = map[string]string{
	"ink": "Paper", "broadsheet": "Broadsheet", "phosphor": "Phosphor", "neon": "Neon", "blueprint": "Blueprint",
	"sakura": "Sakura", "shanshui": "Shanshui", "celadon": "Celadon", "dunhuang": "Dunhuang", "dusk": "Dusk",
	"aurora": "Aurora", "obsidian": "Obsidian", "glass": "Glass", "riso": "Riso", "root": "Root",
}

func skinName(id string) string {
	if n, ok := skinNames[id]; ok {
		return n
	}
	return "Paper"
}
