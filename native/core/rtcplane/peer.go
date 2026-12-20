package rtcplane

import "github.com/pion/webrtc/v4"

// config is the peer's configuration: this end's STUN servers, or none.
func config(stun []string) webrtc.Configuration {
	if len(stun) == 0 {
		return webrtc.Configuration{}
	}
	return webrtc.Configuration{ICEServers: []webrtc.ICEServer{{URLs: append([]string(nil), stun...)}}}
}
