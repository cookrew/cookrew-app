package app

import "github.com/egoist/mygo/ui"

// Relay: sealed only, turned on (SealedOnlyRow.tsx): it shuts out every phone,
// console and watch not on the sealed session yet, so it is asked first with
// the row's own note, as window.confirm asks it: OK turns it on, Cancel does not.

func (s *Store) askSealedOnly() {
	s.moreOpen = false
	s.m13.sealAsk = true
}

func (s *Store) sealedOnlyConfirm(c *ui.Context, k Ink, w, h float32) {
	cancel := func() { s.m13.sealAsk = false }
	ok := func() {
		s.m13.sealAsk = false
		s.setSealedOnly(true)
	}
	switch {
	case c.Shortcut(0, ui.KeyEscape):
		cancel()
		return
	case c.Shortcut(0, ui.KeyEnter):
		ok()
		return
	}
	// window.confirm has no title of its own: the note, OK and Cancel.
	accountSheetFrame(c, k, w, h, 420, "Relay: sealed only", func() {}, func(inner float32) {
		accountText(c, k, sealedOnlyNote, inner)
		watchFoot(c, func() {
			acctBtn(c, k, "Cancel", "ghost", false, cancel)
			acctBtn(c, k, "OK", "primary", false, ok)
		})
	}, cancel)
}
