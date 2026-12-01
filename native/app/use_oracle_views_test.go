package app

import (
	"crypto/ecdh"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"math/rand"
	"reflect"
	"strings"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// The views' words against the renderer's markup, and the unlock's arithmetic
// against WebCrypto (parity/oracle/use.mjs).

func TestUseViewsMatchRenderer(t *testing.T) {
	g := useGen{rand.New(rand.NewSource(66))}
	type check struct {
		call oracleCall
		ours func() []string
	}
	var checks []check
	add := func(fn string, ours func() []string, args ...any) {
		checks = append(checks, check{oracleCall{Fn: fn, Args: args}, ours})
	}
	now := float64(nowMs())
	for i := 0; i < 250; i++ {
		where, reach := g.pick("here", "away").(string), g.pick("ready", "unpaired").(string)
		c := g.control()
		if g.r.Intn(2) == 0 {
			c["until"] = now + float64(g.r.Intn(900_000))
		}
		cc := parseCardControl(c)
		conn := g.pick("live", "stalled", "reconnecting").(string)
		errText, notice := g.pick("", "", "refused 中").(string), g.pick("", "", "Copied 😀").(string)
		zoomed, setUp := g.r.Intn(2) == 0, g.r.Intn(2) == 0
		place := g.pick("row", "pill").(string)
		var band any
		if g.r.Intn(3) > 0 {
			band = map[string]any{"place": place, "rect": map[string]any{"left": 0, "top": 0, "width": 300, "height": 44}}
		} else {
			place = "row"
		}
		// "now" is passed through: the minutes are the renderer's arithmetic, not a clock read.
		p := barProps{Model: remoteBar(cc, where, reach, conn, now), Place: place, Connection: conn, Error: errText, Notice: notice, Zoomed: zoomed, SetUpButton: setUp, Band: band != nil}
		props := map[string]any{"control": cc, "where": where, "reach": reach, "connection": conn, "zoomed": zoomed, "now": now,
			"error": nilIfEmpty(errText), "notice": nilIfEmpty(notice), "busy": false, "band": band, "setUpButton": setUp}
		add("barView", func() []string { return lineTexts(barLines(p)) }, props)

		raw := g.state()
		raw["lastSeenAt"] = nil // the panel reads the clock itself
		if raw["id"] == "stopped" {
			raw["until"] = nil
		}
		st := parseRemoteState(raw)
		if st != nil {
			said := g.pick("", "Restarting Cookrew…").(string)
			add("panelView", func() []string { return lineTexts(panelLines(remoteView(st, where, now, reach), said)) }, st, where, reach, nilIfEmpty(said))
			conf := restartConfirm(st.Build, where)
			add("confirmView", func() []string { return lineTexts(confirmLines(conf)) }, conf)
		}
		var rows []remoteSessionRow
		for j := 0; j < 1+g.r.Intn(3); j++ {
			rows = append(rows, remoteSessionRow{Key: fmt.Sprint(j), Who: g.word() + "x", CardName: g.word() + "y", Mode: g.pick("watching", "controlling").(string)})
		}
		hv := remoteHostView{Rows: rows, Awake: g.r.Intn(2) == 0}
		hp := g.pick("darwin", "linux").(string)
		add("hostBannerView", func() []string { return lineTexts(hostBannerLines(hostWords(hv, hp))) }, hv, hp)
		ge := g.pick("", "No such window 中").(string)
		add("goneView", func() []string { return lineTexts(goneLines(ge)) }, nilIfEmpty(ge))

		list := g.list()
		if r, ok := list["remote"].(map[string]any); ok && r["id"] == "stopped" {
			r["until"] = nil
		}
		load := sourceLoad{Status: "ready", List: parseSourceList(list)}
		loadRaw := map[string]any{"status": "ready", "list": list}
		if g.r.Intn(6) == 0 {
			load, loadRaw = sourceLoad{Status: "loading"}, map[string]any{"status": "loading"}
		} else if g.r.Intn(6) == 0 {
			load, loadRaw = sourceLoad{Status: "failed", Error: "nope İ"}, map[string]any{"status": "failed", "error": "nope İ"}
		}
		sp := sourceSheetProps{Load: load, Tab: g.pick("windows", "screens", "phone").(string), Replacing: g.r.Intn(3) == 0, PhoneScreen: g.r.Intn(2) == 0,
			Error: g.pick("", "", "This client cannot open a window").(string), RemoteDesktop: g.r.Intn(2) == 0, Where: where, Reach: reach, ActNote: g.pick("", "Waking the display…").(string), Now: now}
		add("sourceSheetView", func() []string { return lineTexts(sourceSheetLines(sp)) }, map[string]any{"load": loadRaw, "tab": sp.Tab, "replacing": sp.Replacing,
			"phoneScreen": sp.PhoneScreen, "busy": false, "error": nilIfEmpty(sp.Error), "remoteDesktop": sp.RemoteDesktop, "where": where, "reach": reach,
			"actNote": nilIfEmpty(sp.ActNote), "actBusy": false})

		words := []string{"abandon", "zoo", g.word()}
		up := unlockSheetProps{NeedsCode: g.r.Intn(3) == 0, Stale: g.r.Intn(2) == 0, Changed: g.r.Intn(2) == 0, CanRemember: g.r.Intn(2) == 0, SetUp: g.r.Intn(2) == 0,
			Trust: g.pick("", "new", "same", "changed").(string), Saved: g.r.Intn(2) == 0, Busy: g.r.Intn(4) == 0, Error: g.pick("", "Wrong password.").(string)}
		var wordsArg any
		if g.r.Intn(4) > 0 {
			up.Words, wordsArg = words, words
		}
		add("unlockSheetView", func() []string { return lineTexts(unlockSheetLines(up)) }, map[string]any{"needsCode": up.NeedsCode, "stale": up.Stale, "changed": up.Changed,
			"canRemember": up.CanRemember, "setUp": up.SetUp, "trust": nilIfEmpty(up.Trust), "words": wordsArg, "saved": up.Saved, "busy": up.Busy,
			"error": nilIfEmpty(up.Error), "password": "", "remember": false})
		ph := grantPhase{Kind: g.pick("starting", "waiting", "done", "failed").(string), Words: words[:2], By: g.pick("", "Ana’s iPhone").(string), Message: "Not allowed, by 中."}
		phRaw := map[string]any{"kind": ph.Kind, "words": ph.Words, "by": nilIfEmpty(ph.By), "message": ph.Message}
		add("grantSheetView", func() []string { return lineTexts(grantSheetLines(ph)) }, phRaw)
		ask := grantPending{ID: "g", Name: g.word() + "!", Words: words, AskedAt: 1, Until: 2}
		pe := g.pick("", "Expired.").(string)
		add("grantPromptView", func() []string { return lineTexts(grantPromptLines(ask, pe)) }, ask, nilIfEmpty(pe))
		comp, typed := g.pick("", "", "にほ").(string), g.pick("", "ab😀", "İ").(string)
		mode := g.pick("text", "numeric", "decimal", "tel", "email", "url", "search", "password").(string)
		var note *string
		if g.r.Intn(4) == 0 {
			note = ptr("Copied")
		}
		add("keyBarView", func() []string { return lineTexts(keyBarLines(comp, typed, mode, note)) }, comp, typed, mode, note)
	}
	calls := make([]oracleCall, len(checks))
	for i, c := range checks {
		calls[i] = c.call
	}
	answers := askUseOracle(t, calls)
	bad := 0
	for i, c := range checks {
		var want []string
		if err := json.Unmarshal(answers[i], &want); err != nil {
			t.Fatalf("%s: %s", c.call.Fn, answers[i])
		}
		got := c.ours()
		if !reflect.DeepEqual(want, got) {
			bad++
			if bad <= 6 {
				a, _ := json.Marshal(c.call.Args)
				t.Errorf("%s(%s)\n renderer: %q\n ours:     %q", c.call.Fn, a, want, got)
			}
		}
	}
	if bad > 0 {
		t.Fatalf("%d of %d views differ", bad, len(checks))
	}
	t.Logf("%d views agree", len(checks))
}

func nilIfEmpty(s string) any {
	if s == "" {
		return nil
	}
	return s
}

func TestUnlockCryptoMatchesRenderer(t *testing.T) {
	g := useGen{rand.New(rand.NewSource(606))}
	var calls []oracleCall
	var ours []any
	add := func(v any, fn string, args ...any) {
		calls = append(calls, oracleCall{Fn: fn, Args: args})
		ours = append(ours, v)
	}
	for i := 0; i < 300; i++ {
		k, n := g.word()+fmt.Sprint(i), grantNonce()
		add(commitmentOf(k, n), "commitmentOf", k, n)
		r := grantRecord{ID: g.word(), MacKey: g.word(), MacNonce: "a", UnlockKey: g.word(), PhoneKey: k, PhoneNonce: n}
		d := grantDigest(r)
		add(hex.EncodeToString(d), "grantDigest", map[string]any{"id": r.ID, "macKey": r.MacKey, "macNonce": r.MacNonce, "unlockKey": r.UnlockKey, "phoneKey": r.PhoneKey, "phoneNonce": r.PhoneNonce})
		short := d[:g.r.Intn(len(d))+1]
		add(fingerprintWordsOf(short), "wordsOfDigest", hex.EncodeToString(short))
		add(wordsOfGrant(d), "wordsOfGrant", hex.EncodeToString(d))
		b := make([]byte, g.r.Intn(50))
		g.r.Read(b)
		s := b64u(b)
		switch g.r.Intn(6) {
		case 0:
			s += "="
		case 1:
			s = strings.ReplaceAll(s, "A", " ")
		case 2:
			s += "=="
		case 3:
			s = s + "中"
		}
		var dec any
		if out := decodeBase64Url(s); out != nil {
			dec = hex.EncodeToString(out)
		}
		add(dec, "decodeBase64Url", s)
		var w any
		if words, err := wordsOfKey(s); err == nil {
			w = words
		} else {
			w = map[string]any{"error": err.Error()}
		}
		add(w, "wordsOfKey", s)
		code := b64u(append(b, make([]byte, 32)...)[:32])
		link := g.pick("https://cookrew.dev/c#code="+code, "https://x.test/#/pair?code="+code+"&t=1", "cookrew://open#code="+code, "#code="+code,
			"  https://a.b/#t=1&code="+code+"  ", "https://a.b/#code=short", "not a link 中", "https://a.b/?code="+code).(string)
		var got any
		if c := connectCodeFromInput(link); c != "" {
			got = c
		}
		add(got, "connectCodeFromInput", link)
	}
	for _, said := range []map[string]any{
		{"ok": true, "state": "waiting"}, {"ok": true, "state": "denied", "by": "Ana 中"}, {"ok": true, "state": "denied"},
		{"ok": true, "state": "expired"}, {"ok": false, "error": "No such grant."}, {"ok": true, "state": "allowed", "sealed": "garbage"}, {"ok": true, "state": "allowed"},
	} {
		var st grantStatus
		b, _ := json.Marshal(said)
		json.Unmarshal(b, &st)
		p := grantPollOf(st, func(string) string { return "" })
		v := map[string]any{"kind": p.Kind}
		if p.Message != "" {
			v["message"] = p.Message
		}
		add(v, "pollGrantOf", said)
	}
	answers := askUseOracle(t, calls)
	bad := 0
	for i := range calls {
		want, got := canon(decode(answers[i])), canonOf(t, ours[i])
		if !reflect.DeepEqual(want, got) {
			bad++
			if bad <= 8 {
				a, _ := json.Marshal(calls[i].Args)
				t.Errorf("%s(%s)\n renderer: %s\n ours:     %s", calls[i].Fn, a, answers[i], mustJSON(got))
			}
		}
	}
	if bad > 0 {
		t.Fatalf("%d of %d differ", bad, len(calls))
	}

	// Sealed by the renderer, opened by us; sealed by us, opened by the renderer (and as the Mac opens it).
	for _, code := range []string{"Zm9vYmFyYmF6cXV4cXV1eHh4eHh4eHh4eHh4eHh4eHh", "中文 😀 İ"} {
		var s struct{ MacKey, PhoneKey, PhoneD, Digest, Sealed string }
		json.Unmarshal(askUseOracle(t, []oracleCall{{Fn: "grantSeal", Args: []any{code}}})[0], &s)
		d, _ := hex.DecodeString(s.Digest)
		priv, err := ecdh.X25519().NewPrivateKey(decodeBase64Url(s.PhoneD))
		if err != nil {
			t.Fatal(err)
		}
		if got := openGrantCode(priv, s.MacKey, d, s.Sealed); got != code {
			t.Fatalf("openGrantCode = %q, want %q", got, code)
		}
		if got := openGrantCode(priv, s.MacKey, d[1:], s.Sealed); got != "" {
			t.Fatalf("a wrong digest opened it: %q", got)
		}
		mac, _ := ecdh.X25519().GenerateKey(nil)
		sealed, err := sealGrantCode(mac, spkiOf(priv.PublicKey()), d, code)
		if err != nil {
			t.Fatal(err)
		}
		var opened string
		json.Unmarshal(askUseOracle(t, []oracleCall{{Fn: "grantOpen", Args: []any{b64u(priv.Bytes()), b64u(priv.PublicKey().Bytes()), spkiOf(mac.PublicKey()), s.Digest, sealed}}})[0], &opened)
		if opened != code {
			t.Fatalf("renderer opened %q, want %q", opened, code)
		}
	}
	var pair struct {
		Key string
		Jwk map[string]any
	}
	json.Unmarshal(askUseOracle(t, []oracleCall{{Fn: "macPair"}})[0], &pair)
	for _, info := range []string{unlockInfo, rememberInfo} {
		msg := `{"c":"ch","p":"pässwörd 中 😀","z":"000"}`
		sealed, err := sealForMac(pair.Key, msg, info)
		if err != nil {
			t.Fatal(err)
		}
		var opened string
		json.Unmarshal(askUseOracle(t, []oracleCall{{Fn: "macOpen", Args: []any{pair.Jwk, sealed, info}}})[0], &opened)
		if opened != msg {
			t.Fatalf("the Mac opened %q, want %q", opened, msg)
		}
	}
	t.Logf("%d cases agree, and both seals open on the other side", len(calls))
}

var _ = source.RemoteState{}
