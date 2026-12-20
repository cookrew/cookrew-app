package console

import (
	"context"
	"encoding/json"
	"io"
	"math"
	"net/http"
	"strings"
	"sync"
	"time"
	"unicode/utf16"
)

// THE ACCOUNT'S MACHINES, from the console (relay-machines.ts): one request to
// the registry with the session, cut to rows (zoom-fleet.ts · parseAccountMachines).

const fleetLineMax = 140

// jsSpaces is what a JS String.prototype.trim takes off.
const jsSpaces = "\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff"

func jsTrim(s string) string { return strings.Trim(s, jsSpaces) }

// jsSlice is String.prototype.slice(0, n): n UTF-16 code units. A surrogate
// pair cut in half leaves U+FFFD where JS leaves a lone surrogate.
func jsSlice(s string, n int) string {
	u := utf16.Encode([]rune(s))
	if len(u) <= n {
		return s
	}
	return string(utf16.Decode(u[:n]))
}

// MachineProfile is shared/fleet.ts · MachineProfile.
type MachineProfile struct {
	Kind      string   `json:"kind"`
	Model     *string  `json:"model"`
	Label     *string  `json:"label"`
	Vendor    *string  `json:"vendor"`
	OS        string   `json:"os"`
	OSVersion *string  `json:"osVersion"`
	Arch      string   `json:"arch"`
	CPUs      *float64 `json:"cpus"`
	MemoryGb  *float64 `json:"memoryGb"`
	Evidence  []string `json:"evidence"`
}

// HostedMark names who hosts a cloud sandbox.
type HostedMark struct {
	Account string `json:"account"`
	OrderID string `json:"orderId"`
}

// SandboxMark is the registry's mark on a sandbox device.
type SandboxMark struct {
	By       string      `json:"by"`
	At       float64     `json:"at"`
	HostedBy *HostedMark `json:"hostedBy,omitempty"`
}

// AccountMachine is one row of the account's desktops (zoom-fleet.ts · AccountMachine).
type AccountMachine struct {
	ID         string          `json:"id"`
	Name       string          `json:"name"`
	Online     bool            `json:"online"`
	LastSeenAt *float64        `json:"lastSeenAt"`
	AppVersion *string         `json:"appVersion"`
	Profile    *MachineProfile `json:"profile"`
	SignedIn   *bool           `json:"signedIn,omitempty"`
	Workspaces []NamedID       `json:"workspaces"`
	Current    bool            `json:"current"`
	Sandbox    *SandboxMark    `json:"sandbox,omitempty"`
	// RTCNode: the registry lists the one relay node the direct link takes STUN and TURN from
	// for this machine (direct.go · rtcNode). The console's own; not part of the listing's shape.
	RTCNode bool `json:"-"`
}

// NamedID is a workspace by id and name.
type NamedID struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

func textOf(m map[string]json.RawMessage, k string) *string {
	s, ok := str(m, k)
	if !ok || jsTrim(s) == "" {
		return nil
	}
	s = jsSlice(s, fleetLineMax)
	return &s
}

func countOf(m map[string]json.RawMessage, k string) *float64 {
	f, ok := num(m, k)
	if !ok || math.IsInf(f, 0) || math.IsNaN(f) {
		return nil
	}
	return &f
}

func oneOf(m map[string]json.RawMessage, k string, allowed []string, fallback string) string {
	s, ok := str(m, k)
	if ok {
		for _, a := range allowed {
			if a == s {
				return s
			}
		}
	}
	return fallback
}

func parseProfile(raw json.RawMessage) *MachineProfile {
	m := record(raw)
	if m == nil {
		return nil
	}
	p := &MachineProfile{
		Kind:  oneOf(m, "kind", []string{"laptop", "desktop", "server", "cloud", "vm", "cluster", "sandbox", "unknown"}, "unknown"),
		Model: textOf(m, "model"), Label: textOf(m, "label"), Vendor: textOf(m, "vendor"),
		OS:        oneOf(m, "os", []string{"darwin", "linux", "win32", "other"}, "other"),
		OSVersion: textOf(m, "osVersion"), CPUs: countOf(m, "cpus"), MemoryGb: countOf(m, "memoryGb"), Evidence: []string{},
	}
	if a := textOf(m, "arch"); a != nil {
		p.Arch = *a
	}
	var ev []json.RawMessage
	if json.Unmarshal(m["evidence"], &ev) == nil {
		for _, e := range ev {
			var s string
			if len(e) > 0 && e[0] == '"' && json.Unmarshal(e, &s) == nil && len(p.Evidence) < 16 {
				p.Evidence = append(p.Evidence, s)
			}
		}
	}
	return p
}

func markWord(m map[string]json.RawMessage, k string) string {
	s, ok := str(m, k)
	if !ok || jsTrim(s) == "" || len(utf16.Encode([]rune(s))) > 64 {
		return ""
	}
	return s
}

func parseSandboxMark(raw json.RawMessage) *SandboxMark {
	m := record(raw)
	by, ok := str(m, "by")
	at := countOf(m, "at")
	if m == nil || !ok || jsTrim(by) == "" || at == nil {
		return nil
	}
	mark := &SandboxMark{By: jsSlice(by, 128), At: *at}
	if h := record(m["hostedBy"]); h != nil {
		if a, o := markWord(h, "account"), markWord(h, "orderId"); a != "" && o != "" {
			mark.HostedBy = &HostedMark{a, o}
		}
	}
	return mark
}

// ParseAccountMachines is zoom-fleet.ts · parseAccountMachines: nil when the answer is not a list.
func ParseAccountMachines(raw json.RawMessage, currentID string) []AccountMachine {
	var rows []json.RawMessage
	if len(raw) == 0 || raw[0] != '[' || json.Unmarshal(raw, &rows) != nil {
		return nil
	}
	out := []AccountMachine{}
	for _, row := range rows {
		m := record(row)
		if m == nil {
			continue
		}
		id := textOf(m, "id")
		if id == nil {
			id = textOf(m, "deviceId")
		}
		name := textOf(m, "name")
		if id == nil || name == nil {
			continue
		}
		var online bool
		_ = json.Unmarshal(m["online"], &online)
		a := AccountMachine{ID: *id, Name: *name, Online: online && string(m["online"]) == "true", LastSeenAt: countOf(m, "lastSeenAt"),
			AppVersion: textOf(m, "appVersion"), Profile: parseProfile(m["profile"]), Workspaces: []NamedID{},
			Current: currentID != "" && strings.EqualFold(*id, currentID)}
		if s := string(m["signedIn"]); s == "true" || s == "false" {
			b := s == "true"
			a.SignedIn = &b
		}
		var ws []json.RawMessage
		if json.Unmarshal(m["workspaces"], &ws) == nil {
			for _, w := range ws {
				wm := record(w)
				if wid, wname := textOf(wm, "id"), textOf(wm, "name"); wm != nil && wid != nil && wname != nil {
					a.Workspaces = append(a.Workspaces, NamedID{*wid, *wname})
				}
			}
		}
		a.Sandbox = parseSandboxMark(m["sandbox"])
		a.RTCNode = listsRTCNode(m["nodes"])
		out = append(out, a)
	}
	return out
}

// AccountAnswer is AccountMachines: ok with the rows, or why not.
type AccountAnswer struct {
	OK       bool             `json:"ok"`
	Reason   string           `json:"reason,omitempty"`
	Machines []AccountMachine `json:"machines,omitempty"`
}

// AccountReader asks the registry for the account's desktops (relay-machines.ts · relayAccountMachines),
// keeping the last answer for a reader that says how old an answer it takes.
type AccountReader struct {
	Origin  string
	Session func() string
	Client  *http.Client
	Now     func() time.Time
	// OnRead is told each listing read from the registry (the relay learns its sandboxes from it).
	OnRead func([]AccountMachine)

	mu   sync.Mutex
	last *struct {
		key  string
		at   time.Time
		rows json.RawMessage
	}
}

// ZoomAccountMaxAge is relay-machines.ts · ZOOM_ACCOUNT_MAX_AGE_MS.
const ZoomAccountMaxAge = 65 * time.Second

// Read is the list; maxAge > 0 takes the last answer if it is no older.
func (r *AccountReader) Read(ctx context.Context, currentID string, maxAge time.Duration) AccountAnswer {
	session := r.Session()
	if session == "" {
		return AccountAnswer{Reason: "signed-out"}
	}
	now := time.Now
	if r.Now != nil {
		now = r.Now
	}
	key := r.Origin + "\n" + session
	r.mu.Lock()
	last := r.last
	r.mu.Unlock()
	if maxAge > 0 && last != nil && last.key == key && now().Sub(last.at) <= maxAge {
		return machinesOf(last.rows, currentID)
	}
	client := r.Client
	if client == nil {
		client = http.DefaultClient
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, r.Origin+"/v2/me/desktops", nil)
	if err != nil {
		return AccountAnswer{Reason: "offline"}
	}
	req.Header.Set("authorization", "Bearer "+session)
	res, err := client.Do(req)
	if err != nil {
		return AccountAnswer{Reason: "offline"}
	}
	defer res.Body.Close()
	if res.StatusCode == 401 {
		return AccountAnswer{Reason: "signed-out"}
	}
	if res.StatusCode/100 != 2 {
		return AccountAnswer{Reason: "refused"}
	}
	rows, err := io.ReadAll(io.LimitReader(res.Body, 4<<20))
	if err != nil || !json.Valid(rows) {
		return AccountAnswer{Reason: "malformed"}
	}
	read := machinesOf(rows, currentID)
	if read.OK && r.OnRead != nil {
		r.OnRead(read.Machines)
	}
	if read.OK {
		r.mu.Lock()
		r.last = &struct {
			key  string
			at   time.Time
			rows json.RawMessage
		}{key, now(), rows}
		r.mu.Unlock()
	}
	return read
}

func machinesOf(rows json.RawMessage, currentID string) AccountAnswer {
	m := ParseAccountMachines(rows, currentID)
	if m == nil {
		return AccountAnswer{Reason: "malformed"}
	}
	return AccountAnswer{OK: true, Machines: m}
}
