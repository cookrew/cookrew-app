package app

import "github.com/egoist/mygo/ui"

// THE PHONE'S CHAT PAGE IN TWO ROWS (owner 12-17, L254, S24 screenshot 「手机这一屏的页面还是乱乱的」, and
// D4 「手机底部胶囊栏并进输入框那一行」): the tabs at the top carry everything that used to float
// over the chat — the dock's two icons (new artifacts, agents that want you) and the pinned
// artifacts' pin — and the box stands alone at the foot. Gone from over the chat: the crew's
// 2 · 3 · 4 · 5 (no crew is laid out in rows here), the pinned tab at the right, the dock's handle
// at the left (the header's chips open the dock), and the capsule over the box.

// phoneTabsH is the tab bar's height; a list the tab bar opens drops under it.
const phoneTabsH = 52.0

// phoneChat is a phone-wide stage (the chat page's tab bar and box are a phone's there).
func (s *Store) phoneChat() bool { return s.stageW > 0 && s.stageW <= p6NarrowW }

// phoneChatTools is the tab bar's end: the dock's two icons, then the pin when anything is pinned.
func (s *Store) phoneChatTools(c *ui.Context, k Ink) {
	if s.roomChatOn() && dockMergedOn {
		// The room's box stands alone at the foot: the capsule's icons are here (dock_merged.go).
		d := s.dockPending()
		n := len(d.items) + len(d.ritems)
		s.dockIcon(c, k, "artifacts", "notes", n, false, dockCountLabel("Artifacts", n, "new"))
		label := dockCountLabel("Agents", len(d.faces), "want you")
		if d.waiting > 0 {
			label += ", " + itoa(d.waiting) + " waiting"
		}
		s.dockIcon(c, k, "agents", "agent", len(d.faces), d.waiting > 0, label)
	}
	if pinned := len(s.railCards()); pinned > 0 {
		words := "Pinned artifacts, " + itoa(pinned)
		pin := ui.Box(c.Key("phone-pinned")).Size(dockIconD, dockIconD).Radius(k.R(dockIconD / 2)).AlignItems(ui.Center).Justify(ui.Center).
			Label(words).Tooltip(words).Children(func() {
			pinGlyph(c, k, k.InkSoft, 14, true)
		})
		tapButton(pin, k.Ink, k.R(dockIconD/2), false, func() { s.rail.sheet = s.railWorkspace() })
	}
}
