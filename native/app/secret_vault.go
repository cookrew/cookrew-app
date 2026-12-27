package app

import (
	"context"
	"errors"
	"slices"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"

	"github.com/egoist/mygo/ui"
)

// THE VAULT IN A SECRET NOTE (nodes/SecretVault.tsx; styles.css · .cr-vault):
// the note's words, then its slots as one table, a row per name. A value is
// pasted straight into its cell and Enter seals it; SEAL and the served box
// only appear once there is a value. The value goes to the store and nowhere
// else, and nothing sends it back: a sealed row says so in words, its field
// empty. No delete here (the note's close dialog), no rename either.

type vaultState struct {
	note    string
	listing map[string]source.SecretListing
	read    bool
	rows    map[string]*vaultRow
	add     vaultNew
}

type vaultRow struct {
	value  string
	picked *bool
	busy   bool
	error  string
}

type vaultNew struct {
	open              bool
	raw, value, error string
	busy              bool
}

var errNoSecrets = errors.New("this bridge has no secrets store")

// vaultOf is the vault for note id, read from the store when first drawn.
func (s *Store) vaultOf(id string) *vaultState {
	v := s.cards.vault
	if v == nil || v.note != id {
		v = &vaultState{note: id, listing: map[string]source.SecretListing{}, rows: map[string]*vaultRow{}}
		s.cards.vault = v
		s.rereadVault(v, nil)
	}
	return v
}

// rereadVault reads the store's names as they stand now; then runs after with them.
func (s *Store) rereadVault(v *vaultState, after func([]string, error)) {
	src, ok := s.src.(source.Secrets)
	if !ok {
		if after != nil {
			after(nil, errNoSecrets)
		}
		return
	}
	cardCall(s, src.SecretList, func(rows []source.SecretListing, err error) {
		if err == nil && s.cards.vault == v {
			v.listing = map[string]source.SecretListing{}
			for _, r := range rows {
				v.listing[r.Name] = r
			}
			v.read = true
		}
		if after != nil {
			var names []string
			for _, r := range rows {
				names = append(names, r.Name)
			}
			after(names, err)
		}
	})
}

func (v *vaultState) sealedNames() []string {
	var out []string
	for n := range v.listing {
		out = append(out, n)
	}
	slices.Sort(out)
	return out
}

// sealRow puts one row's value into the store (PUT /api/secrets/:name).
func (s *Store) sealRow(v *vaultState, name string, r *vaultRow) {
	src, ok := s.src.(source.Secrets)
	if r.busy || r.value == "" {
		return
	}
	if !ok {
		r.error = errNoSecrets.Error()
		return
	}
	served := v.listing[name].Served
	if r.picked != nil {
		served = *r.picked
	}
	value := r.value
	r.busy, r.error = true, ""
	cardCall(s, func(ctx context.Context) (source.SecretListing, error) {
		return src.SecretPut(ctx, name, value, served)
	}, func(row source.SecretListing, err error) {
		r.busy = false
		if err != nil {
			r.error = err.Error()
			return
		}
		// The value is gone from this page the moment the store has it (afterSeal).
		r.value, r.error, r.picked = "", "", nil
		v.listing[row.Name] = row
	})
}

// addVaultRow is VaultAdd · add: asked again at the moment of the act, the store first, then the line.
func (s *Store) addVaultRow(v *vaultState, held []string, note *Card) {
	a := &v.add
	plan := vaultAdd(a.raw, a.value, v.sealedNames(), held)
	if a.busy || !plan.OK || plan.Name == "" {
		return
	}
	// Never from a head: a slot's line is added to the note's whole words (note_bodies.go).
	if !noteIsWhole(note) {
		a.error = "Still reading this note."
		return
	}
	a.busy, a.error = true, ""
	raw, value := a.raw, a.value
	s.rereadVault(v, func(names []string, err error) {
		fail := func(e error) { a.busy, a.error = false, e.Error() }
		if err != nil {
			fail(err)
			return
		}
		now := vaultAdd(raw, value, names, held)
		if !now.OK {
			a.busy, a.error = false, now.Hint
			return
		}
		nodes, _ := s.src.(source.Nodes)
		secrets, _ := s.src.(source.Secrets)
		content := note.Content
		cardCall(s, func(ctx context.Context) (*source.SecretListing, error) {
			var sealed *source.SecretListing
			if value != "" {
				row, err := secrets.SecretPut(ctx, now.Name, value, false)
				if err != nil {
					return nil, err
				}
				sealed = &row
			}
			if nodes == nil {
				return sealed, errors.New("this bridge cannot change a note")
			}
			return sealed, nodes.UpdateNode(ctx, note.ID, map[string]any{"content": withSlotLine(content, now.Name)})
		}, func(row *source.SecretListing, err error) {
			if row != nil {
				v.listing[row.Name] = *row
				a.value = ""
			}
			if err != nil {
				fail(err)
				return
			}
			if card := s.itemCard(note.ID); card != nil {
				card.Content = withSlotLine(content, now.Name)
				s.holdNote(note.ID, card.Content)
			}
			v.add = vaultNew{}
		})
	})
}

// secretVault draws note's table under its words; nothing for a note with no slots.
func (s *Store) secretVault(c *ui.Context, k Ink, note *Card, w float32) {
	names := secretSlotsOf(note.Content)
	if len(names) == 0 {
		return
	}
	v := s.vaultOf(note.ID)
	canAdd := !note.Locked && v.read && noteIsWhole(note)
	cols := []float32{w * 0.3, w * 0.42, w * 0.28}
	cell := func(text string, col ui.Color, width float32) {
		ui.Text(c, text).Font(Mono).FontSize(10).LetterSpacing(1).TextColor(col).Width(width).SingleLine()
	}
	ui.Column(c).Width(w).Margin(14, 0, 0, 0).Label("Sealed secrets").Children(func() {
		ui.Row(c).Width(w).Padding(4, 0).Children(func() {
			cell(secretCopy.name, k.Muted, cols[0])
			cell("VALUE", k.Muted, cols[1])
			cell("STATE", k.Muted, cols[2])
		})
		ui.Box(c).Size(w, 1).Background(k.Hair2)
		for _, name := range names {
			s.vaultRowView(c, k, v, name, cols)
		}
		if canAdd {
			s.vaultAddView(c, k, v, names, note, cols)
		}
		ui.Text(c, secretCopy.how).Font(Mono).FontSize(10).LineHeight(1.4).TextColor(k.Muted).Wrap().Width(w).Margin(8, 0, 0, 0)
	})
}

func (s *Store) vaultRowView(c *ui.Context, k Ink, v *vaultState, name string, cols []float32) {
	r := v.rows[name]
	if r == nil {
		r = &vaultRow{}
		v.rows[name] = r
	}
	entry, sealed := v.listing[name]
	state := secretCopy.empty
	if sealed {
		state = secretCopy.set + " · " + sealedWhen(entry.UpdatedAt, time.Now())
		if entry.Served {
			state += " · served"
		}
	}
	served := entry.Served
	if r.picked != nil {
		served = *r.picked
	}
	ui.Column(c).Width(cols[0]+cols[1]+cols[2]).Padding(5, 0).Key("vault-" + name).Children(func() {
		ui.Row(c).AlignItems(ui.Center).Children(func() {
			ui.Row(c).Width(cols[0]).Gap(5).AlignItems(ui.Center).Children(func() {
				k.CrGlyph(c, "lock", k.Ink, 12)
				ui.Text(c, name).Font(Mono).FontSize(12).FontWeight(700).TextColor(k.Ink).SingleLine().Shrink(1)
			})
			ui.Row(c).Width(cols[1]).Gap(5).AlignItems(ui.Center).Children(func() {
				hint := "paste the secret"
				if sealed {
					hint = "sealed · paste to replace"
				}
				in := imeTextInputBase(c.Key("vault-in-"+name), &r.value).Password().Placeholder(hint).Font(Mono).FontSize(12).
					TextColor(k.Ink).PlaceholderColor(k.Muted).CaretColor(k.Ink).Grow(1).Shrink(1).MinWidth(40).Padding(3, 5).
					Radius(k.R(4)).InsetShadow(0, 0, 0, 1, k.Hair2).Label(secretCopy.secret + " " + name)
				if in.Submitted() {
					s.sealRow(v, name, r)
				}
				if in.Shortcut(0, ui.KeyEscape) {
					r.value = ""
				}
				if r.value != "" {
					label := secretCopy.seal
					if r.busy {
						label = secretCopy.sealing
					}
					wallButton(c, k, label, true, func() { s.sealRow(v, name, r) })
				}
			})
			col := k.Muted
			text := state
			if r.error != "" {
				col, text = k.Wait, r.error
			}
			ui.Text(c, text).Font(Mono).FontSize(10.5).TextColor(col).Width(cols[2]).Wrap()
		})
		if r.value != "" {
			tapFeel(ui.Row(c).Gap(6).AlignItems(ui.Center).Padding(4, 0, 0, cols[0]).Key("vault-served-"+name).
				Label(secretCopy.served).OnClick(func() { flip := !served; r.picked = &flip }), k.Ink, 0).Children(func() {
				box := ui.Box(c).Size(12, 12).Radius(k.R(2)).Border(1, k.Ink)
				if served {
					box.Background(k.Ink)
					if k.machineBar() {
						box.Background(k.Gold)
					}
				}
				ui.Text(c, secretCopy.served).Font(Mono).FontSize(10.5).TextColor(k.InkSoft)
			})
		}
	})
	ui.Box(c).Size(cols[0]+cols[1]+cols[2], 1).Background(k.Hair)
}

func (s *Store) vaultAddView(c *ui.Context, k Ink, v *vaultState, names []string, note *Card, cols []float32) {
	a := &v.add
	if !a.open {
		tapFeel(ui.Text(c, "+ add secret").Font(Mono).FontSize(11).TextColor(k.SealText).Padding(6, 0).Key("vault-add").Label("+ add secret").OnClick(func() {
			a.open = true
			s.rereadVault(v, nil)
		}), k.Ink, 0)
		return
	}
	plan := vaultAdd(a.raw, a.value, v.sealedNames(), names)
	ui.Row(c).AlignItems(ui.Center).Padding(5, 0).Children(func() {
		ui.Row(c).Width(cols[0]).Gap(5).AlignItems(ui.Center).Children(func() {
			k.CrGlyph(c, "lock", k.Ink, 12)
			in := imeTextInputBase(c.Key("vault-new-name"), &a.raw).Placeholder("name").Font(Mono).FontSize(12).TextColor(k.Ink).
				PlaceholderColor(k.Muted).CaretColor(k.Ink).Grow(1).Shrink(1).MinWidth(40).Padding(3, 5).Radius(k.R(4)).
				InsetShadow(0, 0, 0, 1, k.Hair2).Label("The secret's name").AutoFocus()
			s.vaultKeys(in, v, names, note)
		})
		ui.Row(c).Width(cols[1]).Gap(5).AlignItems(ui.Center).Children(func() {
			in := imeTextInputBase(c.Key("vault-new-value"), &a.value).Password().Placeholder("value, or fill it in later").Font(Mono).FontSize(12).
				TextColor(k.Ink).PlaceholderColor(k.Muted).CaretColor(k.Ink).Grow(1).Shrink(1).MinWidth(40).Padding(3, 5).Radius(k.R(4)).
				InsetShadow(0, 0, 0, 1, k.Hair2).Label("The secret's value")
			s.vaultKeys(in, v, names, note)
			b := ui.Box(c).Opacity(1)
			if a.busy || !plan.OK {
				b.Opacity(0.5)
			}
			b.Children(func() {
				wallButton(c, k, "ADD", false, func() {
					if !a.busy && plan.OK {
						s.addVaultRow(v, names, note)
					}
				})
			})
		})
		col, text := k.Muted, plan.Hint
		if a.error != "" {
			col, text = k.Wait, a.error
		}
		ui.Text(c, text).Font(Mono).FontSize(10.5).TextColor(col).Width(cols[2]).Wrap()
	})
}

func (s *Store) vaultKeys(in ui.Element, v *vaultState, names []string, note *Card) {
	if in.Changed() {
		v.add.error = ""
	}
	if in.Submitted() {
		s.addVaultRow(v, names, note)
	}
	if in.Shortcut(0, ui.KeyEscape) {
		v.add = vaultNew{}
	}
}
