package app

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"regexp"
	"strings"
	"time"

	"github.com/egoist/mygo/ui"
)

// M17 · console/ConsolePushItem.tsx and console/console-push.ts: "TURN ON
// NOTIFICATIONS" in the account menu, and under it every browser the account
// tells, each with a Remove. The menu is opened by a press, and the check runs
// then, so the registry's key is in hand before the person presses again. Push
// off at the registry draws nothing.

const (
	m17PushKeyRoute   = "/v2/me/push/key"
	m17PushMineRoute  = "/v2/me/push/subscriptions/mine"
	m17PushFileRoute  = "/v2/me/push/subscriptions"
	m17PushWouldNot   = "That did not go through. Try again."
	m17PushKeptKey    = "cr_push_subscription"
	m17PushLabelMaxAt = 64
)

// errPushNoBrowser is a page with no browser to ask (off one, or without a worker).
var errPushNoBrowser = errors.New("no browser to ask")

// m17PushRow is one browser the account tells (console-push.ts · PushRow).
type m17PushRow struct {
	ID        string  `json:"id"`
	Label     string  `json:"label"`
	CreatedAt float64 `json:"createdAt"`
	Here      bool    `json:"here"`
}

// m17Push is the menu's state, on the console page (console-push.ts · PushState).
type m17Push struct {
	status string // checking | hidden | unsupported | home-screen | blocked | off | on | busy
	line   string
	rows   []m17PushRow
	key    []byte
	asked  bool
	open   bool // the menu is up: its check runs once per opening
}

var (
	m17PushIDRe  = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)
	m17PushKeyRe = regexp.MustCompile(`^[A-Za-z0-9_-]{87}$`)
	m17IOSRe     = regexp.MustCompile(`iPhone|iPad|iPod`)
	m17MacRe     = regexp.MustCompile(`Macintosh`)
	m17PushSays  = map[string]string{
		"home-screen": "Add Cookrew to the Home Screen to get notifications.",
		"blocked":     "Notifications are blocked for this site. Allow them in the browser’s settings.",
		"unsupported": "This browser cannot show Cookrew’s notifications.",
		"busy":        "One moment…",
	}
)

// m17PushSupport is console-push.ts · pushSupport.
func m17PushSupport(notification, serviceWorker, pushManager, ios, standalone bool) string {
	if notification && serviceWorker && pushManager {
		return "ready"
	}
	if ios && !standalone {
		return "home-screen"
	}
	return "unsupported"
}

// m17IsIOS is console-push.ts · isIos: an iPhone's browser, or an iPad's, which
// a desktop Safari names a Mac with a touch screen.
func m17IsIOS(ua string, maxTouchPoints int) bool {
	return m17IOSRe.MatchString(ua) || (m17MacRe.MatchString(ua) && maxTouchPoints > 1)
}

var (
	m17UAPhone  = regexp.MustCompile(`iPhone|iPod`)
	m17UAIPad   = regexp.MustCompile(`iPad`)
	m17UAAndro  = regexp.MustCompile(`Android`)
	m17UAWin    = regexp.MustCompile(`Windows`)
	m17UACrOS   = regexp.MustCompile(`CrOS`)
	m17UAMac    = regexp.MustCompile(`Macintosh|Mac OS X`)
	m17UALinux  = regexp.MustCompile(`Linux|X11`)
	m17UAEdge   = regexp.MustCompile(`Edg(e|A|iOS)?/`)
	m17UAFire   = regexp.MustCompile(`Firefox/|FxiOS/`)
	m17UAChrome = regexp.MustCompile(`Chrome/|CriOS/`)
	m17UASafari = regexp.MustCompile(`Safari/`)
)

// m17PushLabel is console-push.ts · pushLabel: the platform and the browser,
// as a row names the browser that was told.
func m17PushLabel(ua string, maxTouchPoints int) string {
	platform := ""
	switch {
	case m17UAPhone.MatchString(ua):
		platform = "iPhone"
	case m17UAIPad.MatchString(ua) || (m17MacRe.MatchString(ua) && maxTouchPoints > 1):
		platform = "iPad"
	case m17UAAndro.MatchString(ua):
		platform = "Android"
	case m17UAWin.MatchString(ua):
		platform = "Windows"
	case m17UACrOS.MatchString(ua):
		platform = "ChromeOS"
	case m17UAMac.MatchString(ua):
		platform = "Mac"
	case m17UALinux.MatchString(ua):
		platform = "Linux"
	}
	browser := ""
	switch {
	case m17UAEdge.MatchString(ua):
		browser = "Edge"
	case m17UAFire.MatchString(ua):
		browser = "Firefox"
	case m17UAChrome.MatchString(ua):
		browser = "Chrome"
	case m17UASafari.MatchString(ua):
		browser = "Safari"
	}
	var parts []string
	if platform != "" {
		parts = append(parts, platform)
	}
	if browser != "" {
		parts = append(parts, browser)
	}
	said := strings.Join(parts, " · ")
	if said == "" {
		return "Browser"
	}
	if len([]rune(said)) > m17PushLabelMaxAt {
		return string([]rune(said)[:m17PushLabelMaxAt])
	}
	return said
}

// m17KeyBytes is console-push.ts · keyBytes: the registry's public key, 65
// bytes of an uncompressed P-256 point, or nil for anything else.
func m17KeyBytes(b64url string) []byte {
	if !m17PushKeyRe.MatchString(b64url) {
		return nil
	}
	s := strings.NewReplacer("-", "+", "_", "/").Replace(b64url) + "="
	raw, err := base64.StdEncoding.DecodeString(s)
	if err != nil || len(raw) != 65 || raw[0] != 0x04 {
		return nil
	}
	return raw
}

// m17PushWords is console-push.ts · pushWords: the menu's line and its button;
// ok false leaves the menu as it is. A line the registry gave wins over the
// state's own sentence, even an empty one (nullish, not falsy).
func m17PushWords(status string, line *string) (action, button string, says *string, ok bool) {
	said := func(fallback string) *string {
		if line != nil {
			return line
		}
		if fallback == "" {
			return nil
		}
		return &fallback
	}
	switch status {
	case "hidden", "checking":
		return "", "", nil, false
	case "off":
		return "on", "Turn on notifications", said(""), true
	case "on":
		return "off", "Turn off notifications", said("Notifications are on for this browser."), true
	}
	return "", "", said(m17PushSays[status]), true
}

// m17PushRowLine is console-push.ts · pushRowLine.
func m17PushRowLine(row m17PushRow) string {
	label := row.Label
	if label == "" {
		label = "A browser"
	}
	parts := []string{label}
	if row.Here {
		parts = append(parts, "this browser")
	}
	parts = append(parts, "since "+m17ISODate(row.CreatedAt))
	return strings.Join(parts, " · ")
}

// m17ISODate is `new Date(ms).toISOString().slice(0, 10)`.
func m17ISODate(ms float64) string {
	if ms != ms { // NaN
		return ""
	}
	return time.UnixMilli(int64(ms)).UTC().Format("2006-01-02")
}

// m17PushRows is the registry's answer read as rows (the ones shaped like one).
func m17PushRows(raw json.RawMessage) []m17PushRow {
	var body []map[string]any
	if json.Unmarshal(raw, &body) != nil {
		return nil
	}
	out := []m17PushRow{}
	for _, one := range body {
		id, _ := one["id"].(string)
		if !m17PushIDRe.MatchString(id) {
			continue
		}
		label, _ := one["label"].(string)
		created, _ := one["createdAt"].(float64)
		out = append(out, m17PushRow{ID: id, Label: label, CreatedAt: created, Here: one["here"] == true})
	}
	return out
}

// m17PushCall is one call at the registry with this page's session.
func (a *ConsoleApp) m17PushCall(method, path string, body any) (int, json.RawMessage) {
	token := a.C.Session.Fresh(a.ctx)
	if token == "" {
		return 401, nil
	}
	ans := a.C.Registry(a.ctx, method, path, body, map[string]string{"authorization": "Bearer " + token})
	return ans.Status, ans.Body
}

// m17PushOpening is the menu opening: its check runs once, now.
func (a *ConsoleApp) m17PushOpening() {
	if a.push.open {
		return
	}
	a.push.open = true
	a.m17PushCheck()
}

// m17PushCheck runs when the menu opens: the key, what this browser can do, and
// the account's browsers (console-push.ts · checkAndList).
func (a *ConsoleApp) m17PushCheck() {
	p := &a.push
	p.asked = true
	// The phone app tells the phone itself (phone_notes.go): no browser, no registry key.
	if a.PhoneNotes != nil {
		a.phoneNotesStatus()
		return
	}
	go func() {
		status, payload := a.m17PushCall("GET", m17PushKeyRoute, nil)
		var key []byte
		hidden := false
		switch {
		case status == 404:
			var said map[string]any
			_ = json.Unmarshal(payload, &said)
			if said["error"] == "push_off" {
				hidden = true
			}
		case status == 200:
			var keyed struct {
				PublicKey string `json:"publicKey"`
			}
			if json.Unmarshal(payload, &keyed) == nil {
				key = m17KeyBytes(keyed.PublicKey)
			}
		}
		if hidden || key == nil {
			a.update(func() { a.push.status, a.push.line = "hidden", "" })
			return
		}
		env := m17PushEnvNow()
		support := m17PushSupport(env.notification, env.serviceWorker, env.pushManager, env.ios, env.standalone)
		next := support
		line := ""
		if support == "ready" {
			switch {
			case env.permission == "denied":
				next = "blocked"
			case env.permission == "granted" && env.endpoint != "" && a.m17PushFiled() == env.endpoint:
				next = "on"
			default:
				next = "off"
			}
		}
		a.update(func() { a.push.status, a.push.line, a.push.key = next, line, key })
		if next == "hidden" {
			return
		}
		// The list is the account's, whatever this browser can do.
		if status, rows := a.m17PushCall("GET", m17PushMineRoute, nil); status == 200 {
			if read := m17PushRows(rows); read != nil {
				a.update(func() { a.push.rows = read })
			}
		}
	}()
}

// m17PushFiled is the subscription this browser filed, as kept ("" when none).
func (a *ConsoleApp) m17PushFiled() string {
	raw, ok := a.C.Kept.Get(m17PushKeptKey)
	if !ok {
		return ""
	}
	var filed struct {
		ID       string `json:"id"`
		Endpoint string `json:"endpoint"`
	}
	if json.Unmarshal([]byte(raw), &filed) != nil || filed.Endpoint == "" || !m17PushIDRe.MatchString(filed.ID) {
		return ""
	}
	return filed.Endpoint
}

// m17PushMenu is PushMenuItem in the account menu: the button, its line, and
// every browser the account tells with its Remove.
func (a *ConsoleApp) m17PushMenu(c *ui.Context, k Ink, s *Store) {
	var line *string
	if a.push.line != "" {
		line = &a.push.line
	}
	action, button, says, ok := m17PushWords(a.push.status, line)
	if !ok {
		return
	}
	// In the avatar's one menu, as its other rows (more_menu.go · moreItem): the button a row whose
	// words start where theirs do, and what it says under it in that column (owner 2026-12-19: the
	// notifications' line stood out of the menu's column). No glyph of its own: a 13 blank holds it.
	blank := func() { ui.Box(c).Size(13, 13) }
	if button != "" {
		s.moreItem(c, k, "", button, false, a.push.status != "busy", func() { a.m17PushPress(action) }, blank)
	}
	indent := func() ui.Element { return ui.Column(c).FillWidth().Padding(0, 8, 6, 8+13+9) }
	if says != nil && *says != "" {
		indent().Children(func() {
			ui.Text(c, *says).Font(k.face()).FontSize(12).LineHeight(1.4).TextColor(k.Muted).Wrap().FillWidth().Label(*says)
		})
	}
	if len(a.push.rows) == 0 {
		return
	}
	indent().Gap(4).Label("Browsers told about your agents").Children(func() {
		for _, row := range a.push.rows {
			row := row
			line := m17PushRowLine(row)
			// On one baseline with Remove, whose word sits in the middle of its 40: the line starts that far down.
			ui.Row(c).FillWidth().Gap(8).AlignItems(ui.Start).Justify(ui.SpaceBetween).Children(func() {
				ui.Text(c, line).Font(k.face()).FontSize(13).LineHeight(1.45).TextColor(k.InkSoft).Wrap().Grow(1).Shrink(1).MinWidth(0).
					Margin((40-13*1.45)/2-1, 0, 1, 0)
				cdQuietAt(c, k, "Remove", 13, false, func() { a.m17PushRemove(row.ID) }).Key("cd-push-remove-" + row.ID)
			})
		}
	})
}

// m17PushPress is the one button: on subscribes this browser (the registry's
// key), off ends its subscription there and here.
func (a *ConsoleApp) m17PushPress(action string) {
	if a.push.status == "busy" {
		return
	}
	if a.PhoneNotes != nil {
		a.phoneNotesPress(action)
		return
	}
	key := a.push.key
	a.update(func() { a.push.status = "busy" })
	go func() {
		if action == "on" {
			endpoint, keys, err := m17PushSubscribe(key)
			if err != nil || endpoint == "" {
				a.update(func() { a.push.status, a.push.line = "off", m17PushWouldNot })
				return
			}
			body := map[string]any{"endpoint": endpoint, "keys": keys, "label": m17PushLabelNow()}
			status, answer := a.m17PushCall("POST", m17PushFileRoute, body)
			var filed struct {
				ID string `json:"id"`
			}
			_ = json.Unmarshal(answer, &filed)
			if status != 201 || !m17PushIDRe.MatchString(filed.ID) {
				m17PushUnsubscribe()
				a.update(func() { a.push.status, a.push.line = "off", m17PushWouldNot })
				return
			}
			kept, _ := json.Marshal(map[string]string{"id": filed.ID, "endpoint": endpoint})
			_ = a.C.Kept.Set(m17PushKeptKey, string(kept))
			a.update(func() { a.push.status, a.push.line = "on", "" })
			a.m17PushCheck()
			return
		}
		// Off: this browser's filed subscription at the registry, then the browser's own.
		if id := a.m17PushFiledID(); id != "" {
			a.m17PushCall("DELETE", m17PushFileRoute+"/"+id, nil)
			a.C.Kept.Remove(m17PushKeptKey)
		}
		m17PushUnsubscribe()
		a.update(func() { a.push.status, a.push.line = "off", "" })
		a.m17PushCheck()
	}()
}

// m17PushFiledID is the id of the subscription this browser filed.
func (a *ConsoleApp) m17PushFiledID() string {
	raw, ok := a.C.Kept.Get(m17PushKeptKey)
	if !ok {
		return ""
	}
	var filed struct {
		ID string `json:"id"`
	}
	if json.Unmarshal([]byte(raw), &filed) != nil || !m17PushIDRe.MatchString(filed.ID) {
		return ""
	}
	return filed.ID
}

// m17PushRemove takes one browser off the account's list.
func (a *ConsoleApp) m17PushRemove(id string) {
	go func() {
		a.m17PushCall("DELETE", m17PushFileRoute+"/"+id, nil)
		if id == a.m17PushFiledID() {
			a.C.Kept.Remove(m17PushKeptKey)
			m17PushUnsubscribe()
		}
		a.update(func() {
			kept := a.push.rows[:0]
			for _, row := range a.push.rows {
				if row.ID != id {
					kept = append(kept, row)
				}
			}
			a.push.rows = kept
		})
	}()
}
