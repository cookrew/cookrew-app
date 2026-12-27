package app

import (
	"fmt"
	"math"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// p6PhoneHeader is Header.tsx at a phone's width (header.css @media 700 and
// 480, phone-type.css): the mark at 16×20; the device step its icon alone; the
// route at the body's 13 with the workspace's step padded 4 and its emoji at
// 11; the board search folded to its magnifier, its count over the box's
// corner; More 10 from the edge. Measured on parity/ref/p6-phone-*.png.
func (s *Store) p6PhoneHeader(c *ui.Context, k Ink, w float32) {
	// With something in full the bar holds the 30 round ‹: it stands 51 high,
	// its row a pixel lower (.cr-header grows to its content).
	h, dy := float32(HeaderH), float32(0)
	if s.p6InFull() {
		h, dy = HeaderH+2, 1
	}
	s.p6.headerH = h
	ui.Box(c).Size(w, h).Background(k.Paper).
		Draw(func(p *ui.Painter, _ ui.Rect) { p6SheetScale.Store(math.Float32bits(p.Scale())) }).Children(func() {
		ui.Box(c).Absolute().Left(0).Right(0).Bottom(0).Height(1).Background(k.Hair2)
		At(brandSymbol(c, 19), 16, 14+float64(dy))

		btn := ui.RGB(0, 0, 0) // a <button>'s own text colour by day
		if k.Dark {
			btn = k.Ink
		}
		sep := func() {
			ui.Text(c, "/").Font(k.face()).FontSize(13).TextColor(k.Dim).Width(10.1).TextAlign(ui.Center)
		}
		if !s.p6PhoneFullRoute(c, k, w) {
			At(ui.Row(c).Height(25).AlignItems(ui.Center).Children(func() {
				// The bar is higher than its keys: each takes the press as far over and under it as a finger needs (hit_slop.go).
				m := hitSlop(c, 23, 21, 4, 12)
				tapFeelIn(slopBox(c, 23, 21, m).Key("route-device").Label(s.machineName()).OnClick(s.dockTitlePress), k.Ink, k.R(6), m).Children(func() {
					slopFace(ui.Row(c).Size(23, 21).Justify(ui.Center).AlignItems(ui.Center).Background(k.Card).Radius(k.R(6)).Border(1, k.Hair2)).Children(func() {
						k.Glyph(c, "device", btn, 13)
					})
				})
				ws := s.routeWorkspace()
				if ws == nil {
					return
				}
				sep()
				agent, _ := s.fullAgent()
				step := tapFeel(ui.Row(c).Height(25).Padding(0, 4).Gap(4).AlignItems(ui.Center).Radius(k.R(6)).Children(func() {
					ui.Text(c, iconOf(ws)).FontSize(11).Width(14.1).NoWrap()
					// It stops short of the bar's buttons at the right (magnifier, pinned, account, More).
					room := max(60, s.p6RouteRoom(w, p6RouteNameLeft))
					title := ui.Text(c, ws.Name).Font(k.face()).FontSize(13).FontWeight(600).LetterSpacing(0.065).TextColor(k.Ink).SingleLine().
						MaxWidth(room)
					if k.sorbet != nil {
						// Set smaller before it is cut.
						title.Font(sorbetHeavy).FontSize(sizeToFit(c, ws.Name, sorbetHeavy, sorbetTitle, 12, 800, room-0.065*float32(len([]rune(ws.Name)))-1)).FontWeight(800)
					}
				}).Key("route-workspace").OnClick(s.dockTitlePress), k.Ink, k.R(6))
				if agent == nil {
					if k.sorbet != nil {
						return
					}
					step.Background(k.Paper2).Border(1, k.Hair2)
					return
				}
				step.Border(1, ui.Color{})
				sep()
				ui.Row(c).Height(25).Padding(0, 4).Gap(4).AlignItems(ui.Center).Background(k.Card).Radius(k.R(6)).Border(1, k.Hair2).Children(func() {
					k.Glyph(c, "agent", k.Ink, 12)
					ui.Text(c, agent.Name).Font(k.face()).FontSize(13).FontWeight(600).LetterSpacing(0.065).TextColor(k.Ink).NoWrap()
				}).Key("route-agent")
			}), 40, 11.5+float64(dy))
		}

		// Right: the magnifier, the account, More. The phone app wears its account where
		// More was, one button for both (owner 12-18: the account merged into the menu, as the avatar).
		searchRight := s.p6PhoneSearchRight()
		if s.ConsoleAccount != nil {
			s.consoleAvatar(c, k, 10, 10+dy)
		} else if _, ok := s.src.(source.AccountReader); ok {
			if s.isCompanion() {
				s.p7CompanionAvatar(c, k, 46)
			} else {
				s.accountAvatarButtonAt(c, k, 46)
			}
		}
		m := hitSlop(c, 30, 28, 3, 8)
		tapFeelIn(slopBoxAt(c, searchRight, 10+dy, 30, 28, m).Label("Search the board").OnClick(s.openBoard), k.Ink, k.R(6), m).Children(func() {
			slopFace(ui.Box(c).Size(30, 28).Background(k.Card).Radius(k.R(6)).Border(1, k.Rule)).Children(func() {
				At(k.Glyph(c, "search", k.Muted, 14), 7, 6)
				// While the board is open its box covers the magnifier and carries the count itself.
				if n := s.needsYouHere(); n > 0 && (s.board == nil || s.boardBehindSheet()) {
					ui.Text(c, fmt.Sprint(n)).Font(Mono).FontSize(10).FontWeight(700).LineHeight(1.4).TextColor(k.OnWait).TextAlign(ui.Center).
						Size(14, 14).Radius(k.R(7)).Background(k.WaitFill).Absolute().Right(-7).Top(-7)
				}
			})
		})
		// The pinned artifacts' button, left of the magnifier (p6_header_pins.go).
		s.p6HeaderPins(c, k, searchRight+30+8, 10+dy)
		if s.ConsoleAccount != nil {
			return
		}
		moreBg := k.Card
		if s.moreOpen {
			moreBg = k.GoldSoft
		}
		tapFeelIn(slopBoxAt(c, 10, 10+dy, 30, 28, m).Label(s.moreButtonLabel()).OnClick(s.toggleMore), k.Ink, k.R(6), m).Children(func() {
			slopFace(ui.Box(c).Size(30, 28).Background(moreBg).Radius(k.R(6)).Border(1, k.Rule)).Children(func() {
				At(k.Glyph(c, "more", k.Ink, 14), 7, 6)
				s.moreUpdateDot(c, k)
			})
		})
	})
}

// p6PhoneSearchRight is where the phone bar's magnifier sits from the right:
// left of the account when there is one, else left of More.
func (s *Store) p6PhoneSearchRight() float32 {
	if s.ConsoleAccount != nil {
		return 46 // the avatar stands where More was
	}
	if _, ok := s.src.(source.AccountReader); ok {
		return 76
	}
	return 46
}

// p6PhoneFullRoute is the phone's bar while an agent or a page is in full
// (HeaderRoute.tsx · has-full, DeckParts.tsx · WorkspaceRoute): the device and
// workspace steps fold into a round ‹ back to where it was opened from, and
// beside it the workspace's name over how many agents or artifacts it holds.
// False when nothing is in full.
func (s *Store) p6PhoneFullRoute(c *ui.Context, k Ink, w float32) bool {
	if !s.p6InFull() {
		return false
	}
	ws := s.openWorkspace()
	backWord := s.fullBackWord()
	count, what, back, label := len(ws.Agents), "agent", func() { s.openFull("") }, "Back to "+backWord
	if s.item != "" {
		items, _ := itemsOf(ws, s.canvasOrder(ws))
		count, what, back, label = len(items), "artifact", func() { s.openItem("") }, "Back to "+s.itemBackWord()
	}
	if count != 1 {
		what += "s"
	}
	holds := fmt.Sprintf("%d %s", count, what)
	if s.item != "" && s.fleetShort() {
		holds = "artifacts" // how many is still on its way (fleet_parts.go)
	}
	At(ui.Row(c).Height(30).Gap(4).AlignItems(ui.Center).Children(func() {
		m := hitSlop(c, 30, 30, 4, 7)
		tapFeelIn(slopBox(c, 30, 30, m).Key("route-back").Label(label).OnClick(back), k.Ink, k.R(15), m).Children(func() {
			slopFace(ui.Box(c).Size(30, 30).Radius(k.R(15)).Border(p6CSSBorder(c, 1.5), k.Hair2).Background(k.Card).AlignItems(ui.Center).Justify(ui.Center)).Children(func() {
				// The ‹ is set in p6BackFace, 1 lower than its 3 padding puts it in MyGo.
				ui.Text(c, "‹").Font(p6BackFace(k)).FontSize(20).FontWeight(600).LineHeight(1).TextColor(k.Ink).Padding(0, 0, 1, 0)
			})
		})
		// MyGo's line boxes for these two stand lower than Chrome's: the pair is lifted back.
		ui.Column(c).Margin(-3, 0, 0, 0).Children(func() {
			ui.Text(c, ws.Name).Font(k.face()).FontSize(13).FontWeight(600).LineHeight(1.05).TextColor(k.Ink).SingleLine().MaxWidth(max(60, min(220, s.p6RouteRoom(w, 74)))).Height(13.65)
			ui.Text(c, Caps(holds)).Font(Mono).FontSize(10).LineHeight(1.1).LetterSpacing(1).TextColor(k.Muted).NoWrap().Height(11)
		})
	}), 40, 9) // measured against Chrome with the bar at 51
	return true
}

// p6BackFace is the face of the phone bar's round ‹: a skin with a VI sets it in
// its own face (Glass's mono, POI's Plex Sans), as the workspace name beside it is.
// Without a VI it stays in Georgia, the serif stack's fallback for the glyph, so
// Paper's ‹ is the one measured against Chrome.
func p6BackFace(k Ink) string {
	if k.VI != nil {
		return k.Face
	}
	return "Georgia, serif"
}

// p6InFull: an agent or a page is in full, in a workspace the bar can name.
func (s *Store) p6InFull() bool {
	return (s.item != "" || s.full != "") && s.openWorkspace() != nil
}

// headH is the bar's height as this frame drew it: where the stage starts.
func (s *Store) headH() float32 {
	if s.p6.guestIn {
		return 0
	}
	if s.p6.headerH > 0 {
		return s.p6.headerH
	}
	return HeaderH
}
