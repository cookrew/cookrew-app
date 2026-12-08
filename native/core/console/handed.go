package console

import (
	"encoding/json"
	"net/url"
	"strings"
)

// THE CONNECT CODE A PAIRING HANDS OVER (handed-code.ts). A pairing ends at
// <console>/d/<machine>#code=<code>: the code is this browser's key to the
// machine's sealed sessions, and every machine takes only sealed connections
// (owner 2026-12-08). It is taken off the address at once, kept for this tab,
// and filed under its machine when that machine is entered (LandHandedCode),
// where the relay looks for it (Relay.sealed). It is not a way in: the sign-in,
// the gate and the machine's own door all still stand.

// HandedCodeKey is where the tab keeps a code waiting for its machine (handed-code.ts · HANDED_CODE_KEY).
const HandedCodeKey = "cr_console_code"

// CodeFromFragment is pairing-scope.ts · connectCodeFromFragment: the code a fragment carries, or "".
func CodeFromFragment(fragment string) string {
	body := strings.TrimPrefix(fragment, "#")
	body = strings.TrimPrefix(body, "/")
	if !strings.Contains(body, "code") {
		return ""
	}
	params, err := url.ParseQuery(body)
	if err != nil {
		return ""
	}
	if code := params.Get("code"); codeShape.MatchString(code) {
		return code
	}
	return ""
}

type handedCode struct {
	Machine string `json:"machine"`
	Code    string `json:"code"`
}

// TakeHandedCode keeps the code a machine's address carried, for that machine. True when one was taken.
func TakeHandedCode(fragment string, route Route, pending KV) bool {
	if pending == nil || route.Kind != "machine" || !IsMachineID(route.Machine) {
		return false
	}
	code := CodeFromFragment(fragment)
	if code == "" {
		return false
	}
	raw, _ := json.Marshal(handedCode{Machine: route.Machine, Code: code})
	return pending.Set(HandedCodeKey, string(raw)) == nil
}

// LandHandedCode files the waiting code under its machine, as it is entered. Never in place of
// one already held (a link is something anybody can make): the handed one waits beside it
// (pairing-scope.ts · nextCodeKey). True when the machine's codes changed.
func LandHandedCode(machineID string, pending, kept KV) bool {
	if pending == nil || kept == nil {
		return false
	}
	raw, ok := pending.Get(HandedCodeKey)
	if !ok {
		return false
	}
	var held handedCode
	if json.Unmarshal([]byte(raw), &held) != nil || !strings.EqualFold(held.Machine, machineID) || !codeShape.MatchString(held.Code) {
		return false
	}
	key := CodeKey(machineID)
	already, has := kept.Get(key)
	switch {
	case !has:
		if kept.Set(key, held.Code) != nil {
			return false
		}
	case already != held.Code:
		if kept.Set(key+".next", held.Code) != nil {
			return false
		}
	}
	pending.Remove(HandedCodeKey)
	return !has || already != held.Code
}
