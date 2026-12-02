package app

import (
	"net/url"
	"strings"
)

// cookrew-machine:// IS THE APP'S OWN SCHEME (machine-guest-install.ts ·
// MACHINE_GUEST_SCHEME). Under the Electron shell it named a page the daemon
// served to a webview; here the guest is drawn natively, so the scheme's job is
// the link's: cookrew-machine://<machine id>/… goes into that machine. The
// bundle declares it (native/mygo.json · urlSchemes, Info.plist's
// CFBundleURLTypes), so the system hands such a link here.

// machineOfURL is the machine a cookrew-machine:// link names, "" for any other link.
func machineOfURL(raw string) string {
	u, err := url.Parse(raw)
	if err != nil || !strings.EqualFold(u.Scheme, "cookrew-machine") {
		return ""
	}
	// cookrew-machine://<id>/path: the id is the host; a link written
	// cookrew-machine:<id> has none and keeps it in the path.
	id := u.Host
	if id == "" {
		id = strings.TrimPrefix(u.Opaque, "/")
		if i := strings.IndexByte(id, '/'); i >= 0 {
			id = id[:i]
		}
	}
	return strings.TrimSpace(id)
}

// OpenURL is a link the system handed the app: a machine's own scheme goes into
// that machine and answers true; any other link is the daemon's (it knows the
// account's shapes) and answers false.
func (s *Store) OpenURL(raw string) bool {
	id := machineOfURL(raw)
	if id == "" {
		return false
	}
	s.enterMachine(id)
	return true
}
