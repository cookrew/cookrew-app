package console

import (
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/console/consoletest"
)

// TestConsoleWasmFixture is not a test of its own: it holds up the account and
// machines TestConsoleSignInToTheAccountsMachines uses — the fake registry (auth
// requests, sessions, desktops, the relay at /api/m) and a fake Mac behind it — for
// a browser driving the built Wasm console (parity/console-wasm-machine.mjs).
//
//	COOKREW_WASM_FIXTURE=<dir> go test ./core/console -run TestConsoleWasmFixture -timeout 15m
//
// It writes <dir>/fixture.json ({registry, auth, helper, machine}) and waits for
// <dir>/stop. helper's POST /approve?nav=<the auth host's address> is the person
// signing in on the auth host: it answers {code, state} for the console's return.
func TestConsoleWasmFixture(t *testing.T) {
	dir := os.Getenv("COOKREW_WASM_FIXTURE")
	if dir == "" {
		t.Skip("set COOKREW_WASM_FIXTURE")
	}
	code := make([]byte, 32)
	for i := range code {
		code[i] = byte(200 - i)
	}
	fleet := map[string]any{"machine": map[string]any{"id": macID, "name": "Studio"}, "workspaces": []any{
		map[string]any{"id": "w1", "name": "Cookrew", "agents": []any{
			map[string]any{"id": "a1", "name": "Ada", "harness": "Claude Code", "phase": "waiting", "reply": "Which branch?", "attachments": []any{
				map[string]any{"id": "b1", "kind": "browser", "title": "Pull request", "host": "github.com"}}},
			map[string]any{"id": "a2", "name": "Builder", "harness": "Codex", "phase": "thinking", "task": "ship the search", "attachments": []any{}},
		}, "loose": []any{}}}}
	macConfig := map[string]any{"code": base64.RawURLEncoding.EncodeToString(code), "machineId": macID, "grant": "the-pass", "fleet": fleet, "gauges": map[string]any{"cpuPercent": 12},
		"presets": []any{map[string]any{"name": "Claude Code"}, map[string]any{"name": "Codex"}, map[string]any{"name": "Shell"}}}
	// COOKREW_WASM_AVATAR=<file holding a data: URL>: the account's face the Mac answers (/api/account).
	if f := os.Getenv("COOKREW_WASM_AVATAR"); f != "" {
		if raw, err := os.ReadFile(f); err == nil {
			macConfig["account"] = map[string]any{"username": "drej", "displayName": "Drej", "avatar": string(raw)}
		}
	}
	mac := consoletest.StartMac(t, macConfig)
	reg := consoletest.NewRegistry(t)
	// COOKREW_WASM_SIGNIN_PASS=1: the sign-in brings the device pass, as the live registry's does.
	reg.SignInPass = os.Getenv("COOKREW_WASM_SIGNIN_PASS") == "1"
	reg.Macs[macID] = mac
	reg.Desktops = []map[string]any{
		{"id": macID, "name": "Studio", "online": true, "appVersion": "0.7.2", "profile": map[string]any{"os": "darwin"}},
	}
	helper := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		code, state := reg.Approve(r.URL.Query().Get("nav"))
		json.NewEncoder(w).Encode(map[string]string{"code": code, "state": state})
	}))
	defer helper.Close()
	said, _ := json.Marshal(map[string]string{"registry": reg.URL(), "auth": reg.AuthOrigin, "helper": helper.URL, "machine": macID, "mac": mac})
	if err := os.WriteFile(filepath.Join(dir, "fixture.json"), said, 0o600); err != nil {
		t.Fatal(err)
	}
	for end := time.Now().Add(14 * time.Minute); time.Now().Before(end); time.Sleep(200 * time.Millisecond) {
		if _, err := os.Stat(filepath.Join(dir, "stop")); err == nil {
			return
		}
	}
}
