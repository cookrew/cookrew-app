package source

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/api"
)

// ownedMachine is a machine's routes for what was its own window's alone (main/owner-routes.ts):
// it notes each request and answers what the test says for it.
type ownedMachine struct {
	asked   []string
	answers map[string]string
	status  int
}

func (m *ownedMachine) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	body, _ := io.ReadAll(r.Body)
	ask := r.Method + " " + r.URL.RequestURI()
	if len(body) > 0 {
		ask += " " + string(body)
	}
	m.asked = append(m.asked, ask)
	w.Header().Set("Content-Type", "application/json")
	if m.status != 0 {
		w.WriteHeader(m.status)
		_, _ = w.Write([]byte(`{"error":"Not found"}`))
		return
	}
	answer, ok := m.answers[r.Method+" "+r.URL.Path]
	if !ok {
		answer = "null"
	}
	_, _ = w.Write([]byte(answer))
}

func ownedRemote(t *testing.T, m *ownedMachine) *Remote {
	t.Helper()
	server := httptest.NewServer(m)
	t.Cleanup(server.Close)
	client := api.NewConsole(nil)
	client.Enter(api.Scope{Base: server.URL})
	return &Remote{API: client}
}

// Every operation that was the machine's own window's alone is asked of its route, by every
// door: what goes out, and how the answer is read.
func TestRemoteAsksTheOwnersRoutes(t *testing.T) {
	ctx := context.Background()
	m := &ownedMachine{answers: map[string]string{
		"GET /api/machine/notifications":         `{"on":true}`,
		"GET /api/machine/telemetry":             `{"on":true,"locked":false}`,
		"PUT /api/machine/telemetry":             `{"on":false,"locked":false}`,
		"GET /api/machine/doors/moved":           `[{"slug":"reviewers","team":"Reviewers","by":"studio"}]`,
		"POST /api/machine/doors/take-back":      `{"ok":true}`,
		"GET /api/machine/agents":                `[{"id":"claude"}]`,
		"GET /api/machine/launch":                `{"values":{"registry":"r","multiplexer":"direct"},"pinned":["magpie"],"restart":true}`,
		"PUT /api/machine/launch":                `{"ok":true,"status":{"values":{"registry":"r2"}}}`,
		"GET /api/machine/launch/live":           `{"magpie":true,"magpieRemote":false}`,
		"PUT /api/machine/launch/live":           `{"ok":true}`,
		"GET /api/machine/sandbox-share":         `{"shares":[]}`,
		"POST /api/machine/sandbox-share/start":  `{"ok":true}`,
		"POST /api/machine/sandbox-share/review": `{"ok":true,"reviewId":"r1"}`,
		"POST /api/machine/sandbox-share/apply":  `{"ok":true}`,
		"GET /api/machine/access":                `{"KeyStore":"file","Active":{"Host":"models.example"}}`,
		"PUT /api/machine/access":                `{"OK":false,"Field":"baseUrl","Why":"Address is empty."}`,
		"DELETE /api/machine/access":             `{"KeyStore":"file","Active":null}`,
		"GET /api/machine/access/simple":         `{"offer":true}`,
		"POST /api/machine/access/simple":        `{"ok":true,"restarted":true}`,
		"GET /api/machine/route-share":           `{"ok":true,"keys":[{"id":"k1","device":"Phone"}],"where":{"onNetwork":true}}`,
		"POST /api/machine/route-share/issue":    `{"ok":true,"key":"the-key","shared":{"id":"k2","device":"Phone"}}`,
		"POST /api/machine/route-share/revoke":   `{"ok":true}`,
		"POST /api/machine/route-share/resolve":  `{"ok":false,"why":"That key is not waiting."}`,
	}}
	r := ownedRemote(t, m)
	step := func(what, want string, err error, ok bool) {
		t.Helper()
		if err != nil || !ok {
			t.Errorf("%s: read wrongly (%v)", what, err)
		}
		if len(m.asked) == 0 || m.asked[len(m.asked)-1] != want {
			t.Errorf("%s asked %q, want %q", what, m.asked, want)
		}
		m.asked = nil
	}

	on, err := r.NotificationsOn(ctx)
	step("notifications", "GET /api/machine/notifications", err, on != nil && *on)
	step("notifications off", `PUT /api/machine/notifications {"on":false}`, r.SetNotifications(ctx, false), true)
	tel, err := r.TelemetryStatus(ctx)
	step("telemetry", "GET /api/machine/telemetry", err, tel != nil && tel.On)
	tel, err = r.SetTelemetry(ctx, false)
	step("telemetry off", `PUT /api/machine/telemetry {"on":false}`, err, tel != nil && !tel.On)
	doors, err := r.DoorsMoved(ctx)
	step("the moved doors", "GET /api/machine/doors/moved", err, len(doors) == 1 && doors[0].Slug == "reviewers" && doors[0].By == "studio")
	back, err := r.TakeBackDoor(ctx, "reviewers")
	step("a door taken back", `POST /api/machine/doors/take-back {"slug":"reviewers"}`, err, back)
	step("a moved door cleared", `POST /api/machine/doors/moved-clear {"slug":"reviewers"}`, r.ClearMovedDoor(ctx, "reviewers"), true)
	page, err := r.RoutingAgentsPage(ctx)
	step("the Agents page", "GET /api/machine/agents", err, string(page) == `[{"id":"claude"}]`)

	launch, err := r.LaunchStatus(ctx)
	step("the launch settings", "GET /api/machine/launch", err, launch != nil && launch.Values.Registry == "r" && launch.Restart)
	saved, err := r.SaveLaunch(ctx, LaunchChoices{Registry: "r2", Multiplexer: "direct"})
	step("the launch settings saved", `PUT /api/machine/launch {"registry":"r2","interactiveBrowser":false,"multiInstance":false,"multiplexer":"direct"}`, err, saved != nil && saved.Values.Registry == "r2")
	live, err := r.MagpieLive(ctx)
	if err != nil || live == nil || live.Values == nil || !live.Values.Magpie || live.Values.MagpieRemote || len(live.Pinned) != 1 {
		t.Errorf("the Magpie switches: %+v %v", live, err)
	}
	if strings.Join(m.asked, " | ") != "GET /api/machine/launch/live | GET /api/machine/launch" {
		t.Errorf("the Magpie switches asked %q", m.asked)
	}
	m.asked = nil
	step("a Magpie switch", `PUT /api/machine/launch/live {"magpieRemote":true}`, r.SetMagpieLive(ctx, "magpieRemote", true), true)

	raw, err := r.SandboxShareList(ctx, "w 1")
	step("a workspace's shares", "GET /api/machine/sandbox-share?workspace=w+1", err, string(raw) == `{"shares":[]}`)
	_, err = r.SandboxShareStart(ctx, "w1", "d1", nil)
	step("a share started", `POST /api/machine/sandbox-share/start {"deviceId":"d1","options":{},"workspaceId":"w1"}`, err, true)
	_, err = r.SandboxSharePatch(ctx, "w1", "d1")
	step("a share's changes", `POST /api/machine/sandbox-share/review {"deviceId":"d1","workspaceId":"w1"}`, err, true)
	_, err = r.SandboxShareApply(ctx, "w1", "d1", "r1")
	step("a review applied", `POST /api/machine/sandbox-share/apply {"deviceId":"d1","reviewId":"r1","workspaceId":"w1"}`, err, true)

	state, err := r.AccessState(ctx)
	step("the agents' endpoint", "GET /api/machine/access", err, state != nil && state.Active != nil && state.Active.Host == "models.example")
	answer, err := r.AccessSave(ctx, EndpointForm{Protocol: "openai", Key: "k"})
	step("the endpoint saved", `PUT /api/machine/access {"protocol":"openai","baseUrl":"","key":"k","model":"","simple":false}`, err, answer != nil && !answer.OK && answer.Field == "baseUrl")
	state, err = r.AccessClear(ctx)
	step("the endpoint cleared", "DELETE /api/machine/access", err, state != nil && state.Active == nil)
	offer, err := r.SimpleOffer(ctx, "t 1")
	step("simple mode's offer", "GET /api/machine/access/simple?terminal=t+1", err, offer)
	raw, err = r.UseSimple(ctx, "t1")
	step("simple mode", `POST /api/machine/access/simple {"terminalId":"t1"}`, err, string(raw) == `{"ok":true,"restarted":true}`)

	shared, err := r.ShareList(ctx)
	step("the shared keys", "GET /api/machine/route-share", err, shared != nil && len(shared.Keys) == 1 && shared.Where != nil && shared.Where.OnNetwork)
	issued, err := r.ShareIssue(ctx, "Phone", 5)
	step("a key issued", `POST /api/machine/route-share/issue {"dailyUsd":5,"device":"Phone"}`, err, issued != nil && issued.Key == "the-key" && issued.ID == "k2")
	step("a key revoked", `POST /api/machine/route-share/revoke {"arg":"k1"}`, r.ShareAct(ctx, ShareRevoke, "k1"), true)
	if err := r.ShareAct(ctx, ShareResolve, "Phone"); err == nil || err.Error() != "That key is not waiting." {
		t.Errorf("a refusal of the machine's is said in its words: %v", err)
	}
	m.asked = nil
	if err := r.ShareAct(ctx, ShareAction("mint"), "x"); err == nil || len(m.asked) != 0 {
		t.Errorf("an act that is none was asked: %v %q", err, m.asked)
	}
}

// A machine whose Cookrew has no such routes yet says so in a sentence; a room's member is not
// the machine's owner and asks nothing at all.
func TestRemoteOwnersRoutesOnAnOlderMachineAndInARoom(t *testing.T) {
	ctx := context.Background()
	older := &ownedMachine{status: http.StatusNotFound}
	r := ownedRemote(t, older)
	if _, err := r.TelemetryStatus(ctx); !errors.Is(err, ErrOlderMachine) {
		t.Errorf("an older machine: %v", err)
	}
	if _, err := r.LaunchStatus(ctx); !errors.Is(err, ErrOlderMachine) {
		t.Errorf("an older machine's launch settings: %v", err)
	}
	if offer, err := r.SimpleOffer(ctx, "t1"); offer || !errors.Is(err, ErrOlderMachine) {
		t.Errorf("an older machine offers simple mode: %v %v", offer, err)
	}

	room := &ownedMachine{}
	member := ownedRemote(t, room)
	member.RoomLoose = true
	if _, err := member.NotificationsOn(ctx); !errors.Is(err, ErrNotOwners) {
		t.Errorf("a member read the owner's notifications: %v", err)
	}
	if err := member.SetNotifications(ctx, false); !errors.Is(err, ErrNotOwners) {
		t.Errorf("a member switched the owner's notifications: %v", err)
	}
	if _, err := member.ShareIssue(ctx, "Phone", 5); !errors.Is(err, ErrNotOwners) {
		t.Errorf("a member issued a key: %v", err)
	}
	if _, err := member.AccessSave(ctx, EndpointForm{Key: "k"}); !errors.Is(err, ErrNotOwners) {
		t.Errorf("a member saved an endpoint: %v", err)
	}
	if len(room.asked) != 0 {
		t.Errorf("a member's room was asked the owner's routes: %q", room.asked)
	}
}
