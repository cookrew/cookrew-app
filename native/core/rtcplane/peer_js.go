//go:build js

package rtcplane

import "github.com/pion/webrtc/v4"

// newPeer is the browser's own RTCPeerConnection (pion wraps it on js/wasm).
// What it gathers is the browser's to decide: loopback is never offered.
func newPeer(stun []string, _ bool) (*webrtc.PeerConnection, error) {
	return webrtc.NewPeerConnection(config(stun))
}

func closePeer(pc *webrtc.PeerConnection) { _ = pc.Close() }
