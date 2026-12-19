package app

import (
	"math"
	"strings"
	"unicode/utf16"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// PathBadge.tsx · CompanionAvatar: on a page of a machine reached from
// elsewhere (the phone, the console's machine) there is no owner surface
// (no accountClaim), so the bar's avatar is the companion's: the account's
// two letters on amber, or a dashed "?" for nobody, and a press says where
// the account is managed.

// p7CompanionInitials is initialsOf: two letters, the desktop avatar's rule —
// words split on JS whitespace, "_" and "-"; the first two UTF-16 units of
// one word, or the first unit of each of the first two.
func p7CompanionInitials(src string) string {
	words := strings.FieldsFunc(jsTrim(src), func(r rune) bool { return isJSSpace(r) || r == '_' || r == '-' })
	if len(words) == 0 {
		return "?"
	}
	units := func(w string) []uint16 { return utf16.Encode([]rune(w)) }
	if len(words) == 1 {
		u := units(words[0])
		return jsUpper(string(utf16.Decode(u[:min(2, len(u))])))
	}
	return jsUpper(string(utf16.Decode(units(words[0])[:1])) + string(utf16.Decode(units(words[1])[:1])))
}

// companionInitials is useCompanionInitials: displayName, else username, else nobody.
func (s *Store) companionInitials() string {
	st := s.account.status
	who := st.DisplayName
	if who == "" {
		who = st.Username
	}
	if who == "" {
		return ""
	}
	return p7CompanionInitials(who)
}

// isCompanion is where the bar wears CompanionAvatar instead of the owner's:
// the account is read here but not owned (Header.tsx · remote && <CompanionAvatar/>).
func (s *Store) isCompanion() bool {
	_, reads := s.src.(source.AccountReader)
	_, owns := s.src.(source.AccountOwner)
	return reads && !owns
}

// p7CompanionAvatar is .cr-acct-avatar: 24 round on a 2px rule, amber with
// the letters in 8.5px mono; .cr-acct-none: the rule dashed, nothing in it, "?" muted.
func (s *Store) p7CompanionAvatar(c *ui.Context, k Ink, right float32) {
	initials := s.companionInitials()
	label := "No account on this desktop"
	if initials != "" {
		label = "Account " + initials
	}
	b := tapFeel(ui.Box(c).Absolute().Right(right).Top(12).Size(24, 24).Label(label).OnClick(func() { s.p7CompanionOpen = true }), k.Ink, 0)
	b.Children(func() {
		ui.Box(c).Size(24, 24).Draw(func(p *ui.Painter, r ui.Rect) {
			var ring ui.Path
			ring.Circle(r.X+12, r.Y+12, 11)
			if initials != "" {
				var disc ui.Path
				disc.Circle(r.X+12, r.Y+12, 12)
				p.FillPath(&disc, k.Gold)
				p.StrokePath(&ring, 2, k.Rule)
				return
			}
			// border-style: dashed at 2px on a 24 circle: Chrome's 2-on-2… evened round the ring.
			// Chrome's dashed 2px round a 24 circle: eight dashes, one centred on each quarter.
			period := float32(2 * math.Pi * 11 / 8)
			dash := period * .65
			ring.Cap(ui.ButtCap).Dash(dash/2, dash, period-dash)
			p.StrokePath(&ring, 2, k.Rule)
		}).Absolute().Left(0).Top(0).ZIndex(-1)
		// The letters are written in what reads on the disc (OnGold), as the owner's avatar
		// (account_panel.go): under Sorbet the disc is near-black and Ink is too, so the
		// console's avatar was a black dot (owner, 2026-12-19).
		word, col := initials, k.OnGold
		if word == "" {
			word, col = "?", k.Muted
		}
		ui.Box(c).Size(24, 24).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
			ui.Text(c, word).Font(Mono).FontSize(8.5).LetterSpacing(.34).TextColor(col).NoWrap().Padding(0, 0, 2, 0) // the mono 1px low here
		})
	})
}

// p7CompanionSheet is the companion's small sheet (.gs-sheet.gs-small.cr-path-sheet):
// who, and where the account is managed. Its scrim closes on any click, the
// sheet's own included (the renderer stops none of them).
func (s *Store) p7CompanionSheet(c *ui.Context, k Ink, w, h float32) {
	if !s.p7CompanionOpen {
		steadyGap(c)
		return
	}
	title := lit("PathBadge.tsx", "No account")
	if s.companionInitials() != "" {
		title = lit("PathBadge.tsx", "Account")
	}
	closeIt := func() { s.p7CompanionOpen = false }
	ui.Box(c).Absolute().Left(0).Top(0).Size(w, h).Children(func() {
		p1SheetFrame(c, k, w, h, 420, title, func() { p1HeadTitle(c, k, title) }, func(float32) {
			p1Sub(c, k, lit("PathBadge.tsx", "Manage your account on the Mac."))
		}, closeIt)
		ui.Box(c).Absolute().Left(0).Top(0).Size(w, h).ZIndex(200).Label("Account").OnClick(closeIt)
	})
	if c.Shortcut(0, ui.KeyEscape) {
		closeIt()
	}
}
