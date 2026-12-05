package app

import (
	"regexp"
	"strconv"
	"strings"
	"sync"
)

// LIVE's pointer selects the pane's words; the wheel still scrolls the pane.
//
// herdr's `agent attach` stream asks for the mouse (DECSET 1000/1002/1003, SGR
// 1006) whatever runs in the pane: its own mouse_capture. A terminal that
// honours it hands every drag to herdr, and herdr, measured on a 0.9.5 session
// of its own, neither selects nor gives a pane program's copy (OSC 52) back to
// the attach stream: in LIVE a drag selected and copied nothing (owner, 12-04).
//
// So the desktop's screen never takes those modes from the stream: a drag is
// the terminal's own selection (Cmd+C, the context menu, copy on select). What
// herdr asked for is remembered, and the wheel goes to it as before, one wheel
// report a row (liveMouse.wheel), not as arrow keys (alternate scroll, 1007,
// which the stream may not turn back on).

// liveTracking are the private modes that hand the pointer to the program.
var liveTracking = map[int]bool{9: true, 1000: true, 1001: true, 1002: true, 1003: true}

// liveDecset is one private mode set or reset; liveDecsetTail an unfinished
// one, or an Esc that may begin one, at the end of a chunk.
var (
	liveDecset     = regexp.MustCompile(`\x1b\[\?[0-9;]*[hl]`)
	liveDecsetTail = regexp.MustCompile(`\x1b(\[(\?[0-9;]*)?)?$`)
)

const (
	liveNoAltScroll = "\x1b[?1007l"
	liveReset       = "\x1bc" // RIS: every mode back to its default, 1007 on again
)

// liveMouse filters one pane's stream for the desktop's terminal.
type liveMouse struct {
	mu      sync.Mutex
	carry   string // an unfinished private mode at the end of the last chunk
	started bool
	asked   map[int]bool // the tracking modes the stream has on
	sgr     bool         // the stream asked for SGR reports (1006)
}

// Filter is the chunk as the terminal takes it: no tracking modes, and
// alternate scroll off from the start and after a reset.
func (m *liveMouse) Filter(chunk string) string {
	m.mu.Lock()
	defer m.mu.Unlock()
	s := m.carry + chunk
	m.carry = ""
	if loc := liveDecsetTail.FindStringIndex(s); loc != nil {
		m.carry, s = s[loc[0]:], s[:loc[0]]
	}
	// A reset forgets the modes asked before it, so each stretch between resets is
	// read in order.
	parts := strings.Split(s, liveReset)
	for i, part := range parts {
		if i > 0 {
			m.asked, m.sgr = nil, false
		}
		parts[i] = liveDecset.ReplaceAllStringFunc(part, m.rewrite)
	}
	s = strings.Join(parts, liveReset+liveNoAltScroll)
	if !m.started {
		m.started = true
		s = liveNoAltScroll + s
	}
	return s
}

// rewrite drops a sequence's tracking modes (remembering them) and a 1007 set.
func (m *liveMouse) rewrite(seq string) string {
	on := seq[len(seq)-1] == 'h'
	var keep []string
	for _, p := range strings.Split(seq[3:len(seq)-1], ";") {
		n, err := strconv.Atoi(p)
		switch {
		case err != nil:
			keep = append(keep, p)
		case liveTracking[n]:
			if m.asked == nil {
				m.asked = map[int]bool{}
			}
			m.asked[n] = on
		case n == 1007 && on:
		default:
			if n == 1006 {
				m.sgr = on
			}
			keep = append(keep, p)
		}
	}
	if len(keep) == 0 {
		return ""
	}
	return "\x1b[?" + strings.Join(keep, ";") + seq[len(seq)-1:]
}

// wheel is what the wheel sends for rows (negative up) while the stream asks
// for the mouse: one press of wheel up (64) or down (65) a row, as the
// terminal reported it before, but at the first cell and with no modifiers
// (OnScroll is told neither): herdr scrolls its one pane under any cell; a
// program of the pane with regions of its own scrolls its first. "" when the
// stream does not ask.
func (m *liveMouse) wheel(rows int) string {
	m.mu.Lock()
	defer m.mu.Unlock()
	tracked := false
	for _, on := range m.asked {
		tracked = tracked || on
	}
	if !tracked || rows == 0 {
		return ""
	}
	button, n := 65, rows
	if rows < 0 {
		button, n = 64, -rows
	}
	one := "\x1b[M" + string(rune(32+button)) + "!!"
	if m.sgr {
		one = "\x1b[<" + strconv.Itoa(button) + ";1;1M"
	}
	return strings.Repeat(one, n)
}
