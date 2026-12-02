package app

import (
	"context"
	"crypto/ecdh"
	"encoding/json"
	"strings"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/console"
)

// p5PairFake serves the ceremony's outside world: the registry's join, the
// account's machines, and one machine's four pair routes.
type p5PairRegistry struct {
	join     console.Answer
	joinedTo *[4]string
	machines []console.AccountMachine
	reason   string

	armed, claim, reveal, result console.Answer
	posts                        []string
	machineID                    string
	box                          json.RawMessage
	phoneKey                     []byte
}

type p5PairHTTP struct{ r *p5PairRegistry }

func (h p5PairHTTP) Get(context.Context, string) console.Answer { return console.Answer{} }
func (h p5PairHTTP) Post(_ context.Context, path string, body any) console.Answer {
	h.r.posts = append(h.r.posts, path)
	switch path {
	case p5PairArmed:
		return h.r.armed
	case p5PairClaim:
		return h.r.claim
	case p5PairReveal:
		return h.r.reveal
	case p5PairResult:
		return h.r.result
	}
	return console.Answer{}
}

func p5PairDepsFor(r *p5PairRegistry, who p5BrowserWho, stages *[]string) p5PairDeps {
	var dev console.Device
	return p5PairDeps{
		registry: func(context.Context, string, string, any, map[string]string) console.Answer { return r.join },
		who:      func() p5BrowserWho { return who },
		freshDevice: func() error {
			return nil
		},
		device: func() (console.Device, error) {
			if dev == nil {
				d, err := console.NewKeyDevice("desktop", "Chrome")
				if err != nil {
					return nil, err
				}
				dev = d
			}
			return dev, nil
		},
		joined: func(token string, exp float64, username, deviceID string) {
			r.joinedTo = &[4]string{token, username, deviceID}
		},
		machines:      func(context.Context) ([]console.AccountMachine, string) { return r.machines, r.reason },
		machine:       func(string) console.HTTP { return p5PairHTTP{r} },
		consoleOrigin: "https://console.cookrew.dev",
		now:           func() float64 { return 1000 },
		sleep:         func(int) {},
		tell:          func(st p5PairStage) { *stages = append(*stages, st.kind) },
	}
}

const p5PairMachine = "6f1d0c3a-2b4e-4f5a-9c8d-0e1f2a3b4c5d"

// A phone typed a code: joined, found the computer, claimed it, showed the words,
// and opened the box the computer sealed.
func TestP5ConsolePairCeremony(t *testing.T) {
	r := &p5PairRegistry{machines: []console.AccountMachine{{ID: p5PairMachine, Online: true}, {ID: "sb", Online: true, Sandbox: &console.SandboxMark{}}}}
	r.join = console.Answer{Status: 201, Body: json.RawMessage(`{"token":"tok","exp":9e12,"username":"fixture","deviceId":"` + "x" + `"}`)}
	// The device is minted here, so the join's deviceId cannot be known before the call:
	// answer with the key's own id by reading it back from the join body the page sent.
	r.armed = console.Answer{Status: 200, Body: json.RawMessage(`{"armed":true,"machine":"` + p5PairMachine + `"}`)}

	var stages []string
	deps := p5PairDepsFor(r, p5BrowserWho{}, &stages)
	// The join's answer must carry this browser's device id: mint the key first.
	dev, _ := deps.device()
	r.join.Body = json.RawMessage(`{"token":"tok","exp":9e12,"username":"fixture","deviceId":"` + dev.Payload().ID + `"}`)

	// The Mac's half: a real key pair, the claim answer carrying its public key.
	macPriv, macPub, _ := p5PairNewKey()
	// The claim is answered for whatever key the page makes: build the answer when asked.
	r.reveal = console.Answer{Status: 200, Body: json.RawMessage(`{}`)}
	r.result = console.Answer{Status: 200, Body: json.RawMessage(`{"state":"waiting"}`)}

	// The page's own machine endpoint: claim answers with a key derived from the
	// phone key in the request, and the result seals a box the page can open.
	base := deps.machine
	deps.machine = func(id string) console.HTTP {
		return &p5SealingMachine{base: base(id), macPriv: macPriv, macPub: macPub, machine: id, posts: &r.posts}
	}

	last := p5PairWithCode(context.Background(), deps, "k7qm-3xra")
	if last.kind != "done" {
		t.Fatalf("the ceremony ended at %q: %+v (posts %v)", last.kind, last, r.posts)
	}
	if got := strings.Join(stages, " "); got != "checking joining finding words done" {
		t.Fatalf("stages %q", got)
	}
	if r.joinedTo == nil || r.joinedTo[0] != "tok" || r.joinedTo[1] != "fixture" {
		t.Fatalf("joined %v", r.joinedTo)
	}
	if last.url != "https://console.cookrew.dev/d/"+p5PairMachine+"#code=abc" {
		t.Fatalf("url %q", last.url)
	}
	// armed, claim, reveal, result — in that order, nothing else after the claim.
	var order []string
	for _, p := range r.posts {
		if len(order) == 0 || order[len(order)-1] != p {
			order = append(order, p)
		}
	}
	if got := strings.Join(order, " "); got != p5PairArmed+" "+p5PairClaim+" "+p5PairReveal+" "+p5PairResult {
		t.Fatalf("posts %v", order)
	}
}

// p5SealingMachine is the Mac: it takes the claim's key, answers its own, and
// seals the handoff to the phone's key once the reveal has come.
type p5SealingMachine struct {
	base    console.HTTP
	posts   *[]string
	macPriv *ecdh.PrivateKey
	macPub  []byte
	machine string
	phone   []byte
	nonce   []byte
	secret  []byte
	box     json.RawMessage
}

func (m *p5SealingMachine) Get(ctx context.Context, p string) console.Answer {
	return m.base.Get(ctx, p)
}
func (m *p5SealingMachine) Post(ctx context.Context, path string, body any) console.Answer {
	*m.posts = append(*m.posts, path)
	switch path {
	case p5PairClaim:
		rec, _ := body.(map[string]any)
		pub, _ := rec["pub"].(string)
		m.phone = decodeBase64Url(pub)
		m.nonce = p5PairRandom(p5PairNonceBytes)
		return console.Answer{Status: 200, Body: json.RawMessage(`{"ok":true,"machine":"` + m.machine + `","mac":"` +
			p5PairB64(m.macPub) + `","nonce":"` + p5PairB64(m.nonce) + `"}`)}
	case p5PairReveal:
		rec, _ := body.(map[string]any)
		if s, ok := rec["secret"].(string); ok {
			m.secret = decodeBase64Url(s)
		}
		return console.Answer{Status: 200, Body: json.RawMessage(`{}`)}
	case p5PairResult:
		// The Mac's side, sealed to the phone's key (the same box sealHandoff makes).
		in := p5PairWordsInput{phone: m.phone, mac: m.macPub, nonce: m.nonce, secret: m.secret}
		box := p5PairSeal(m.macPriv, in, &p5PairHandoff{URL: "https://console.cookrew.dev/d/" + m.machine + "#code=abc", Machine: m.machine})
		return console.Answer{Status: 200, Body: json.RawMessage(`{"state":"ready","box":` + string(box) + `}`)}
	}
	return m.base.Post(ctx, path, body)
}
