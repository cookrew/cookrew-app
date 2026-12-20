//go:build !js

package rtcplane

import (
	"github.com/pion/ice/v4"
	"github.com/pion/webrtc/v4"
)

// newPeer is a peer for a data channel alone: no codecs and no interceptors.
func newPeer(stun []string, loopback bool) (*webrtc.PeerConnection, error) {
	var settings webrtc.SettingEngine
	// The Mac answers on IPv4 over UDP and nothing else (rtc-peer.ts · iceUseIpv6: false).
	settings.SetNetworkTypes([]webrtc.NetworkType{webrtc.NetworkTypeUDP4})
	// The Mac's candidates are addresses, never .local names, so nothing is
	// asked of mDNS: no multicast socket (a phone asks leave for one) and
	// nothing sent to the network about this knock.
	settings.SetICEMulticastDNSMode(ice.MulticastDNSModeDisabled)
	settings.SetIncludeLoopbackCandidate(loopback)
	return webrtc.NewAPI(webrtc.WithSettingEngine(settings)).NewPeerConnection(config(stun))
}

// closePeer closes the peer and waits for the goroutines it started.
func closePeer(pc *webrtc.PeerConnection) { _ = pc.GracefulClose() }
