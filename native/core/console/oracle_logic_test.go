package console

import (
	"encoding/json"
	"math/rand"
	"testing"
)

func randomValue(r *rand.Rand) any {
	return pick[any](r, nil, true, false, 0, 12.5, -1, rstr(r, 4), "", "  ", "darwin", "win32", "laptop", []any{}, map[string]any{})
}

func randomRow(r *rand.Rand) any {
	if r.Intn(15) == 0 {
		return randomValue(r)
	}
	row := map[string]any{}
	set := func(k string, v func() any) {
		if r.Intn(4) != 0 {
			row[k] = v()
		}
	}
	set(pick(r, "id", "deviceId"), func() any { return pick[any](r, pick(r, someIDs...), rstr(r, 3), randomValue(r)) })
	set("name", func() any { return pick[any](r, rstr(r, 5), "Studio İ", "工作区 😀", randomValue(r)) })
	set("online", func() any { return pick[any](r, true, false, randomValue(r)) })
	set("lastSeenAt", func() any { return randomValue(r) })
	set("appVersion", func() any { return pick[any](r, "0.6.9", "0.5.0", randomValue(r)) })
	set("signedIn", func() any { return randomValue(r) })
	set("profile", func() any {
		return map[string]any{"kind": randomValue(r), "os": pick[any](r, "darwin", "linux", "win32", randomValue(r)), "model": randomValue(r),
			"arch": randomValue(r), "cpus": randomValue(r), "evidence": []any{rstr(r, 3), 1, randomValue(r)}}
	})
	set("workspaces", func() any {
		return []any{map[string]any{"id": randomValue(r), "name": randomValue(r)}, map[string]any{"id": "w1", "name": rstr(r, 300)}, randomValue(r)}
	})
	set("sandbox", func() any {
		return map[string]any{"by": pick[any](r, pick(r, someIDs...), randomValue(r)), "at": randomValue(r),
			"hostedBy": map[string]any{"account": randomValue(r), "orderId": pick[any](r, "o1", randomValue(r))}}
	})
	return row
}

func TestMachinesOracle(t *testing.T) {
	o := newOracle(t)
	r := rand.New(rand.NewSource(11))
	diffs := 0
	for i := 0; i < 3000 && diffs < 10; i++ {
		var rows any = []any{randomRow(r), randomRow(r), randomRow(r)}
		if r.Intn(20) == 0 {
			rows = randomValue(r)
		}
		current := pick(r, "", someIDs[0], someIDs[1])
		raw := asJSON(rows)
		var want json.RawMessage
		if current == "" {
			want = o.ask("machines", rows, nil)
		} else {
			want = o.ask("machines", rows, current)
		}
		got := ParseAccountMachines(raw, current)
		var gotJSON json.RawMessage = asJSON(got)
		if got == nil {
			gotJSON = json.RawMessage("null")
		}
		if !same(gotJSON, want) {
			diffs++
			t.Errorf("ParseAccountMachines(%s)\n got %s\n TS  %s", raw, gotJSON, want)
			continue
		}
		// Each parsed row's standing, under every gate and block.
		for _, m := range got {
			open, read := r.Intn(2) == 0, r.Intn(2) == 0
			var block *Block
			at := map[string]any{"open": open, "read": read, "block": nil}
			if r.Intn(3) != 0 {
				block = &Block{Kind: pick(r, "refused", "page", "offline", "needs-proof", "no-device"), Message: pick(r, "", rstr(r, 4), rstr(r, 200))}
				at["block"] = map[string]any{"kind": block.Kind, "message": block.Message}
			}
			standing, say := StandingOf(m, open, read, block)
			var sayV any = say
			if standing == "locked" || standing == "live" || standing == "reading" {
				sayV = nil
			}
			w := o.ask("standing", m, at)
			if !same(asJSON(map[string]any{"standing": standing, "say": sayV}), w) {
				diffs++
				t.Errorf("StandingOf(%s, %v) = %s %q, TS %s", asJSON(m), at, standing, say, w)
			}
		}
	}
}

func TestDecideViewOracle(t *testing.T) {
	o := newOracle(t)
	r := rand.New(rand.NewSource(13))
	ids := []string{someIDs[0], someIDs[2]}
	for i := 0; i < 4000; i++ {
		route := pick(r, DevicesRoute, Route{Kind: "machine", Machine: pick(r, ids...), Side: "agents"}, InviteRoute,
			Route{Kind: "devices", SelectedSandbox: pick(r, ids...)})
		machines := []NavMachine{}
		for _, id := range ids {
			if r.Intn(3) != 0 {
				machines = append(machines, NavMachine{id, pick(r, "Studio", "İ 中文"), pick(r, "live", "reading", "locked", "offline", "blocked"), pick(r, "", "Open Cookrew on Studio.")})
			}
		}
		entered := pick(r, "", ids[0], ids[1])
		var door *Door
		if r.Intn(3) != 0 {
			door = &Door{Machine: pick(r, ids...), State: pick(r, "asking", "open", "refused"), Message: pick(r, "", "no")}
		}
		session, gate, status := pick(r, StatusStarting, StatusOut, StatusIn, StatusIn), pick(r, "unknown", "closed", "open", "open"), pick(r, "loading", "ready", "failed", "ready")
		view, act := DecideView(session, gate, route, status, machines, entered, door)

		tsMachines := []any{}
		for _, m := range machines {
			var say any
			if m.Say != "" {
				say = m.Say
			}
			tsMachines = append(tsMachines, map[string]any{"id": m.ID, "name": m.Name, "standing": m.Standing, "say": say})
		}
		var tsDoor, tsEntered any
		if door != nil {
			d := map[string]any{"machine": door.Machine, "state": door.State}
			if door.Message != "" {
				d["message"] = door.Message
			}
			tsDoor = d
		}
		if entered != "" {
			tsEntered = entered
		}
		tsRoute := map[string]any{"kind": route.Kind}
		if route.SelectedSandbox != "" {
			tsRoute["selectedSandbox"] = route.SelectedSandbox
		}
		if route.Kind == "machine" {
			tsRoute = map[string]any{"kind": "machine", "machine": route.Machine, "workspace": nil, "agent": nil, "side": "agents"}
		}
		input := map[string]any{"session": map[string]any{"status": session, "username": "drej"}, "gate": gate, "route": tsRoute,
			"devices": map[string]any{"status": status, "machines": tsMachines, "error": nil}, "entered": tsEntered, "door": tsDoor}
		w := o.ask("decide", input)
		gv := map[string]any{"kind": view.Kind}
		switch view.Kind {
		case "devices":
			gv["wants"] = nil
			if view.Wants != "" {
				gv["wants"] = view.Wants
			}
			if view.SelectedSandbox != "" {
				gv["selectedSandbox"] = view.SelectedSandbox
			}
		case "entering", "machine":
			gv["machine"] = view.Machine
		}
		ga := map[string]any{"kind": act.Kind}
		switch act.Kind {
		case "open-door", "enter":
			ga["machine"] = act.Machine
		case "back":
			ga["notice"] = act.Notice
		}
		if !same(asJSON(map[string]any{"view": gv, "act": ga}), w) {
			t.Fatalf("DecideView(%s)\n got %s %s\n TS  %s", asJSON(input), asJSON(gv), asJSON(ga), w)
		}
	}
}

func TestDeviceIDOracle(t *testing.T) {
	o := newOracle(t)
	for i := 0; i < 200; i++ {
		d, err := NewKeyDevice("browser", "x")
		if err != nil {
			t.Fatal(err)
		}
		jwk := d.Payload().JWK
		if w := o.ask("deviceId", jwk); !same(asJSON(d.Payload().ID), w) {
			t.Fatalf("DeviceIDFrom(%v) = %s, TS %s", jwk, d.Payload().ID, w)
		}
	}
}
