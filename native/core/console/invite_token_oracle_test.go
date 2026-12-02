package console

import (
	"math/rand"
	"strings"
	"testing"
)

// memKV is a tab's sessionStorage for one case.
type memKV map[string]string

func (m memKV) Get(k string) (string, bool) { v, ok := m[k]; return v, ok }
func (m memKV) Set(k, v string) error       { m[k] = v; return nil }
func (m memKV) Remove(k string)             { delete(m, k) }
func (m memKV) Keys() []string {
	var out []string
	for k := range m {
		out = append(out, k)
	}
	return out
}

// TestInviteTokenOracle holds the invite link's token (invite_token.go) to
// console-invite-token.ts and room-invites.ts: tokens of every length and
// alphabet, in the fragment or the path, fresh addresses and bare /invite,
// with or without a token already held.
func TestInviteTokenOracle(t *testing.T) {
	o := newOracle(t)
	r := rand.New(rand.NewSource(17))
	token := func() string {
		alpha := pick(r, "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_",
			"abcdef0123456789", "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=", "a中 .%#?")
		n := pick(r, 8, 16, 21, 22, 23, 31, 32, 33, 42, 43, 44, 47, 48, 63, 64, 65, 80, 128, 129, r.Intn(140))
		var b strings.Builder
		ra := []rune(alpha)
		for i := 0; i < n; i++ {
			b.WriteRune(ra[r.Intn(len(ra))])
		}
		return b.String()
	}
	valid := 0
	for i := 0; i < 3000; i++ {
		tok := token()
		if IsRoomInviteToken(tok) {
			valid++
		}
		if got, want := IsRoomInviteToken(tok), o.ask("isInvite", tok); !same(asJSON(got), want) {
			t.Fatalf("IsRoomInviteToken(%q) = %v, TS %s", tok, got, want)
		}
		path := pick(r, "/invite", "/invite/", "/invite/"+tok, "//invite//"+tok, "/invite/"+tok+"/x", "/INVITE/"+tok, "/", "/d/x", "/invite/a/b")
		hash := pick(r, "", "", "#"+tok, "#", "#x"+tok, tok)
		search := pick(r, "", "", "?x=1", "?sandbox=1")
		var wantOf any
		if s := InviteTokenOf(path, hash); s != "" {
			wantOf = s
		}
		if w := o.ask("inviteOf", path, hash); !same(asJSON(wantOf), w) {
			t.Fatalf("InviteTokenOf(%q, %q) = %q, TS %s", path, hash, InviteTokenOf(path, hash), w)
		}
		var held any
		kv := memKV{}
		if r.Intn(2) == 0 {
			h := pick(r, tok, token(), "junk")
			kv[InviteTokenKey], held = h, h
		}
		got := TakeInviteToken(path, hash, search, kv)
		var gotTok, gotHeld any
		if got != "" {
			gotTok = got
		}
		if h, ok := kv[InviteTokenKey]; ok {
			gotHeld = h
		}
		if w := o.ask("takeInvite", path, hash, search, held); !same(asJSON(map[string]any{"token": gotTok, "held": gotHeld}), w) {
			t.Fatalf("TakeInviteToken(%q, %q, %q, held %v) = %v held %v, TS %s", path, hash, search, held, gotTok, gotHeld, w)
		}
	}
	if valid < 200 {
		t.Fatalf("only %d valid tokens among the cases", valid)
	}
	t.Logf("3000 cases, %d valid tokens", valid)
}
