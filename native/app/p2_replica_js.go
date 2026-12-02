//go:build js

package app

import (
	_ "embed"
	"syscall/js"
)

// The console's copy of a page, drawn over the canvas (p2_replica.go).
//
// stage.js is the renderer's own replica code (native/replica/stage.ts), bundled
// once and embedded: the copy is drawn by the same apply/surface/host modules
// the phone runs, not by a second implementation. It is handed to the page as a
// blob URL the first time a card needs it.

//go:embed p2_replica_stage.js
var p2ReplicaJS []byte

var (
	p2StageEl    js.Value // the div the stage lives in ("" until made)
	p2StageReady bool     // the bundle is loaded and mounted
	p2StageHost  js.Value // the element whose box we follow, for its page offset
)

// p2ReplicaFlagImpl: ?replicaStage=1 on the page, else the page's storage.
func p2ReplicaFlagImpl() bool {
	q := ""
	if boot := js.Global().Get("__p2BootSearch"); boot.Truthy() {
		q = boot.String() // the console's own boot copy: the router rewrites location after it
	}
	if loc := js.Global().Get("location"); loc.Truthy() && q == "" {
		q = loc.Get("search").String()
	}
	{
		if q != "" && p2HasParam(q, "replicaStage=1") {
			// The prototype's way in without a walk: ?replicaCard=<id> opens that card's page full
			// screen at boot, which is what puts the stage on something to draw.
			if id := p2Param(q, "replicaCard="); id != "" {
				p2ReplicaBootCard = id
			}
			return true
		}
	}
	ls := js.Global().Get("localStorage")
	if ls.Truthy() {
		if v := ls.Call("getItem", "cookrew.replica-stage"); v.Truthy() && v.String() == "1" {
			return true
		}
	}
	return false
}

// p2ReplicaBootCard is the card a link asked to open (p2ReplicaFlagImpl).
var p2ReplicaBootCard string

// p2Param is the value of key=k in a query string ("" when absent).
func p2Param(q, key string) string {
	for i := 0; i+len(key) <= len(q); i++ {
		if q[i:i+len(key)] != key {
			continue
		}
		rest := q[i+len(key):]
		for j := 0; j < len(rest); j++ {
			if rest[j] == '&' {
				return rest[:j]
			}
		}
		return rest
	}
	return ""
}

// p2HasParam is strings.Contains without pulling the world in.
func p2HasParam(s, sub string) bool {
	for i := 0; i+len(sub) <= len(s); i++ {
		if s[i:i+len(sub)] == sub {
			return true
		}
	}
	return false
}

// p2ReplicaPlace puts the stage on the card's face (or takes it away).
func (s *Store) p2ReplicaPlace() {
	js.Global().Set("__p2on", js.ValueOf(s.replica.on))
	js.Global().Set("__p2box", js.ValueOf(s.replica.box != nil))
	if !s.replica.on {
		return
	}
	doc := js.Global().Get("document")
	if !doc.Truthy() {
		return
	}
	if s.replica.box == nil {
		if p2StageEl.Truthy() {
			p2StageEl.Get("style").Set("display", "none")
		}
		return
	}
	if !p2StageEl.Truthy() {
		p2StageEl = doc.Call("createElement", "div")
		p2StageEl.Set("id", "p2-replica-stage")
		st := p2StageEl.Get("style")
		st.Set("position", "fixed")
		st.Set("left", "0px")
		st.Set("top", "0px")
		st.Set("overflow", "hidden")
		st.Set("background", "#fff")
		st.Set("borderRadius", "10px")
		st.Set("zIndex", "20")
		st.Set("pointerEvents", "auto")
		doc.Get("body").Call("appendChild", p2StageEl)
		p2StageReady = false
	}
	st := p2StageEl.Get("style")
	st.Set("display", "block")
	// The canvas's own place on the page: MyGo may not start at the origin.
	ox, oy := float32(0), float32(0)
	if host := p2StageHostOf(doc); host.Truthy() {
		r := host.Call("getBoundingClientRect")
		ox, oy = float32(r.Get("left").Float()), float32(r.Get("top").Float())
	}
	b := s.replica.box
	st.Set("left", p2Px(ox+b.x))
	st.Set("top", p2Px(oy+b.y))
	st.Set("width", p2Px(b.w))
	st.Set("height", p2Px(b.h))
	if !p2StageReady {
		p2StageLoad(s)
	}
}

func p2Px(v float32) string {
	i := int(v * 100)
	sign := ""
	if i < 0 {
		sign, i = "-", -i
	}
	s := sign + p2itoa(i/100) + "." + p2itoa2(i%100)
	return s + "px"
}

func p2itoa(v int) string {
	if v == 0 {
		return "0"
	}
	var b [12]byte
	i := len(b)
	for v > 0 {
		i--
		b[i] = byte('0' + v%10)
		v /= 10
	}
	return string(b[i:])
}

func p2itoa2(v int) string {
	if v < 10 {
		return "0" + p2itoa(v)
	}
	return p2itoa(v)
}

// p2StageHostOf is the element the canvas fills (MyGo's #mygo, else the body).
func p2StageHostOf(doc js.Value) js.Value {
	if el := doc.Call("getElementById", "mygo"); el.Truthy() {
		return el
	}
	return doc.Get("body")
}

// p2StageLoad bundles the page's replica code once and mounts it in the stage.
func p2StageLoad(s *Store) {
	p2StageReady = true
	// Run in the page rather than through a blob: the page's CSP need not allow one, and this
	// bundle is our own file, embedded in the binary it runs from.
	js.Global().Call("eval", string(p2ReplicaJS))
	go func() { p2StageMount(s) }()
}

// p2StageMount hands the stage element to the bundle, which puts the copy in it.
func p2StageMount(s *Store) {
	bundle := js.Global().Get("p2Replica")
	if !bundle.Truthy() {
		return
	}
	hooks := js.Global().Get("Object").New()
	hooks.Set("send", js.FuncOf(func(_ js.Value, args []js.Value) any {
		if len(args) > 0 {
			s.p2ReplicaSend(args[0].String())
		}
		return nil
	}))
	hooks.Set("phase", js.FuncOf(func(_ js.Value, args []js.Value) any {
		if len(args) > 0 {
			s.p2ReplicaPhase(args[0].String())
		}
		return nil
	}))
	hooks.Set("failed", js.FuncOf(func(_ js.Value, args []js.Value) any {
		if len(args) > 0 {
			s.replica.phase, s.replica.why = "picture", args[0].String()
		}
		return nil
	}))
	bundle.Call("mount", p2StageEl, hooks).Call("catch", js.FuncOf(func(_ js.Value, args []js.Value) any { return nil }))
}

// p2ReplicaFeed hands one message off the line to the copy.
func (s *Store) p2ReplicaFeed(json string) {
	if !s.replica.on || !p2StageEl.Truthy() {
		return
	}
	if b := js.Global().Get("p2Replica"); b.Truthy() {
		b.Call("take", json)
		s.replica.fed++
	}
}

// p2ReplicaSend is what the copy asks its Mac for (a resync, "native drawn").
func (s *Store) p2ReplicaSend(json string) {
	s.p2ReplicaLine().Send(json)
}

// p2ReplicaPhase is what the copy says it drew.
func (s *Store) p2ReplicaPhase(json string) {
	s.replica.phase = json
}
