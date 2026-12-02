package app

import (
	"context"
	"encoding/json"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// p5SandboxHostsAPI is SandboxApi over this window's bridge: this computer's own
// over the owner link (sandbox:list / sandbox:create / sandbox:destroy, main's
// sandbox-host/), another machine's through the call it answers
// (zoom-fleet:call · api/sandboxes).
func (s *Store) p5SandboxHostsAPI() p5SandboxAPI {
	api := p5SandboxAPI{}
	if s.src == nil {
		return api
	}
	api.Machines = func(ctx context.Context) ([]p5SandboxMachine, bool) {
		raw, err := s.src.AccountMachines(ctx)
		if err != nil {
			return nil, false
		}
		var a struct {
			OK       bool               `json:"ok"`
			Machines []p5SandboxMachine `json:"machines"`
		}
		if json.Unmarshal(raw, &a) != nil || !a.OK {
			return nil, false
		}
		return a.Machines, true
	}
	if h, ok := s.src.(source.SandboxHosts); ok {
		api.List = func(ctx context.Context) (p5SandboxAnswer, bool) {
			raw, err := h.SandboxList(ctx)
			if err != nil {
				return p5SandboxAnswer{}, false
			}
			// null is the bridge saying this computer makes none.
			if len(raw) == 0 || string(raw) == "null" {
				return p5SandboxAnswer{}, false
			}
			return p5SandboxListAnswer(raw), true
		}
		api.Create = func(ctx context.Context, body map[string]any) p5SandboxAnswer {
			raw, err := h.SandboxCreate(ctx, body)
			if err != nil {
				return p5SandboxAnswer{}
			}
			return p5SandboxYesNo(raw)
		}
		api.Destroy = func(ctx context.Context, id string) p5SandboxAnswer {
			raw, err := h.SandboxDestroy(ctx, id)
			if err != nil {
				return p5SandboxAnswer{}
			}
			return p5SandboxYesNo(raw)
		}
	}
	if c, ok := s.src.(source.MachineCalls); ok {
		api.Call = func(ctx context.Context, machineID, method, route string, body map[string]any) (p5SandboxAnswer, bool) {
			a := c.CallMachine(ctx, machineID, method, route, body)
			return p5SandboxAnswer{Status: a.Status, Body: a.Body, OK: a.Status >= 200 && a.Status < 300}, true
		}
	}
	return api
}

// p5SandboxListAnswer reads sandboxList's answer: {ok: true, value: rows} or
// {ok: false, why}.
func p5SandboxListAnswer(raw json.RawMessage) p5SandboxAnswer {
	var a struct {
		OK    bool            `json:"ok"`
		Why   string          `json:"why"`
		Value json.RawMessage `json:"value"`
	}
	if json.Unmarshal(raw, &a) != nil {
		return p5SandboxAnswer{}
	}
	if !a.OK {
		return p5SandboxAnswer{Why: a.Why, HasWhy: a.Why != ""}
	}
	rows, ok := p5SandboxRowsOf(a.Value)
	if !ok {
		return p5SandboxAnswer{}
	}
	return p5SandboxAnswer{OK: true, Rows: rows}
}

// p5SandboxYesNo reads create's and destroy's answer: {ok: true, value} or {ok: false, why}.
func p5SandboxYesNo(raw json.RawMessage) p5SandboxAnswer {
	var a struct {
		OK  bool   `json:"ok"`
		Why string `json:"why"`
	}
	if json.Unmarshal(raw, &a) != nil {
		return p5SandboxAnswer{}
	}
	if !a.OK {
		return p5SandboxAnswer{Why: a.Why, HasWhy: a.Why != ""}
	}
	return p5SandboxAnswer{OK: true}
}
