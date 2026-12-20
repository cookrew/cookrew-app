package rtcplane

import (
	"bytes"
	"encoding/json"
	"strings"
)

// SDPMax is the largest SDP either end reads: the Mac's route refuses an offer
// past it (shared/rtc-offer-body.ts · RTC_OFFER_SDP_MAX) and the console an
// answer (path/rtc-trust.ts · RTC_ANSWER_MAX).
const SDPMax = 64_000

// OfferBody is the body of POST /api/rtc/offer (shared/rtc-offer-body.ts). The
// stage is one bit and no address, so the relay that reads the body learns
// which stage this is and nothing more.
type OfferBody struct {
	// SDP is the offer exactly as the binding will be checked against.
	SDP string
	// Stun is the first stage off the LAN: the Mac also offers its public
	// address, asked of its trusted relay node's STUN server. Nothing is allocated.
	Stun bool
	// Turn is the second stage: the Mac may also offer a relay candidate at its
	// node's TURN server. It wins over Stun.
	Turn bool
}

// JSON is the body as the Mac reads it: `{sdp}`, `{sdp, stun: true}` or `{sdp, turn: true}`.
func (o OfferBody) JSON() []byte {
	body := map[string]any{"sdp": o.SDP}
	if o.Turn {
		body["turn"] = true
	} else if o.Stun {
		body["stun"] = true
	}
	raw, _ := json.Marshal(body)
	return raw
}

// Answer is the Mac's reply to an offer: its SDP and the binding beside it.
type Answer struct {
	SDP string
	// Bind is the reply's `bind` member, unread (shared/rtc-bind.ts); empty when the Mac sent none.
	Bind json.RawMessage
}

// ReadAnswer is readRtcAnswer: the answer off the body of a 200 from
// /api/rtc/offer, or false for anything else: no object, no SDP, or one past SDPMax.
func ReadAnswer(body []byte) (Answer, bool) {
	var obj map[string]json.RawMessage
	if json.Unmarshal(body, &obj) != nil || obj == nil {
		return Answer{}, false
	}
	sdp, ok := jsonString(obj["sdp"])
	if !ok || !answerFits(sdp) {
		return Answer{}, false
	}
	return Answer{SDP: sdp, Bind: bytes.TrimSpace(obj["bind"])}, true
}

func answerFits(sdp string) bool { return sdp != "" && jsLen(sdp) <= SDPMax }

// candidateKinds is offerCandidateKinds: how many candidates of each kind an
// offer carries. COUNTS ONLY, never an address: an offer with no host candidate
// at all tells a different story from one whose candidates never reached the Mac.
func candidateKinds(sdp string) (host, mdns, srflx int) {
	for _, line := range sdpLineBreak.Split(sdp, -1) {
		if !strings.HasPrefix(line, "a=candidate:") {
			continue
		}
		parts := strings.Split(line, " ")
		typ := ""
		for i, part := range parts {
			if part == "typ" && i+1 < len(parts) {
				typ = parts[i+1]
				break
			}
		}
		switch typ {
		case "host":
			if len(parts) > 4 && strings.HasSuffix(parts[4], ".local") {
				mdns++
			} else {
				host++
			}
		case "srflx", "prflx":
			srflx++
		}
	}
	return host, mdns, srflx
}
