//go:build !js

package main

import (
	"context"
	"encoding/json"
	"log"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// A CARD'S PAGE STORAGE, SEEDED (owner 12-19: Telegram on the phone stayed on
// its sign-in page though the Mac's card is signed in). Some sites keep their
// sign-in in localStorage, not cookies (Telegram Web's auth keys), so the
// cookies alone leave the phone signed out. A web view that can run a script at
// document start (a phone's) starts with the Mac card's localStorage of the
// card's own origin, written before the site's scripts read it: once per view
// (its tab's sessionStorage remembers), so the page's own writes stand after.

// seededHost is a window whose web views can run a script at document start.
type seededHost interface {
	NewSeededView(card, preload string) (nativeView, error)
}

// seedMark is the tab's sessionStorage key saying its storage was seeded.
const seedMark = "cookrew.seeded"

// seedScript writes st's items into the page's localStorage at document start,
// on st's origin only, once per tab; "" when there is nothing to seed.
func seedScript(st *source.PageStorage) string {
	if st == nil || st.Origin == "" || len(st.Items) == 0 {
		return ""
	}
	data, err := json.Marshal(struct {
		O string      `json:"o"`
		I [][2]string `json:"i"`
	}{st.Origin, st.Items})
	if err != nil {
		return ""
	}
	return `(function(s){try{if(location.origin!==s.o||sessionStorage.getItem("` + seedMark + `"))return;` +
		`for(var i=0;i<s.i.length;i++)localStorage.setItem(s.i[i][0],s.i[i][1]);` +
		`sessionStorage.setItem("` + seedMark + `","1")}catch(e){}})(` + string(data) + `);`
}

// newView makes the card's web view in host, seeded with its page's storage
// where host can and the card's line gives it (off the UI thread).
func (n *nativeSet) newView(p *nativePage, host nativeHost) (nativeView, error) {
	if seeded, ok := host.(seededHost); ok {
		if script := n.seedFor(p); script != "" {
			return seeded.NewSeededView(p.card, script)
		}
	}
	return host.NewView(p.card)
}

// seedFor is the card's page storage as a seed script; "" when there is none.
func (n *nativeSet) seedFor(p *nativePage) string {
	st, ok := p.cardCookies().(source.CardStorage)
	if !ok {
		return ""
	}
	// A Mac whose card Chrome is down starts it first (card-signin.ts · liveStorage).
	ctx, cancel := context.WithTimeout(n.ctx, 12*time.Second)
	defer cancel()
	storage, err := st.CardStorage(ctx, p.card)
	if err != nil {
		log.Printf("cookrew: card %s page storage for its web view: %v", p.card, err)
		return ""
	}
	return seedScript(storage)
}
