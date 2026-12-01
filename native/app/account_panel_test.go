package app

import (
	"bufio"
	"context"
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/api"
	"github.com/cookrew/cookrew-app/native/core/ownerlink"
	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

func TestAccountPanelOwnerLink(t *testing.T) {
	client, server := net.Pipe()
	t.Cleanup(func() { client.Close(); server.Close() })
	owner := source.NewOwner()
	owner.Link = ownerlink.New(client, owner.Dispatch)
	go serveAccountFixture(t, server)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	updates := make(chan func(), 32)
	s := &Store{src: owner, ctx: ctx, update: func(fn func()) {
		select {
		case updates <- fn:
		case <-ctx.Done():
		}
	}}
	view := ui.NewTester(s.View, 1180, 760)
	click := func(label string) {
		t.Helper()
		if err := view.Click(label); err != nil {
			t.Fatal(err)
		}
	}
	wait := func(text string) {
		t.Helper()
		view.Frame()
		for !view.HasText(text) {
			select {
			case fn := <-updates:
				fn()
			case <-ctx.Done():
				t.Fatalf("waiting for %q, visible: %v", text, view.Texts())
			}
			view.Frame()
		}
	}
	click("More")
	click("Account")
	wait("Fixture Person")
	click("Display name")
	view.Key(ui.Cmd, ui.KeyA)
	view.Type("Updated Person")
	view.Frame()
	click("Save profile")
	wait("Updated Person")
	click("Seats & Teams")
	wait("@fixture/support")
	click("Username to grant a seat")
	view.Type("new-member")
	view.Frame()
	click("Grant seat")
	wait("@new-member · granted")
	click("End seat for @new-member")
	click("End seat")
	for len(s.account.sheet.seats.Serving[0].Seats) != 0 {
		select {
		case fn := <-updates:
			fn()
		case <-ctx.Done():
			t.Fatal("seat was not ended")
		}
	}
	view.Frame()
	click("Requests")
	wait("Fixture phone wants to sign in.")
	click("Number shown on the other device")
	view.Type("37")
	view.Frame()
	click("Approve")
	wait("The numbers did not match. Attempts left: 2")
	click("Number shown on the other device")
	view.Key(ui.Cmd, ui.KeyA)
	view.Type("42")
	view.Frame()
	click("Approve")
	wait("Fixture phone · Approved here")
	if s.account.status.Requests != 0 {
		t.Fatal("request badge did not update")
	}
}

func serveAccountFixture(t *testing.T, conn net.Conn) {
	t.Helper()
	name := "Fixture Person"
	granted, approved := false, false
	scan := bufio.NewScanner(conn)
	for scan.Scan() {
		var call struct {
			T, Channel string
			ID         int64
			Args       []map[string]string
		}
		if err := json.Unmarshal(scan.Bytes(), &call); err != nil {
			t.Error(err)
			return
		}
		if call.T != "invoke" {
			continue
		}
		result := map[string]any{"t": "result", "id": call.ID, "ok": true}
		success := func(value any) { result["value"] = map[string]any{"ok": true, "value": value} }
		profile := func() map[string]any { return map[string]any{"username": "fixture", "displayName": name} }
		switch call.Channel {
		case "account:status":
			status := profile()
			status["requests"] = 1
			if approved {
				status["requests"] = 0
			}
			result["value"] = status
		case "account:profile":
			success(profile())
		case "account:oauthProviders":
			result["value"] = []any{}
		case "account:setProfile":
			name = call.Args[0]["displayName"]
			success(profile())
		case "account:seats":
			var seats []any
			if granted {
				seats = append(seats, map[string]string{"id": "seat-1", "account": "new-member", "source": "granted"})
			}
			success(map[string]any{"serving": []any{map[string]any{"title": "Support", "slug": "support", "team": "@fixture/support", "seats": seats}}})
		case "account:grantSeat":
			if call.Args[0]["slug"] != "support" || call.Args[0]["username"] != "new-member" {
				t.Errorf("grant fields: %+v", call.Args)
			}
			granted = true
			success(nil)
		case "account:endSeat":
			if call.Args[0]["slug"] != "support" || call.Args[0]["id"] != "seat-1" {
				t.Errorf("end seat fields: %+v", call.Args)
			}
			granted = false
			success(nil)
		case "account:requests":
			queue := map[string]any{}
			if approved {
				queue["answered"] = []any{map[string]string{"id": "request-1", "subject": "Fixture phone", "outcome": "joined"}}
			} else {
				queue["pending"] = []any{map[string]string{"id": "request-1", "device": "Fixture phone", "state": "waiting"}}
			}
			result["value"] = queue
		case "account:decideRequest":
			if call.Args[0]["id"] != "request-1" || call.Args[0]["action"] != "approve" {
				t.Errorf("request fields: %+v", call.Args)
			}
			if call.Args[0]["match"] == "42" {
				approved = true
				success(profile())
			} else {
				result["value"] = map[string]any{"ok": false, "reason": "bad_match", "triesLeft": 2}
			}
		default:
			t.Errorf("unexpected fixture call %q", call.Channel)
			result["ok"], result["error"] = false, "unexpected call"
		}
		if err := json.NewEncoder(conn).Encode(result); err != nil {
			return
		}
	}
}

func TestAccountPanelConsoleFace(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/account" || r.Method != http.MethodGet {
			t.Errorf("unexpected account request %s %s", r.Method, r.URL.Path)
			http.NotFound(w, r)
			return
		}
		if r.Header.Get("Authorization") != "Bearer fixture" {
			t.Error("missing fixture bearer")
		}
		w.Header().Set("Content-Type", "application/json")
		w.Write([]byte(`{"username":"fixture","displayName":"Console Fixture","initials":"CF","avatar":null,"requests":99,"locked":true}`))
	}))
	defer server.Close()
	client := api.NewConsole(func() string { return "fixture" })
	client.Enter(api.Scope{Base: server.URL})
	remote := &source.Remote{API: client}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	updates := make(chan func(), 8)
	s := &Store{src: remote, ctx: ctx, update: func(fn func()) { updates <- fn }}
	view := ui.NewTester(s.View, 800, 500)
	if err := view.Click("Account profile"); err != nil {
		t.Fatal(err)
	}
	select {
	case fn := <-updates:
		fn()
	case <-ctx.Done():
		t.Fatal("did not read the account face")
	}
	view.Frame()
	if !view.HasText("Console Fixture") || strings.Contains(strings.Join(view.Texts(), " "), "99") {
		t.Fatalf("console should show the public account face: %v", view.Texts())
	}
	if err := view.Click("Save profile"); err == nil {
		t.Fatal("console offered a profile write")
	}
}
