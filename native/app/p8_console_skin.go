package app

// THE CONSOLE PAGE'S SKIN (console-main.tsx · applyTheme(storedTheme()); skin-sync.ts ·
// setTheme). The page wears the skin kept under cookrew.theme; a machine entered
// says which it wears, and the page takes it and keeps it — so the account's
// machines and the console's own pages are dressed alike, now and on the next load.

// ThemeKey is color-scheme.ts · THEME_KEY.
const ThemeKey = "cookrew.theme"

// skinFrom is skins.ts · skinFrom: a known skin, else the default.
func skinFrom(v string) string {
	if _, ok := skins[v]; ok {
		return v
	}
	return "ink"
}

// consoleInk is the console page's ink: its skin, at the browser's scheme (always auto).
func (a *ConsoleApp) consoleInk(dark bool) Ink {
	id := skinFrom(a.Skin)
	return InkOf(id, skinNight(id, true, dark))
}

// takeMachineSkin is skin-sync.ts on the machine drawn: once it says its skin, the page wears and keeps it.
func (a *ConsoleApp) takeMachineSkin() {
	st := a.machine
	if st == nil || st.Skin == "" || skinFrom(st.Skin) != st.Skin || st.Skin == skinFrom(a.Skin) {
		return
	}
	a.Skin = st.Skin
	if a.KeepSkin != nil {
		a.KeepSkin(st.Skin)
	}
}
