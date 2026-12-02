//go:build js

package app

import (
	_ "embed"
	"encoding/json"
	"fmt"
	"syscall/js"

	"github.com/egoist/mygo/ui"
)

//go:embed p2_replica_stage.js
var p2ReplicaJS string

//go:embed p2_replica_fixture.json
var p2ReplicaFixture string

var p2Stage js.Value
var p2StageHooks []js.Func

func p2ReplicaFlag() (bool, string, bool, bool) {
	global := js.Global()
	search := global.Get("__p2BootSearch")
	if !search.Truthy() {
		search = global.Get("location").Get("search")
	}
	params := global.Get("URLSearchParams").New(search)
	return params.Call("get", "replicaStage").String() == "1", params.Call("get", "replicaCard").String(), p2ReplicaLoopback(),
		params.Call("get", "replicaFixture").String() == "1"
}

// p2ReplicaLoopback: the page is served from this machine (the fixture), not a relay.
func p2ReplicaLoopback() bool {
	host := js.Global().Get("location").Get("hostname").String()
	return host == "127.0.0.1" || host == "localhost" || host == "[::1]"
}

func (s *Store) p2ReplicaCall(method string, args ...any) {
	if bundle := js.Global().Get("p2Replica"); bundle.Truthy() {
		bundle.Call(method, args...)
	}
}

// p2ReplicaFixtureFeed hands the copy the recorded page, once its socket exists.
func (s *Store) p2ReplicaFixtureFeed() {
	hello, _ := json.Marshal(map[string]any{"t": "rhello", "v": 1, "gen": 1, "title": "Replica fixture", "vw": 640, "vh": 420})
	snap, err := json.Marshal(map[string]any{"t": "rsnap", "gen": 1, "part": 0, "parts": 1, "data": p2ReplicaFixture})
	if err != nil {
		return
	}
	s.p2ReplicaCall("take", string(hello))
	s.p2ReplicaCall("take", string(snap))
}

func (s *Store) p2ReplicaRemove() {
	s.p2ReplicaCall("unmount")
	if p2Stage.Truthy() {
		p2Stage.Call("remove")
		p2Stage = js.Undefined()
	}
	for _, f := range p2StageHooks {
		f.Release()
	}
	p2StageHooks = nil
}

func (s *Store) p2ReplicaRect(card string, r ui.Rect) {
	if !s.replica.on {
		return
	}
	if s.replica.card != card {
		s.p2ReplicaClose()
		s.p2ReplicaRemove()
		s.replica.card = card
	}
	fresh := !p2Stage.Truthy()
	doc := js.Global().Get("document")
	if fresh {
		p2Stage = doc.Call("createElement", "div")
		p2Stage.Set("id", "p2-replica-stage")
		style := p2Stage.Get("style")
		style.Set("position", "fixed")
		style.Set("overflow", "hidden")
		style.Set("visibility", "hidden")
		style.Set("zIndex", "20")
		doc.Get("body").Call("appendChild", p2Stage)
	}
	style := p2Stage.Get("style")
	style.Set("left", fmt.Sprintf("%gpx", r.X))
	style.Set("top", fmt.Sprintf("%gpx", r.Y))
	style.Set("width", fmt.Sprintf("%gpx", r.W))
	style.Set("height", fmt.Sprintf("%gpx", r.H))
	if !fresh {
		return
	}
	if !js.Global().Get("p2Replica").Truthy() {
		js.Global().Call("eval", p2ReplicaJS)
	}
	hooks := js.Global().Get("Object").New()
	add := func(name string, fn func([]js.Value)) {
		f := js.FuncOf(func(_ js.Value, args []js.Value) any { fn(args); return nil })
		p2StageHooks = append(p2StageHooks, f)
		hooks.Set(name, f)
	}
	add("open", func(args []js.Value) {
		if s.replica.fixture {
			// The copy is ready for its line: hand it the recorded page instead (p2_replica_fixture.json).
			s.p2ReplicaFixtureFeed()
			return
		}
		s.p2ReplicaOpen(args[0].String())
	})
	add("send", func(args []js.Value) {
		var msg map[string]any
		if s.replica.line != nil && json.Unmarshal([]byte(args[0].String()), &msg) == nil {
			s.replica.line.Send(msg)
		}
	})
	add("close", func([]js.Value) { s.p2ReplicaClose() })
	s.p2ReplicaCall("mount", p2Stage, card, hooks)

}
