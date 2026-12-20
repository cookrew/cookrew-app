package app

import (
	"context"
	"encoding/json"
	"math"
	"time"
	"unicode/utf16"

	"github.com/cookrew/cookrew-app/native/core/console"
	"github.com/egoist/mygo/ui"
)

// P4 · console/SelectedSandbox.tsx (dev 0.6.109): console.cookrew.dev/?sandbox=<id>
// selects a sandbox another account shared with this one. It is a room
// membership, not one of this account's machine keys: the page reads the
// account's rooms (GET /v2/me/rooms) and says which, and the × clears it.

// p4RoomView is shared/rooms.ts · RoomView, as far as the console reads it.
type p4RoomView struct {
	ID, DeviceID, Account, Workspace, Owner string
	Members                                 []p4RoomMember
	State                                   string // open | ended
	CreatedAt, EndsAt, LastMessageAt        float64
}

type p4RoomMember struct{ Username, Role string }

// p4JSString is rooms.ts · isString: a string, not empty, at most max UTF-16 units.
func p4JSString(v any, max int) (string, bool) {
	s, ok := v.(string)
	if !ok || s == "" || len(utf16.Encode([]rune(s))) > max {
		return "", false
	}
	return s, true
}

// p4JSCount is rooms.ts · isCount: a finite number, not negative.
func p4JSCount(v any) (float64, bool) {
	n, ok := v.(float64)
	return n, ok && !math.IsInf(n, 0) && !math.IsNaN(n) && n >= 0
}

// p4RoomViewOf is rooms.ts · parseRoomView.
func p4RoomViewOf(raw any) (p4RoomView, bool) {
	o, ok := raw.(map[string]any)
	if !ok {
		return p4RoomView{}, false
	}
	var r p4RoomView
	var ok1, ok2, ok3, ok4, ok5, ok6, ok7, ok8 bool
	r.ID, ok1 = p4JSString(o["id"], 64)
	r.DeviceID, ok2 = p4JSString(o["deviceId"], 64)
	r.Account, ok3 = p4JSString(o["account"], 64)
	r.Workspace, ok4 = p4JSString(o["workspace"], 80)
	if !ok1 || !ok2 || !ok3 || !ok4 {
		return p4RoomView{}, false
	}
	r.Owner, ok5 = p4JSString(o["owner"], 64)
	r.State, _ = o["state"].(string)
	r.CreatedAt, ok6 = p4JSCount(o["createdAt"])
	r.EndsAt, ok7 = p4JSCount(o["endsAt"])
	r.LastMessageAt, ok8 = p4JSCount(o["lastMessageAt"])
	if !ok5 || (r.State != "open" && r.State != "ended") || !ok6 || !ok7 || !ok8 {
		return p4RoomView{}, false
	}
	list, ok := o["members"].([]any)
	if !ok || len(list) > 64 {
		return p4RoomView{}, false
	}
	r.Members = []p4RoomMember{}
	for _, m := range list {
		mo, ok := m.(map[string]any)
		if !ok {
			return p4RoomView{}, false
		}
		name, ok := p4JSString(mo["username"], 64)
		role, _ := mo["role"].(string)
		if !ok || (role != "owner" && role != "member") {
			return p4RoomView{}, false
		}
		r.Members = append(r.Members, p4RoomMember{name, role})
	}
	return r, true
}

// p4RoomViews is rooms.ts · parseRoomViews: every room, or none if one is bad.
func p4RoomViews(body json.RawMessage) ([]p4RoomView, bool) {
	var raw any
	if json.Unmarshal(body, &raw) != nil {
		return nil, false
	}
	o, ok := raw.(map[string]any)
	if !ok {
		return nil, false
	}
	list, ok := o["rooms"].([]any)
	if !ok || len(list) > 200 {
		return nil, false
	}
	out := make([]p4RoomView, 0, len(list))
	for _, x := range list {
		r, ok := p4RoomViewOf(x)
		if !ok {
			return nil, false
		}
		out = append(out, r)
	}
	return out, true
}

// p4Selection is SelectedSandbox.tsx · Selection: loading, missing, offline, or found.
type p4Selection struct {
	Kind string
	Room p4RoomView
}

// p4ReadSelection is SelectedSandbox.tsx · readSelection.
func p4ReadSelection(ctx context.Context, c *console.Console, deviceID string) p4Selection {
	token := c.Session.Usable(ctx)
	if token == "" {
		return p4Selection{Kind: "offline"}
	}
	answer := c.Registry(ctx, "GET", "/v2/me/rooms", nil, map[string]string{"authorization": "Bearer " + token})
	if answer.Status == 401 {
		c.Session.Refused()
	}
	if answer.Status != 200 {
		return p4Selection{Kind: "offline"}
	}
	rooms, ok := p4RoomViews(answer.Body)
	if !ok {
		return p4Selection{Kind: "offline"}
	}
	for _, r := range rooms {
		if r.DeviceID == deviceID {
			return p4Selection{Kind: "found", Room: r}
		}
	}
	return p4Selection{Kind: "missing"}
}

// p4SelectionWords is what the notice says of a selection.
func p4SelectionWords(sel p4Selection) []ui.Span {
	switch sel.Kind {
	case "found":
		tail := " · @" + sel.Room.Account + "’s sandbox"
		if sel.Room.State == "ended" {
			tail += " · ended"
		}
		return []ui.Span{{Text: sel.Room.Workspace, Weight: 700}, {Text: tail}}
	case "missing":
		return []ui.Span{{Text: "This sandbox is not shared with this account."}}
	case "offline":
		return []ui.Span{{Text: "The shared sandbox could not be loaded. Reload to try again."}}
	}
	return []ui.Span{{Text: "Finding the shared sandbox…"}}
}

// p4SelectedSandbox draws the notice for the address's sandbox, reading it
// again whenever the account or the sandbox changes (its React key).
func (a *ConsoleApp) p4SelectedSandbox(c *ui.Context, k Ink, deviceID, username string) {
	key := username + ":" + deviceID
	if a.p4Sel.key != key {
		a.p4Sel.key, a.p4Sel.sel = key, p4Selection{Kind: "loading"}
		con := a.C
		go func() {
			ctx, cancel := context.WithTimeout(a.ctx, 20*time.Second)
			defer cancel()
			sel := p4ReadSelection(ctx, con, deviceID)
			a.update(func() {
				if a.p4Sel.key == key {
					a.p4Sel.sel = sel
				}
			})
		}()
	}
	if sel := a.p4Sel.sel; a.p4Sel.enter == deviceID && sel.Kind != "loading" {
		a.p4Sel.enter = ""
		if sel.Kind == "found" && sel.Room.Account != username && sel.Room.State != "ended" {
			a.openRoom(sel.Room)
		}
	}
	spans := p4SelectionWords(a.p4Sel.sel)
	for i := range spans {
		spans[i].Font, spans[i].Size, spans[i].Color = k.face(), 14, k.Ink
	}
	// console.css · .cd-notice: the words and a quiet ×, a finger's height.
	ui.Row(c).FillWidth().Padding(10, 14).Gap(12).Radius(k.R(10)).Border(1, k.Hair2).Background(k.Card).AlignItems(ui.Center).
		Label("Selected sandbox").Children(func() {
		ui.RichText(c, spans...).LineHeight(1.45).Wrap().Grow(1).Label(spans[0].Text)
		a.p4RoomOpenButton(c, k, a.p4Sel.sel, username)
		cdQuiet(c, k, "×", false, a.C.Runtime.Leave).Label("Clear sandbox selection").Key("cd-clear-sandbox")
	})
}
