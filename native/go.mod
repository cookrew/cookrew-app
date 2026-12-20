module github.com/cookrew/cookrew-app/native

go 1.27.4

tool github.com/egoist/mygo/cmd/mygo

require github.com/egoist/mygo v0.10.0

require (
	github.com/ProtonMail/go-crypto v1.4.1 // indirect
	github.com/charmbracelet/colorprofile v0.4.2 // indirect
	github.com/charmbracelet/ultraviolet v0.0.0-20260303162955-0b88c25f3fff // indirect
	github.com/charmbracelet/x/ansi v0.11.7 // indirect
	github.com/charmbracelet/x/exp/ordered v0.1.0 // indirect
	github.com/charmbracelet/x/term v0.2.2 // indirect
	github.com/charmbracelet/x/termios v0.1.1 // indirect
	github.com/charmbracelet/x/vt v0.1.0 // indirect
	github.com/charmbracelet/x/windows v0.2.2 // indirect
	github.com/clipperhouse/displaywidth v0.11.0 // indirect
	github.com/clipperhouse/uax29/v2 v2.7.0 // indirect
	github.com/cloudflare/circl v1.6.2 // indirect
	github.com/ebitengine/purego v0.11.1 // indirect
	github.com/getsentry/sentry-go v0.50.0
	github.com/go-text/typesetting v0.3.5 // indirect
	github.com/klauspost/compress v1.18.6 // indirect
	github.com/lucasb-eyer/go-colorful v1.4.0 // indirect
	github.com/mattn/go-runewidth v0.0.23 // indirect
	github.com/muesli/cancelreader v0.2.2 // indirect
	github.com/rivo/uniseg v0.4.7 // indirect
	github.com/tphakala/go-aac v0.7.1 // indirect
	github.com/tphakala/simd v1.11.0 // indirect
	github.com/ulikunitz/xz v0.5.15 // indirect
	github.com/xo/terminfo v0.0.0-20220910002029-abceb7e1c41e // indirect
	go.digitalxero.dev/rpm v0.3.4 // indirect
	golang.org/x/crypto v0.57.0 // indirect
	golang.org/x/image v0.46.0 // indirect
	golang.org/x/net v0.59.0 // indirect
	golang.org/x/sync v0.24.0 // indirect
	golang.org/x/sys v0.48.0 // indirect
	golang.org/x/text v0.43.0 // indirect
)

// Upstream v0.10.0 plus, on the fork's branch phone-drops/v0.10.0 (+ fix/edit-menu-tap-on-input, fix/web-finger-pans): android.cleartextHosts (a phone
// serves its Mac's loopback pages on its own 127.0.0.1: phone_loopback.go), drops of other apps on
// phones (internal/mobile drop.go, the hosts' SurfaceDrop), ui.Tester.DropData and SIGTERM ending a
// phone app at once (signal_unix.go; was killed at the grace and reported as a crash), and a browser's finger
// pointer events as touches (internal/web surface.go, upstream 0.11's). Drop once upstream has them.
replace github.com/egoist/mygo => github.com/anvztor/mygo v0.10.1-0.20261220075506-e4d783b714ae
