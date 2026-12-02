package app

// A BROWSER PAGE'S SKIN BEFORE ITS MACHINE SAYS (main.tsx · applyTheme(storedTheme());
// skin-sync.ts · setTheme): the page wears the skin it kept (cookrew.theme) until the
// machine names its own, then wears and keeps that.

// pageSkin is the skin the page draws: the machine's, else the kept one.
func (s *Store) pageSkin() string {
	if s.Skin != "" {
		return s.Skin
	}
	return skinFrom(s.KeptSkin)
}

// keepPageSkin keeps the machine's skin once it is known and differs from the kept one.
func (s *Store) keepPageSkin() {
	if s.KeepSkin == nil || s.Skin == "" || skinFrom(s.Skin) != s.Skin || s.Skin == s.KeptSkin {
		return
	}
	s.KeptSkin = s.Skin
	s.KeepSkin(s.Skin)
}
