package rtcplane

import (
	"encoding/json"
	"os"
	"reflect"
	"strings"
	"testing"
)

// tsVectors is testdata/ts_vectors.json: what the Mac's own TypeScript
// (src/shared/relay-frame.ts, src/shared/rtc-bind.ts) printed for fixed inputs,
// run once with vite-node. The Go here must agree with every line of it.
type tsVectors struct {
	JWK       json.RawMessage `json:"jwk"`
	Device    string          `json:"device"`
	OfferSDP  string          `json:"offerSdp"`
	AnswerSDP string          `json:"answerSdp"`
	Bind      json.RawMessage `json:"bind"`
	Message   string          `json:"message"`

	Fingerprints map[string]struct {
		SDP   string  `json:"sdp"`
		Canon *string `json:"canon"`
	} `json:"fingerprints"`
	Frames, Refused, Accepted []struct {
		Raw     string          `json:"raw"`
		Decoded json.RawMessage `json:"decoded"`
	}
}

func loadVectors(t *testing.T) tsVectors {
	t.Helper()
	raw, err := os.ReadFile("testdata/ts_vectors.json")
	if err != nil {
		t.Fatal(err)
	}
	var v tsVectors
	if err := json.Unmarshal(raw, &v); err != nil {
		t.Fatal(err)
	}
	return v
}

func sameJSON(t *testing.T, got, want string) bool {
	t.Helper()
	var a, b any
	if err := json.Unmarshal([]byte(got), &a); err != nil {
		t.Fatalf("not JSON: %q", got)
	}
	if err := json.Unmarshal([]byte(want), &b); err != nil {
		t.Fatalf("not JSON: %q", want)
	}
	return reflect.DeepEqual(a, b)
}

func TestDecodeAgreesWithTheMac(t *testing.T) {
	v := loadVectors(t)
	if len(v.Frames) == 0 || len(v.Refused) == 0 || len(v.Accepted) == 0 {
		t.Fatal("the vectors are empty")
	}
	for _, c := range append(v.Frames, v.Accepted...) {
		f, ok := Decode(c.Raw)
		if !ok {
			t.Errorf("refused a frame the Mac reads: %.80s", c.Raw)
			continue
		}
		// What Go read, written again, is what the Mac's decodeFrame returned.
		if !sameJSON(t, Encode(f), string(c.Decoded)) {
			t.Errorf("read %.80s as %s, the Mac as %s", c.Raw, Encode(f), c.Decoded)
		}
	}
	for _, c := range v.Refused {
		if string(c.Decoded) != "null" {
			t.Fatalf("the vector says the Mac reads %q", c.Raw)
		}
		if f, ok := Decode(c.Raw); ok {
			t.Errorf("read a frame the Mac refuses: %.80s as %+v", c.Raw, f)
		}
	}
}

func TestEncodeIsTheMacsOwnJSON(t *testing.T) {
	v := loadVectors(t)
	frames := []Frame{
		{T: TOpen, ID: "r1", Method: "POST", Path: "/api/x?y=1", Headers: map[string]string{"content-type": "application/json"}},
		{T: TBody, ID: "r1", Data: "aGk=", Done: true},
		{T: TBody, ID: "r1"},
		{T: THead, ID: "r1", Status: 200, Headers: map[string]string{"set-cookie": "a=1\nb=2"}},
		{T: TChunk, ID: "r1", Data: "aGk="},
		{T: TEnd, ID: "r1"},
		{T: TAbort, ID: "r1", Reason: "busy"},
		{T: TReady, Name: "192.168.1.20"},
		{T: TPing, At: 1766239200123},
		{T: TPong, At: 1766239200123},
	}
	if len(frames) != len(v.Frames) {
		t.Fatalf("%d frames here, %d in the vectors", len(frames), len(v.Frames))
	}
	for i, f := range frames {
		// The very text, member order and all: the Mac tells a ping, an end and
		// an abort by how the frame begins (rtc-peer.ts), never by reading it.
		if Encode(f) != v.Frames[i].Raw {
			t.Errorf("wrote %s, the Mac writes %s", Encode(f), v.Frames[i].Raw)
		}
		if !strings.HasPrefix(Encode(f), `{"t":"`+f.T+`"`) {
			t.Errorf("%s does not begin with its kind", Encode(f))
		}
	}
	// Text is written as JSON.stringify writes it, and several headers in one order every time.
	odd := Encode(Frame{T: TOpen, ID: "a", Method: "GET", Path: "/a?b=<1>&c=\"q\"", Headers: map[string]string{"b": "2", "a": "é\n"}})
	if odd != `{"t":"open","id":"a","method":"GET","path":"/a?b=<1>&c=\"q\"","headers":{"a":"é\n","b":"2"}}` {
		t.Errorf("wrote %s", odd)
	}
	// A request with no headers still says so: the Mac refuses an `open` without the member.
	if !strings.Contains(Encode(Frame{T: TOpen, ID: "a", Method: "GET", Path: "/"}), `"headers":{}`) {
		t.Error("an open frame with no headers has no headers member")
	}
}

func TestDecodeLimits(t *testing.T) {
	big := `{"t":"chunk","id":"a","data":"` + strings.Repeat("A", MaxFrameBytes) + `"}`
	if _, ok := Decode(big); ok {
		t.Error("read a frame past the megabyte")
	}
	fits := `{"t":"chunk","id":"a","data":"` + strings.Repeat("A", MaxFrameBytes-40) + `"}`
	if _, ok := Decode(fits); !ok {
		t.Error("refused a frame under the megabyte")
	}
	// The limit is in JavaScript's units: a frame of two-byte letters under it in those is read.
	wide := `{"t":"abort","id":"a","reason":"` + strings.Repeat("é", MaxFrameBytes-60) + `"}`
	f, ok := Decode(wide)
	if !ok || jsLen(f.Reason) != maxReasonLen {
		t.Errorf("a wide frame: read %v, reason %d units", ok, jsLen(f.Reason))
	}
	// An id is 64 units at most, and an emoji is two of them.
	if _, ok := Decode(`{"t":"end","id":"` + strings.Repeat("😀", 32) + `"}`); !ok {
		t.Error("refused an id of 64 units")
	}
	if _, ok := Decode(`{"t":"end","id":"` + strings.Repeat("😀", 33) + `"}`); ok {
		t.Error("read an id of 66 units")
	}
}
