package seal2

import (
	"bytes"
	"encoding/hex"
	"encoding/json"
	"os"
	"testing"
)

// The vectors scripts/seal-v2-vectors.mjs writes with node:crypto, a second
// implementation the TS and Swift clients check themselves against.
type vectors struct {
	Frames []struct {
		Name  string          `json:"name"`
		Value json.RawMessage `json:"value"`
		Bytes string          `json:"bytes"`
	} `json:"frames"`
	Code struct {
		Code, InitiatorPrivate, ResponderPrivate, InitiatorPublic, ResponderPublic, ID string
		Transcript, SessionID, SecretToResponder, SecretToInitiator, Confirm           string
		Hello                                                                          CodeHello
		Accept                                                                         Accept
		Finish                                                                         Finish
		Epochs                                                                         []struct {
			Epoch           uint64
			Secret, Key, IV string
		}
		Records []struct {
			Seq                             uint64
			Plain, ToResponder, ToInitiator string
		}
	} `json:"code"`
}

func unhex(t *testing.T, s string) []byte {
	t.Helper()
	b, err := hex.DecodeString(s)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func readVectors(t *testing.T) vectors {
	raw, err := os.ReadFile("../../../tests/fixtures/seal-v2-vectors.json")
	if err != nil {
		t.Fatal(err)
	}
	var v vectors
	if err := json.Unmarshal(raw, &v); err != nil {
		t.Fatal(err)
	}
	return v
}

func TestVectorsCodeHandshake(t *testing.T) {
	v := readVectors(t).Code
	code := unhex(t, v.Code)
	if got := hex.EncodeToString(CodeID(code)); got != v.ID {
		t.Fatalf("id %s, want %s", got, v.ID)
	}
	h, err := StartCode(code, unhex(t, v.InitiatorPrivate))
	if err != nil {
		t.Fatal(err)
	}
	if h.Hello.ID != v.Hello.ID || h.Hello.E != v.Hello.E || h.Hello.V != 1 || len(h.Hello.Vs) != 1 || h.Hello.Vs[0] != 2 {
		t.Fatalf("hello %+v, want %+v", h.Hello, v.Hello)
	}
	acc := AcceptCode(code, h.Hello, unhex(t, v.ResponderPrivate))
	if acc == nil || acc.Accept != v.Accept {
		t.Fatalf("accept %+v, want %+v", acc, v.Accept)
	}
	if hex.EncodeToString(acc.sched.transcript) != v.Transcript || acc.sched.sessionID != v.SessionID ||
		hex.EncodeToString(acc.sched.toResponder) != v.SecretToResponder || hex.EncodeToString(acc.sched.toInitiator) != v.SecretToInitiator ||
		hex.EncodeToString(acc.sched.confirm) != v.Confirm {
		t.Fatal("key schedule differs from the vectors")
	}
	raw, _ := json.Marshal(v.Accept)
	done := h.FinishWith(raw)
	if done == nil || done.Finish != v.Finish || done.Session.ID != v.SessionID {
		t.Fatalf("finish %+v, want %+v", done, v.Finish)
	}
	if !acc.Confirm(done.Finish) {
		t.Fatal("the responder did not take the vector's proof")
	}
	// A forged proof and a v1 answer are no session.
	bad, _ := json.Marshal(Accept{V: 2, E: v.Accept.E, Proof: v.Finish.Proof})
	h2, _ := StartCode(code, unhex(t, v.InitiatorPrivate))
	if h2.FinishWith(bad) != nil || h2.FinishWith(json.RawMessage(`{"e":"x","proof":"y"}`)) != nil {
		t.Fatal("a forged answer opened a session")
	}

	secret := unhex(t, v.SecretToResponder)
	for _, e := range v.Epochs {
		s := secret
		for range e.Epoch {
			s = NextEpochSecret(s)
		}
		key, iv := EpochKeyBytes(s)
		if hex.EncodeToString(s) != e.Secret || hex.EncodeToString(key) != e.Key || hex.EncodeToString(iv) != e.IV {
			t.Fatalf("epoch %d differs", e.Epoch)
		}
	}
	for _, r := range v.Records {
		plain := unhex(t, r.Plain)
		up := NewSession(v.SessionID, unhex(t, v.SecretToResponder), unhex(t, v.SecretToInitiator), ToResponder)
		up.next = r.Seq
		rec, err := up.Seal(plain)
		if err != nil || hex.EncodeToString(EncodeRecord(rec)) != r.ToResponder {
			t.Fatalf("record %d to the responder differs", r.Seq)
		}
		down := NewSession(v.SessionID, unhex(t, v.SecretToInitiator), unhex(t, v.SecretToResponder), ToInitiator)
		down.next = r.Seq
		rec, _ = down.Seal(plain)
		if hex.EncodeToString(EncodeRecord(rec)) != r.ToInitiator {
			t.Fatalf("record %d to the initiator differs", r.Seq)
		}
		// The initiator opens what came down, and a record moved to another number does not open.
		reader := &RecordReader{}
		recs, err := reader.Push(unhex(t, r.ToInitiator))
		if err != nil || len(recs) != 1 {
			t.Fatal("the reader did not cut the record")
		}
		if got := up.Open(recs[0]); !bytes.Equal(got, plain) {
			t.Fatalf("record %d did not open", r.Seq)
		}
		moved := recs[0]
		moved.Seq++
		if up.Open(moved) != nil {
			t.Fatal("a moved record opened")
		}
	}
}

func TestVectorsFrames(t *testing.T) {
	for _, f := range readVectors(t).Frames {
		raw := unhex(t, f.Bytes)
		got, ok := DecodeFrame(raw)
		if !ok {
			t.Fatalf("%s: did not decode", f.Name)
		}
		again, err := EncodeFrame(got)
		if err != nil || !bytes.Equal(again, raw) {
			t.Fatalf("%s: encodes to %x, want %x (%v)", f.Name, again, raw, err)
		}
		var want struct {
			Kind   string `json:"kind"`
			Stream uint32 `json:"stream"`
		}
		_ = json.Unmarshal(f.Value, &want)
		if got.Kind.String() != want.Kind || got.Stream != want.Stream {
			t.Fatalf("%s: read as %s/%d", f.Name, got.Kind, got.Stream)
		}
	}
}
