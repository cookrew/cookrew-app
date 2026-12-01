package app

import "github.com/cookrew/cookrew-app/native/core/source"

// p4DesktopCreation is new-thing/DesktopDeviceCreation.tsx's context being
// there: a desktop window whose bridge orders sandboxes. The console has its
// own canvas door and a page served by a machine none (useDesktopDeviceCreation
// is null there), so their callers keep their own sheets.
func (s *Store) p4DesktopCreation() bool {
	if s.OnConsole || s.Clouds != nil {
		return false
	}
	if _, remote := s.src.(*source.Remote); remote {
		return false
	}
	p, _ := s.sandboxes()
	return p != nil
}

// p4OpenNewDeviceOn is DesktopDeviceCreation's open(choice): the New device
// dialog on the tile named (⋯ → Apple Watch opens it on the watch); anything
// but a tile's name opens it on the default.
func (s *Store) p4OpenNewDeviceOn(choice string) {
	s.openNewDevice()
	switch choice {
	case "cloud", "computer", "phone", "watch":
		s.teams.device.choice = choice
	}
}

// p4PairWatch is HeaderMore's watch row (dev 0.6.109): the desktop pairs every
// device in New device, with one code; only a page without it keeps the
// watch's own sheet.
func (s *Store) p4PairWatch() {
	if s.p4DesktopCreation() {
		s.p4OpenNewDeviceOn("watch")
		return
	}
	s.openWatchPair(false)
}

// p4PairPhone is FirstRunHints' Pair a phone (dev 0.6.109): the code in New
// device where that dialog is, the QR sheet (PairPhoneSheet.tsx) elsewhere.
func (s *Store) p4PairPhone() {
	if s.p4DesktopCreation() {
		s.p4OpenNewDeviceOn("phone")
		return
	}
	s.openPairing()
}
