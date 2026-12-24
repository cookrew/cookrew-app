module github.com/cookrew/cookrew-app/native

go 1.27.4

tool github.com/egoist/mygo/cmd/mygo

// pion is the direct plane (core/rtcplane): WebRTC data channels.
require (
	github.com/charmbracelet/ultraviolet v0.0.0-20260303162955-0b88c25f3fff
	github.com/charmbracelet/x/ansi v0.11.7
	github.com/charmbracelet/x/vt v0.1.0
	github.com/ebitengine/purego v0.11.1
	github.com/egoist/mygo v0.10.0
	github.com/getsentry/sentry-go v0.50.0
	github.com/pion/ice/v4 v4.4.10
	github.com/pion/webrtc/v4 v4.2.30
	github.com/wlynxg/anet v0.0.5
	golang.org/x/image v0.46.0
	golang.org/x/net v0.59.0
	golang.org/x/sys v0.48.0
	golang.org/x/text v0.43.0
)

require (
	github.com/ProtonMail/go-crypto v1.4.1 // indirect
	github.com/charmbracelet/colorprofile v0.4.2 // indirect
	github.com/charmbracelet/x/exp/ordered v0.1.0 // indirect
	github.com/charmbracelet/x/term v0.2.2 // indirect
	github.com/charmbracelet/x/termios v0.1.1 // indirect
	github.com/charmbracelet/x/windows v0.2.2 // indirect
	github.com/clipperhouse/displaywidth v0.11.0 // indirect
	github.com/clipperhouse/uax29/v2 v2.7.0 // indirect
	github.com/cloudflare/circl v1.6.2 // indirect
	github.com/go-text/typesetting v0.3.5 // indirect
	github.com/google/uuid v1.6.0 // indirect
	github.com/klauspost/compress v1.18.6 // indirect
	github.com/lucasb-eyer/go-colorful v1.4.0 // indirect
	github.com/mattn/go-runewidth v0.0.23 // indirect
	github.com/muesli/cancelreader v0.2.2 // indirect
	github.com/pion/datachannel v1.6.4 // indirect
	github.com/pion/dtls/v3 v3.1.16 // indirect
	github.com/pion/interceptor v0.1.53 // indirect
	github.com/pion/logging v0.2.4 // indirect
	github.com/pion/mdns/v2 v2.2.2 // indirect
	github.com/pion/randutil v0.1.0 // indirect
	github.com/pion/rtcp v1.2.21 // indirect
	github.com/pion/rtp v1.10.6 // indirect
	github.com/pion/sctp v1.12.3 // indirect
	github.com/pion/sdp/v3 v3.0.20 // indirect
	github.com/pion/srtp/v3 v3.1.3 // indirect
	github.com/pion/stun/v4 v4.0.1 // indirect
	github.com/pion/transport/v5 v5.1.7 // indirect
	github.com/pion/turn/v5 v5.1.4 // indirect
	github.com/rivo/uniseg v0.4.7 // indirect
	github.com/tphakala/go-aac v0.7.1 // indirect
	github.com/tphakala/simd v1.11.0 // indirect
	github.com/ulikunitz/xz v0.5.15 // indirect
	github.com/xo/terminfo v0.0.0-20220910002029-abceb7e1c41e // indirect
	go.digitalxero.dev/rpm v0.3.4 // indirect
	golang.org/x/crypto v0.57.0 // indirect
	golang.org/x/sync v0.24.0 // indirect
	golang.org/x/time v0.14.0 // indirect
)

// Upstream v0.10.0 plus, on the fork's branch phone-drops/v0.10.0 (+ fix/edit-menu-tap-on-input, fix/web-finger-pans, android-abis/v0.10.0, damage-clips/v0.10.0): android.cleartextHosts (a phone
// serves its Mac's loopback pages on its own 127.0.0.1: phone_loopback.go), android.abis and
// android.compressNativeLibs (the APK was 106 MB: three copies of the app, stored), drops of other apps on
// phones (internal/mobile drop.go, the hosts' SurfaceDrop), ui.Tester.DropData and SIGTERM ending a
// phone app at once (signal_unix.go; was killed at the grace and reported as a crash), and a browser's finger
// pointer events as touches (internal/web surface.go, upstream 0.11's), and what stays on screen drawn again as the clip
// around it goes (internal/scene damage.go), which also merges far-apart changes by the least waste. Drop once upstream has them.
replace github.com/egoist/mygo => github.com/anvztor/mygo v0.10.1-0.20261224221414-22363f7914f7

// pion lists the network interfaces through anet, whose Android file reaches
// into package net by //go:linkname: Go 1.23+ will not link that. This copy is
// the same code without it (core/rtcplane/anet/go.mod).
replace github.com/wlynxg/anet => ./core/rtcplane/anet
